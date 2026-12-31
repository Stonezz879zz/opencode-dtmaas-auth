import test from "node:test";
import assert from "node:assert/strict";

import { DevecoPlugin, _deveco } from "../../src/vendors/deveco/index.mjs";
import { ID, NPM, STUDIO, CLIENT_VERSION } from "../../src/vendors/deveco/constants.mjs";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiIxMjM0NSIsInVzZXJOYW1lIjoiaHdhIGJ1eWVyIn0.c2lnbmF0dXJl";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: "dv-access-1", refresh: JWT, expires: Date.now() + 3600_000, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return DevecoPlugin({}, { fetchImpl, timezone: () => "Asia/Shanghai", ...options });
}

test("registers deveco with paste-JWT and browser login methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "DevEco Code");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, `${STUDIO}/sse/codeGenie/maas/v2`);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(plugin.auth.methods[0].type, "api");
});

test("JWT login trades the JWT for an access token and enforces CN + real name", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url) => {
    calls.push(String(url));
    if (String(url).includes("/authrouter/auth/api/jwToken/check")) {
      return jsonResponse({ status: true, userInfo: { accessToken: "dv-access-login", nationalCode: "CN", realName: "true" } });
    }
    throw new Error(`unexpected ${url}`);
  });
  const result = await plugin.auth.methods[0].authorize({ jwt: JSON.stringify({ jwtToken: JWT }) });
  assert.equal(result.type, "success");
  assert.equal(result.access, "dv-access-login");
  assert.equal(result.refresh, JWT);
  assert.equal(result.accountId, "12345");
  assert.equal(result.username, "hwa buyer");
  assert.ok(calls[0].includes("jwToken/check"));

  const nonCn = await makePlugin(async () => jsonResponse({ status: true, userInfo: { accessToken: "x", nationalCode: "US", realName: "true" } }));
  assert.equal((await nonCn.auth.methods[0].authorize({ jwt: JWT })).type, "failed");
  const notReal = await makePlugin(async () => jsonResponse({ status: true, userInfo: { accessToken: "x", nationalCode: "CN", realName: "false" } }));
  const notRealResult = await notReal.auth.methods[0].authorize({ jwt: JWT });
  assert.equal(notRealResult.type, "failed");
  assert.match(notRealResult.error, /实名/);
});

