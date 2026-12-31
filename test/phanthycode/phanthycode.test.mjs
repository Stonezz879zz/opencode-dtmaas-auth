import test from "node:test";
import assert from "node:assert/strict";

import { PhanthycodePlugin, _phanthycode } from "../../src/vendors/phanthycode/index.mjs";
import { BASE, ID, NPM } from "../../src/vendors/phanthycode/constants.mjs";

const TOKEN = "eyJhBgPnK6PvoAt4jzIQVbGmwTbBY45iWnKM2iLCZcHZ.sig";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: "pht-access-1", refresh: "pht-refresh-1", expires: Date.now() + 3600_000, accountId: "acct-1", metadata: {}, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return PhanthycodePlugin({}, { fetchImpl, ...options });
}

test("registers phanthycode with Anthropic SDK and two login methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "PhanthyCode 一体化");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  assert.ok(cfg.provider[ID].models["Phanthy-pro"]);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(typeof plugin.auth.checkin, "function");
  assert.equal(typeof plugin.auth.usage, "function");
});

test("pasted token blob logs in through profile", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    if (String(url).endsWith("/api/oauth/profile")) {
      return jsonResponse({ account: { uuid: "acct-1", name: "Tester" }, user: { email: "t@example.com" } });
    }
    throw new Error(`unexpected ${url}`);
  });
  const flow = await plugin.auth.methods[1].authorize({ token: JSON.stringify({ access_token: "pht-access-1", refresh_token: "pht-refresh-1" }) });
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, "pht-access-1");
  assert.equal(record.refresh, "pht-refresh-1");
  assert.equal(record.accountId, "acct-1");
  assert.equal(record.metadata.email, "t@example.com");
  assert.equal(calls[0]?.headers?.get?.("authorization"), "Bearer pht-access-1");

  const refreshOnly = await makePlugin(async (url) => {
    if (String(url).endsWith("/oauth/token")) return jsonResponse({ access_token: "new-a", refresh_token: "new-r", expires_in: 1800 });
    if (String(url).endsWith("/api/oauth/profile")) return jsonResponse({ account: { uuid: "acct-2" } });
    throw new Error(`unexpected ${url}`);
  });
  const rFlow = await refreshOnly.auth.methods[1].authorize({ token: "", refreshToken: "pht-refresh-1" });
  const rRecord = await rFlow.callback();
  assert.equal(rRecord.type, "success");
  assert.equal(rRecord.access, "new-a");
});

test("models, usage and checkin work against the API", async () => {
  let claimed = false;
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith("/api/phanthy_code/models")) {
      return jsonResponse({ data: { models: [{ id: "Phanthy-ultra", name: "Phanthy Ultra", context_length: 200000, max_output_tokens: 32000 }] } });
    }
    if (u.endsWith("/api/oauth/usage")) {
      return jsonResponse({
        five_hour: { total_credits: 1000, used_credits: 250, remaining_credits: 750, utilization: 25, resets_at: "2026-01-01T05:00:00Z" },
        seven_day: { total_credits: 5000, used_credits: 1200, remaining_credits: 3800, utilization: 24, resets_at: "2026-01-04T00:00:00Z" },
        current_plan: { window_kind: "monthly", total_credits: 20000, used_credits: 8000, remaining_credits: 12000, utilization: 40 },
      });
    }
    if (u.endsWith("/api/oauth/usage/summary")) {
      return jsonResponse({ plan: { name: "体验版", expires_at: "2026-02-01T00:00:00Z" }, usage: { five_hour: { total_credits: 1000, used_credits: 250, remaining_credits: 750 } } });
    }
    if (u.includes("/api/oauth/rewards")) {
      const has = claimed;
      return jsonResponse({ schema_version: 1, rewards: has ? [{ reward_type: "daily_login", status: "granted", points: 300, granted_at: "2026-01-01T02:00:00Z" }] : [] });
    }
    if (u.endsWith("/api/oauth/activities/daily-login/claim")) {
      claimed = true;
      return jsonResponse({ data: { already_claimed: false } });
    }
    throw new Error(`unexpected ${u}`);
  }, { now: () => Date.parse("2026-01-01T12:00:00Z") });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["Phanthy-ultra"]);
  assert.equal(models["Phanthy-ultra"].api.npm, NPM);

  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "体验版");
  assert.equal(usage.balance, "12,000 积分");
  assert.equal(usage.windows[0].name, "5 小时额度");
  assert.equal(usage.windows[0].limit, 1000);
  assert.equal(usage.windows[0].amount, 250);
  assert.equal(usage.windows[1].name, "7 天额度");
  assert.equal(usage.windows[2].name, "月度积分");
  assert.equal(usage.windows[2].limit, 20000);
  assert.equal(usage.windows[2].amount, 8000);
  assert.ok(usage.until);

  const checkin = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(checkin.outcome, "claimed");
  assert.equal(checkin.credit, 300);
});

