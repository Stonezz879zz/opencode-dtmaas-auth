import test from "node:test";
import assert from "node:assert/strict";

import { RaccoonPlugin, _raccoon } from "../../src/vendors/raccoon/index.mjs";
import { ID, NPM, SITE } from "../../src/vendors/raccoon/constants.mjs";

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEiLCJleHAiOjIwMDAwMDAwMDB9.sig";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: TOKEN, refresh: TOKEN, uid: "user-1", metadata: { site: SITE }, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return RaccoonPlugin({}, { fetchImpl, ...options });
}

test("registers raccoon with token paste and phone/password login methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "商汤小浣熊");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, `${SITE}/api/web/llm/v2`);
  assert.ok(cfg.provider[ID].models["sn-deepseek-v4-1-flash-1214"]);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(typeof plugin.auth.checkin, "function");
});

test("token paste validates through user_info and keeps refresh", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.equal(String(url), `${SITE}/api/web/auth/v1/user_info`);
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TOKEN}`);
    return jsonResponse({ data: { phone: "138****8000" } });
  });
  const flow = await plugin.auth.methods[0].authorize({ token: JSON.stringify({ access_token: TOKEN, refresh_token: TOKEN }) });
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, TOKEN);
  assert.equal(record.refresh, TOKEN);
  assert.equal(record.metadata.phone, "138****8000");
  assert.ok(record.expires > Date.now());
});

test("phone/password login encrypts credentials and stores only the access token", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.equal(String(url), `${SITE}/api/iam/v1/auth/login/password/phone`);
    const body = JSON.parse(init.body);
    assert.equal(body.nation_code, "+86");
    assert.notEqual(body.phone, "13800008000");
    assert.ok(body.phone.length > 16);
    assert.notEqual(body.password, "secret-password");
    return jsonResponse({ data: { access_token: `Bearer ${TOKEN}` } });
  });
  const flow = await plugin.auth.methods[1].authorize({ phone: "13800008000", password: "secret-password" });
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, TOKEN);
  assert.equal(record.refresh, "");
  assert.equal(record.metadata.phone, "13800008000");
  assert.equal("password" in record.metadata, false);
});

test("models come from model_catalog and normalize fields", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.equal(String(url), `${SITE}/api/web/llm/v2/model_catalog`);
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TOKEN}`);
    return jsonResponse({
      data: {
        models: [
          { id: "sn-deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash", context_length: 262144, max_tokens: 65536, vision: true, reasoning: true, billing_effective_multiplier: 1 },
          { id: "sn-free", name: "Free", billing_effective_multiplier: 0 },
          { id: "sn-embed", model_type: "embedding" },
        ],
      },
    });
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["sn-deepseek-v4.1-flash-1017", "sn-free"]);
  assert.equal(models["sn-deepseek-v4.1-flash-1017"].limit.context, 262144);
  assert.equal(models["sn-deepseek-v4.1-flash-1017"].capabilities.attachment, true);
  assert.equal(models["sn-deepseek-v4.1-flash-1017"].rate, 1);
  assert.equal(models["sn-free"].free, true);
});