test("usage reads credit/query and falls back to quota windows", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.match(String(url), /\/codeGenie\/credit\/query$/);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer dv-access-1");
    assert.equal(new Headers(init.headers).get("lang"), "cn");
    return jsonResponse({ code: 200, data: { availableCredit: "1200", totalUsedCredit: "300", totalGrantedCredit: "1500" } });
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "DevEco Code");
  assert.equal(usage.windows[0].name, "Credits");
  assert.equal(usage.windows[0].balance, 1200);
  assert.match(usage.windows[0].display, /300 \/ 1500 used/);

  const quota = await makePlugin(async (url) => {
    if (String(url).endsWith("/codeGenie/credit/query")) return jsonResponse({ code: 409 }, 200);
    if (String(url).endsWith("/sse/codeGenie/queryUsageQuota")) {
      return jsonResponse({
        data: {
          userHourly: { enabled: true, usage: { m: { used: 10, total: 100 } }, nextResetTime: "2027-01-01T00:00:00Z" },
          userWeekly: { enabled: false },
          userMonthly: { enabled: true, usage: { m: { used: 40, total: 200 } } },
        },
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  const qUsage = await quota.auth.usage(async () => makeAuth());
  assert.deepEqual(qUsage.windows.map((w) => w.name), ["Hourly", "Monthly"]);
  assert.equal(qUsage.windows[0].used, 10);
  assert.equal(qUsage.windows[0].amount, 10);
  assert.ok(qUsage.windows[0].resetsAt);
});

test("models come from modelConfig with blacklist filtering", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.match(String(url), /\/codeGenie\/modelConfig\?localVersion=0&pluginVersion=CLI\.0\.3\.1-stable$/);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer dv-access-1");
    return jsonResponse({
      code: 200,
      body: {
        inner_models: [
          {
            group_name_cn: "编程模型",
            task_default_model_map: { blacklist: "blocked-model" },
            model_configs: [
              { model_id: "codegenie-pro", context_window: 128000, output: "8192", thinking_mode: "on", tool_call_mode: "tool_calls", input_modalities: ["text", "image"], reasoning_effort: JSON.stringify({ level: ["low", "high"], default: "high" }) },
              { model_id: "codegenie-lite", context_window: 32768, output: 8192, thinking_mode: "off", tool_call_mode: "none", input_modalities: ["text"] },
              { model_id: "blocked-model" },
            ],
          },
        ],
      },
    });
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["codegenie-pro", "codegenie-lite"]);
  const pro = models["codegenie-pro"];
  assert.equal(pro.reasoning, true);
  assert.equal(pro.tool_call, true);
  assert.equal(pro.attachment, true);
  assert.equal(pro.limit.context, 128000);
  assert.equal(pro.options.reasoningEffort, "high");
  assert.deepEqual(Object.keys(pro.variants), ["low", "high"]);
  assert.equal(pro.api.npm, NPM);
});

test("gateway uses DevEco client headers and 30-char session/task ids", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    calls.push({ url: u, headers: new Headers(init.headers), body: init.body });
    if (u.includes("/exitSessionQueue")) return jsonResponse({});
    if (u.includes("/codeGenie/modelConfig?")) {
      return jsonResponse({ code: 200, body: { inner_models: [{ task_default_model_map: {}, model_configs: [{ model_id: "codegenie-pro", thinking_mode: "on", tool_call_mode: "tool_calls", context_window: 1000, output: 500, reasoning_effort: JSON.stringify({ level: ["low"], default: "low" }) }] }] } });
    }
    return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-magpie-session": "session-abc-123", authorization: "Bearer host" },
    body: JSON.stringify({ model: "deveco/codegenie-pro", stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  await res.text();
  const chat = calls.find((c) => c.url.endsWith("/sse/codeGenie/maas/v2/chat/completions"));
  assert.ok(chat);
  assert.equal(chat.headers.get("authorization"), "Bearer dv-access-1");
  assert.equal(chat.headers.get("user-agent"), `deveco/${CLIENT_VERSION}`);
  assert.equal(chat.headers.get("x-deveco-client"), `deveco-code@${CLIENT_VERSION}`);
  assert.equal(chat.headers.get("lang"), "en");
  assert.equal(chat.headers.get("x-deveco-improvement-enabled"), "false");
  assert.equal(chat.headers.get("accept"), "text/event-stream");
  assert.match(chat.headers.get("session-id"), /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.match(chat.headers.get("x-deveco-session"), /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.equal(chat.headers.get("x-deveco-session").length, 30);
  assert.match(chat.headers.get("x-deveco-task"), /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.match(chat.headers.get("chat-id"), /^[0-9a-f]{32}$/);
  const sent = JSON.parse(chat.body);
  assert.equal(sent.model, "codegenie-pro");
  assert.equal(sent.thinking.type, "enabled");
  assert.equal(sent.reasoning_effort, "low");

  const noStream = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-magpie-session": "session-abc-123" },
    body: JSON.stringify({ model: "codegenie-pro", stream: false, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(noStream.status, 200);
  const nsCall = calls.filter((c) => c.url.endsWith("/sse/codeGenie/maas/v2/no-stream/chat/completions")).pop();
  assert.ok(nsCall);
  assert.equal(nsCall.headers.get("accept"), "application/json");
});

test("gateway records suspended accounts as 403 and stops sending requests", async () => {
  let chatCalls = 0;
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/chat/completions")) {
      chatCalls += 1;
      return jsonResponse({ message: "Your account has been temporarily suspended due to multiple anomalous usage records. Access will be restored at 2027-01-04 12:24." }, 403);
    }
    throw new Error(`unexpected ${url}`);
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const first = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "codegenie-pro", stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(first.status, 403);
  const json = await first.json();
  assert.equal(json.error.code, "account_suspended");
  assert.match(json.error.message, /2027-01-04 12:24/);
  const second = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "codegenie-pro", stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(second.status, 403);
  assert.equal(second.headers.get("x-magpie-sign-in"), "kept");
  assert.equal(chatCalls, 1);
});

test("European time zones are refused with 451", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}), { timezone: () => "Europe/Berlin" });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "codegenie-pro", messages: [] }),
  });
  assert.equal(res.status, 451);
});
