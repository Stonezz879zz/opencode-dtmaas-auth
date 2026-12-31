import test from "node:test";
import assert from "node:assert/strict";

import { InkstonePlugin, _inkstone } from "../../src/vendors/inkstone/index.mjs";
import { BASE, CONSOLE, CONSOLE_API, ID, NPM } from "../../src/vendors/inkstone/constants.mjs";

const KEY = "sk-abcdef1234567890";
const TOKEN = "refresh-1-eyJhbGciOiJIUzI1NiJ9";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "api", key: KEY, apiKey: KEY, metadata: { apiKey: KEY, uaaToken: TOKEN }, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return InkstonePlugin({}, { fetchImpl, ...options });
}

test("registers inkstone with three login methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "书生·端砚");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  assert.ok(cfg.provider[ID].models["deepseek-v4.1-flash-1017"]);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.methods.length, 3);
  assert.equal(typeof plugin.auth.checkin, "function");
});

test("API key login probes /models and token login validates the console session", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u === `${BASE}/models`) {
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${KEY}`);
      return jsonResponse({ data: [] });
    }
    if (u === `${CONSOLE}${CONSOLE_API}/users/validate`) {
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TOKEN}`);
      return jsonResponse({ code: 0, data: { user: { username: "tester" } } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const keyFlow = await plugin.auth.methods[0].authorize({ apiKey: KEY });
  const keyRecord = await keyFlow.callback();
  assert.equal(keyRecord.type, "success");
  assert.equal(keyRecord.key, KEY);
  assert.equal(keyRecord.metadata.apiKey, KEY);

  const tokenFlow = await plugin.auth.methods[1].authorize({ apiKey: KEY, uaaToken: TOKEN });
  const tokenRecord = await tokenFlow.callback();
  assert.equal(tokenRecord.type, "success");
  assert.equal(tokenRecord.metadata.uaaToken, TOKEN);
  assert.equal(tokenRecord.metadata.accountId, "tester");

  const rejected = await makePlugin(async () => jsonResponse({}, 401));
  const failed = await rejected.auth.methods[1].authorize({ uaaToken: TOKEN });
  assert.equal((await failed.callback()).type, "failed");
});

test("models merge live key list with public metadata and prices", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u === `${BASE}/models`) {
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${KEY}`);
      return jsonResponse({ data: [{ id: "deepseek-v4.1-flash-1017" }, { id: "intern-decision-4b" }, { id: "glm-5.3" }] });
    }
    if (u.startsWith(`${CONSOLE}${CONSOLE_API}/public/models`)) {
      return jsonResponse({
        data: {
          models: [
            { id: "deepseek-v4.1-flash-1017", display_name: "DeepSeek V4.1 Flash", capabilities: ["深度思考", "工具调用"], input_types: ["text", "image"], context_length: 1048576, input_uncached_price: 1000, output_price: 4000 },
            { id: "glm-5.3", display_name: "GLM-5.3", capabilities: ["Tool calling"], input_types: ["text"], context_length: 1048576, input_uncached_price: 8000, output_price: 8000 },
          ],
        },
      });
    }
    throw new Error(`unexpected ${u}`);
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["deepseek-v4.1-flash-1017", "glm-5.3"]);
  const ds = models["deepseek-v4.1-flash-1017"];
  assert.equal(ds.limit.context, 1048576);
  assert.equal(ds.name, "DeepSeek V4.1 Flash");
  assert.equal(ds.capabilities.reasoning, true);
  assert.equal(ds.capabilities.attachment, true);
  assert.equal(ds.rate, 1);
  assert.equal(models["glm-5.3"].rate, 8);
});

test("usage builds credits windows, package rows and balance", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u.endsWith("/credits/balance")) {
      return jsonResponse({
        code: 0,
        data: {
          available_credits: 1234.5,
          active_package_count: 1,
          rpm_limit: 20,
          tpm_limit: 2000000,
          usage_windows: {
            "5h": { enabled: true, limit_credits: 100, used_credits: 20, next_recover_at: 1800000000 },
            "7d": { enabled: true, limit_credits: 1000, remaining_credits: 700 },
          },
        },
      });
    }
    if (u.endsWith("/credits/packages")) {
      return jsonResponse({
        code: 0,
        data: { packages: [{ remark: "免费墨点包", remaining_credits: 500, total_credits: 500, status: "available", current_cycle: { end_at: "2027-01-31T00:00:00Z" } }] },
      });
    }
    if (u.endsWith("/users/validate")) return jsonResponse({ code: 0, data: { user: { username: "tester" } } });
    throw new Error(`unexpected ${u}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.balance, "1234.5 墨点 · 1 个可用包");
  const five = usage.windows.find((w) => w.name === "5 hours");
  assert.equal(five.used, 20);
  assert.equal(five.span, 18000);
  assert.equal(five.unit, "墨点");
  const week = usage.windows.find((w) => w.name === "7 days");
  assert.equal(week.used, 30);
  assert.equal(week.amount, 300);
  const pack = usage.windows.find((w) => w.name === "免费墨点包");
  assert.equal(pack.aside, true);
  assert.match(pack.display, /剩 500 \/ 500/);

  const expired = await makePlugin(async () => jsonResponse({ code: -10002, msg: "expired" }, 401));
  const bad = await expired.auth.usage(async () => makeAuth());
  assert.equal(bad.signIn, "expired");
});

test("checkin claims the monthly free grant and maps ineligible answers", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.match(String(url), /users\/free-grant$/);
    assert.equal(init.method, "POST");
    return jsonResponse({ code: 0, data: { has_received: true } });
  });
  assert.equal((await plugin.auth.checkin(async () => makeAuth())).outcome, "claimed");

  const ineligible = await makePlugin(async () => jsonResponse({ code: 0, data: { has_received: false, grant_check: { reason: "本月已领取" } } }));
  const result = await ineligible.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "ineligible");
  assert.match(result.message, /本月已领取/);

  const phone = await makePlugin(async () => jsonResponse({ code: -15900, msg: "phone not bound" }));
  assert.equal((await phone.auth.checkin(async () => makeAuth())).outcome, "ineligible");
});

test("gateway pins URL, strips prefix and reasoning knobs and maps errors", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
    return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, BASE);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "inkstone/deepseek-v4.1-flash-1017",
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "high",
      thinking: { type: "enabled" },
      max_completion_tokens: 16,
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `${BASE}/chat/completions`);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${KEY}`);
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.model, "deepseek-v4.1-flash-1017");
  assert.equal("reasoning_effort" in sent, false);
  assert.equal("thinking" in sent, false);
  assert.equal(sent.max_tokens, 16);

  const denied = await makePlugin(async () => jsonResponse({ error: { message: "quota exceeded" } }, 429));
  const deniedLoader = await denied.auth.loader(async () => makeAuth());
  const deniedRes = await deniedLoader.fetch(`${deniedLoader.baseURL}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(deniedRes.headers.get("x-magpie-sign-in"), "kept");
});