test("usage reads points balance, falls back to setting_info, and reports expiry", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u.endsWith("/points/v1/balance")) return jsonResponse({ available_points: 4200, daily_points: 900 });
    if (u.endsWith("/user_info")) return jsonResponse({ data: { phone: "138****8000" } });
    throw new Error(`unexpected ${u}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "商汤小浣熊");
  assert.equal(usage.balance, "4,200 积分");
  assert.equal(usage.user, "138****8000");
  assert.equal(usage.windows[0].name, "Credits");
  assert.equal(usage.windows[0].remaining, 4200);
  assert.equal(usage.windows[1].name, "Daily pool");
  assert.equal(usage.windows[1].aside, true);

  const fallback = await makePlugin(async (url) => {
    const u = String(url);
    if (u.endsWith("/points/v1/balance")) return jsonResponse({}, 403);
    if (u.endsWith("/setting_info")) return jsonResponse({ available_points: 300, plan_name: "Pro" });
    return jsonResponse({});
  });
  const second = await fallback.auth.usage(async () => makeAuth());
  assert.equal(second.balance, "300 积分");
  assert.equal(second.plan, "商汤小浣熊 · Pro");

  const expired = await makePlugin(async () => jsonResponse({ code: 200003 }, 401));
  assert.equal((await expired.auth.usage(async () => makeAuth())).signIn, "expired");
});

test("checkin maps daily_point_claim claimable/claimed", async () => {
  const claimable = await makePlugin(async () => jsonResponse({ daily_point_claim: { enabled: true, status: "claimable" } }));
  const a = await claimable.auth.checkin(async () => makeAuth());
  assert.equal(a.outcome, "ineligible");
  assert.match(a.message, /验证码/);

  const claimed = await makePlugin(async () => jsonResponse({ daily_point_claim: { enabled: true, status: "claimed" } }));
  assert.equal((await claimed.auth.checkin(async () => makeAuth())).outcome, "done");

  const ok = await makePlugin(async () => jsonResponse({}));
  assert.equal((await ok.auth.checkin(async () => makeAuth())).outcome, "inactive");
});

test("gateway sends desktop client headers and maps 200109 restrictions", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, `${SITE}/api/web/llm/v2`);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-magpie-session": "m-sess-1", "user-agent": "claude-cli" },
    body: JSON.stringify({ model: "raccoon/sn-deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "noargs", parameters: {} } }] }),
  });
  assert.equal(res.status, 200);
  const sent = calls[0];
  assert.equal(sent.url, `${SITE}/api/web/llm/v2/chat/completions`);
  assert.equal(sent.headers.get("authorization"), `Bearer ${TOKEN}`);
  assert.equal(sent.headers.get("user-agent"), "AsyncOpenAI/Python 2.8.0");
  assert.equal(sent.headers.get("x-client-name"), "@raccoon/office-desktop");
  assert.equal(sent.headers.get("x-client-version"), "v1.3.0");
  assert.equal(sent.headers.get("x-client-channel"), "official");
  assert.match(sent.headers.get("x-stainless-os"), /Windows|MacOS|Linux/);
  assert.equal(sent.headers.get("x-raccoon-session-id"), "m-sess-1");
  assert.ok(sent.headers.get("x-raccoon-turn-id"));
  assert.equal(sent.body.model, "sn-deepseek-v4.1-flash-1017");
  assert.equal(sent.body.tools[0].function.parameters.type, "object");

  const restricted = await makePlugin(async () => jsonResponse({ code: 200109, message: "检测到异常调用或非官方客户端访问" }, 403));
  const rLoader = await restricted.auth.loader(async () => makeAuth());
  const rRes = await rLoader.fetch(`${rLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "x", messages: [] }) });
  assert.equal(rRes.status, 403);
  assert.equal(rRes.headers.get("x-magpie-sign-in"), "kept");

  const denied = await makePlugin(async () => jsonResponse({ code: 200003 }, 401));
  const dLoader = await denied.auth.loader(async () => makeAuth());
  const dRes = await dLoader.fetch(`${dLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "x", messages: [] }) });
  assert.equal(dRes.headers.get("x-magpie-sign-in"), "expired");
});

test("refresh updates tokens and maps failure to expired", async () => {
  const plugin = await makePlugin(async (url) => {
    assert.match(String(url), /auth\/v1\/refresh$/);
    return jsonResponse({ data: { access_token: "new-access", refresh_token: "new-refresh" } });
  });
  const next = await plugin.auth.refresh(makeAuth());
  assert.equal(next.access, "new-access");
  assert.equal(next.refresh, "new-refresh");

  const bad = await makePlugin(async () => jsonResponse({ message: "invalid refresh" }, 401));
  await assert.rejects(() => bad.auth.refresh(makeAuth()), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("real catalog shape parses categories, hides invisible models, and reads data-wrapped balance", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u.endsWith("/model_catalog")) {
      return jsonResponse({
        code: 0,
        data: {
          categories: [
            {
              type: "chat",
              models: [
                { brand_key: "deepseek", api_protocol: "chat", name: "sn-deepseek-v4-1-flash-1214", description: "DeepSeek-V4.1-Flash-1214", visible: true, tags: ["code", "reasoning", "vision"], params: { context_window: 512000, max_tokens: 100000, raccoon_thinking: { supported: true } }, billing_effective_multiplier: 0.45 },
                { brand_key: "raccoon_work", api_protocol: "chat", name: "raccoon-090dd3", description: "Raccoon-Work", visible: false, params: { context_window: 100000, max_tokens: 100000 } },
              ],
            },
            { type: "embedding", models: [{ name: "embed-x", visible: true }] },
          ],
        },
      });
    }
    if (u.endsWith("/points/v1/balance")) return jsonResponse({ code: 0, data: { available_points: 1556, daily_points: 0 } });
    if (u.endsWith("/user_info")) return jsonResponse({ code: 0, data: { phone: "13663953120" } });
    throw new Error("unexpected " + u);
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["sn-deepseek-v4-1-flash-1214"]);
  assert.equal(models["sn-deepseek-v4-1-flash-1214"].limit.context, 512000);
  assert.equal(models["sn-deepseek-v4-1-flash-1214"].limit.output, 100000);
  assert.equal(models["sn-deepseek-v4-1-flash-1214"].capabilities.attachment, true);
  assert.equal(models["sn-deepseek-v4-1-flash-1214"].capabilities.reasoning, true);
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.balance, "1,556 积分");
  assert.equal(usage.user, "136****3120");
  assert.equal(typeof usage.error, "undefined");
});