test("gateway sends codeo persona headers with 12-field device header", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return new Response('event: message_start\ndata: {}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, BASE);
  const res = await loader.fetch(`${loader.baseURL}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer host", "anthropic-beta": "interleaved-thinking-2025-05-14" },
    body: JSON.stringify({ model: "phanthycode/Phanthy-pro", max_tokens: 32, stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const sent = calls[0];
  assert.equal(sent.url, `${BASE}/v1/messages`);
  assert.equal(sent.headers.get("authorization"), "Bearer pht-access-1");
  assert.equal(sent.headers.get("user-agent"), "phanthy-codeo/0.2.23");
  assert.equal(sent.headers.get("x-phanthy-product"), "phanthy_code");
  assert.equal(sent.headers.get("x-phanthy-client"), "cli");
  assert.equal(sent.headers.get("x-phanthy-client-source"), "cli");
  assert.ok(sent.headers.get("x-phanthy-session"));
  assert.ok(sent.headers.get("x-phanthy-request"));
  assert.equal(sent.headers.get("anthropic-beta"), "interleaved-thinking-2025-05-14");
  assert.equal(sent.headers.get("accept"), "text/event-stream");
  const device = JSON.parse(Buffer.from(sent.body === undefined ? "" : "", "base64url").toString() || "{}");
  void device;
  const raw = sent.headers.get("x-phanthy-cli-device");
  const decoded = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  assert.equal(decoded.cliVersion, "0.2.23");
  assert.equal(Object.keys(decoded).length, 12);
  assert.equal(sent.body.model, "Phanthy-pro");
});

test("gateway maps 403 ban and request_not_authorized", async () => {
  const banned = await makePlugin(async () => jsonResponse({ code: "disabled_account", message: "account frozen" }, 403));
  const bLoader = await banned.auth.loader(async () => makeAuth());
  const bRes = await bLoader.fetch(`${bLoader.baseURL}/messages`, { method: "POST", body: JSON.stringify({ model: "Phanthy-pro", messages: [] }) });
  assert.equal(bRes.status, 403);
  assert.equal(bRes.headers.get("x-magpie-sign-in"), "kept");
  const bJson = await bRes.json();
  assert.equal(bJson.error.code, "account_banned");
  assert.match(bJson.error.message, /封禁|停用/);

  const denied = await makePlugin(async () => jsonResponse({ error: { code: "request_not_authorized", message: "proof required" } }, 403));
  const dLoader = await denied.auth.loader(async () => makeAuth());
  const dRes = await dLoader.fetch(`${dLoader.baseURL}/messages`, { method: "POST", body: JSON.stringify({ model: "Phanthy-pro", messages: [] }) });
  assert.equal((await dRes.json()).error.code, "request_not_authorized");
});

test("refresh rotates tokens and maps invalid_grant to expired", async () => {
  const plugin = await makePlugin(async (url) => {
    assert.match(String(url), /\/oauth\/token$/);
    return jsonResponse({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 1800 });
  });
  const next = await plugin.auth.refresh(makeAuth());
  assert.equal(next.access, "new-access");
  assert.equal(next.refresh, "new-refresh");

  const bad = await makePlugin(async () => jsonResponse({ error: "invalid_grant" }, 400));
  await assert.rejects(() => bad.auth.refresh(makeAuth()), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("模型目录解析真实接口字段：label、context_window、limits 与 reasoning_efforts", async () => {
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/api/phanthy_code/models")) {
      return jsonResponse({
        schema_version: 1,
        models: [
          {
            id: "glm-5.3",
            label: "GLM 5.3",
            context_window: 1000000,
            limits: { max_output_tokens: 128000 },
            capabilities: { glm_reasoning_effort: true, reasoning_efforts: ["low", "high", "max"] },
          },
          {
            id: "Phai-A1",
            label: "Phai A1",
            context_window: 1000000,
            limits: { max_output_tokens: 64000 },
            capabilities: { reasoning_efforts: ["none"] },
          },
        ],
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  const glm = models["glm-5.3"];
  assert.equal(glm.name, "GLM 5.3");
  assert.equal(glm.limit.context, 1000000);
  assert.equal(glm.limit.output, 128000);
  assert.equal(glm.reasoning, true);
  assert.deepEqual(Object.keys(glm.variants), ["low", "high", "max"]);
  const phai = models["Phai-A1"];
  assert.equal(phai.name, "Phai A1");
  assert.equal(phai.limit.context, 1000000);
  assert.equal(phai.limit.output, 64000);
  assert.equal(phai.reasoning, false);
  assert.deepEqual(phai.variants, {});
});
