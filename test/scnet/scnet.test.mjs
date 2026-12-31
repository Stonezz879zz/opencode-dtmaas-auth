import test from "node:test";
import assert from "node:assert/strict";

import { ScnetPlugin, _scnet } from "../../src/vendors/scnet/index.mjs";
import { ACX_PATH, AUTH, BASE, ID, NPM, WWW } from "../../src/vendors/scnet/constants.mjs";
import { BUILTIN_MODELS } from "../../src/vendors/scnet/models.mjs";

const TEST_KEY = "sk-scnet-test-0001";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function textResponse(body, status = 200, headers = {}) {
  return new Response(body, { status, headers });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: TEST_KEY, cookies: { Token: "jwt-token", jsessionid: "sess-1" }, metadata: {}, ...extra };
}

async function makePlugin(fetchImpl, options = {}) {
  return ScnetPlugin({}, { fetchImpl, ...options });
}

test("registers the scnet provider with five login methods and built-in models", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "超算互联网");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  assert.equal(cfg.provider[ID].website, `${WWW}/`);
  assert.equal(Object.keys(cfg.provider[ID].models).length, BUILTIN_MODELS.length);
  assert.equal(cfg.provider[ID].models["SCNet-Max"].free, true);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.provider.id, ID);
  assert.equal(plugin.auth.methods.length, 5);
  assert.deepEqual(plugin.auth.methods.map((m) => m.type), ["oauth", "oauth", "oauth", "oauth", "api"]);
  assert.equal(typeof plugin.auth.checkin, "function");
  assert.equal(typeof plugin.auth.usage, "function");
  assert.equal(typeof plugin.auth.refresh, "function");
});

test("account + password login exchanges the web session for an activity API key", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u === AUTH.passwordLogin) {
      const params = new URLSearchParams(String(init.body));
      assert.equal(params.get("username"), "actdly63ba");
      assert.equal(params.get("encrypted"), "true");
      assert.ok(params.get("password"), "password is RSA encrypted");
      assert.notEqual(params.get("password"), "secret-pass");
      return jsonResponse(
        { code: "0", data: { "X-Jwt-Access-Token": "jwt.abc.def", id: "u-1" } },
        200,
        { "set-cookie": "jsessionid=sess-9; Path=/; HttpOnly" },
      );
    }
    if (u === `${WWW}/acx${ACX_PATH.activityApiKey}`) {
      assert.equal(new Headers(init.headers).get("Token"), "jwt.abc.def");
      assert.match(new Headers(init.headers).get("cookie"), /jsessionid=sess-9/);
      return jsonResponse({ code: "0", data: { apiKey: TEST_KEY } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const flow = await plugin.auth.methods[1].authorize({ username: "actdly63ba", password: "secret-pass" });
  assert.equal(flow.method, "auto");
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.access, TEST_KEY);
  assert.equal(result.accountId, "actdly63ba");
  assert.equal(result.jwt, "jwt.abc.def");
  assert.equal(result.cookies.jsessionid, "sess-9");
  assert.equal(result.metadata.username, "actdly63ba");
  assert.ok(result.metadata.passwordCipher);
  assert.equal(result.metadata.cookies.Token, "jwt.abc.def");
});

test("pasted cookie login validates against current-user-info and exchanges the key", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.includes(ACX_PATH.currentUser)) {
      const cookie = new Headers(init?.headers).get("cookie") ?? "";
      if (cookie.includes("jsessionid=x")) {
        return jsonResponse({ code: "401", msg: "登录已失效" }, 401);
      }
      return jsonResponse({ code: "0", data: { id: "u-9", userName: "tester", mobilephoneNum: "13800137777" } });
    }
    if (u === `${WWW}/acx${ACX_PATH.activityApiKey}`) return jsonResponse({ code: "0", data: { apiKey: TEST_KEY } });
    throw new Error(`unexpected ${u}`);
  });
  const flow = await plugin.auth.methods[2].authorize({});
  const result = await flow.callback("Cookie: jsessionid=abc123; Token=jwt.token.value");
  assert.equal(result.type, "success");
  assert.equal(result.access, TEST_KEY);
  assert.equal(result.accountId, "138****7777");
  assert.equal(result.metadata.phone, "138****7777");

  const bad = await plugin.auth.methods[2].authorize({});
  assert.equal((await bad.callback("jsessionid=x")).type, "failed");
});

test("usage builds per-model free-credit windows from /acx credit statistics", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u.includes(ACX_PATH.accountStatus)) return jsonResponse({ code: "0", data: { accountId: "acc-1" } });
    if (u.endsWith(ACX_PATH.creditList)) {
      return jsonResponse({
        code: "0",
        data: {
          records: [
            { status: "enable", resourceId: "SCNet-Max", balance: 800, purchaseCount: 1000, expireTime: "2027-01-31 00:00:00" },
            { status: "enable", resourceId: "GLM-5.4", balance: 400, purchaseCount: 200, expireTime: "2027-02-01 00:00:00" },
            { status: "disable", resourceId: "SCNet-Max", balance: 999, purchaseCount: 1000 },
          ],
        },
      });
    }
    throw new Error(`unexpected ${u}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.windows.length, 3);
  const aside = usage.windows[0];
  assert.equal(aside.name, "免费额度合计");
  assert.equal(aside.aside, true);
  assert.equal(aside.amount, 1200);
  assert.equal(aside.limit, 1200);
  assert.equal(aside.unit, "tokens");
  const scnet = usage.windows[1];
  assert.equal(scnet.name, "SCNet-Max 免费额度");
  assert.equal(scnet.used, 20);
  assert.deepEqual(scnet.models, ["SCNet-Max"]);
  assert.match(scnet.display, /800 \/ 1,000 tokens/);
  assert.match(usage.balance, /可用 1200 \/ 1200/);
});

test("API-key-only accounts get a hint instead of quota detail", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const usage = await plugin.auth.usage(async () => ({ type: "api", key: TEST_KEY, access: TEST_KEY }));
  assert.deepEqual(usage.windows, []);
  assert.match(usage.error, /API Key/);
});

test("daily checkin claims eligible activities and verifies arrival", async () => {
  const calls = [];
  let claimed = false;
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ path: u.replace(WWW, ""), body });
    if (u.endsWith(ACX_PATH.activities)) {
      return jsonResponse({
        code: "0",
        data: {
          pages: 1,
          records: [
            {
              marketActivityId: "act-1",
              activityName: "每日免费领 Token",
              plainActivityContent: "每日领取 SCNet-Max tokens",
              contentLinkExtra: "每日福利",
              hasResource: true,
              eligible: true,
              status: "enable",
            },
            { marketActivityId: "act-2", activityName: "限时促销", hasResource: true, eligible: true, status: "enable" },
          ],
        },
      });
    }
    if (u.endsWith(ACX_PATH.redeemStatus)) {
      return jsonResponse({ code: "0", data: { activityCode: "act-1", status: claimed ? 20 : 0 } });
    }
    if (u.endsWith(ACX_PATH.claim)) {
      claimed = true;
      return jsonResponse({ code: "0", data: { giftConfig: JSON.stringify([{ modelName: "SCNet-Max", tokenAmount: 500000, validTime: "2027-01-31" }]) } });
    }
    if (u.endsWith(ACX_PATH.redeemCoupon)) {
      if (body.activityCode === "2kFHnfgb") return jsonResponse({ code: "1001", msg: "该设备已领取" });
      return jsonResponse({ code: "0", data: {} });
    }
    throw new Error(`unexpected ${u}`);
  });
  const result = await plugin.auth.checkin(async () => makeAuth({ accountId: "acc-1" }));
  assert.equal(result.outcome, "claimed");
  assert.match(result.message, /已领取 1 项活动/);
  assert.match(result.message, /SCNet-Max 50 万 tokens/);
  assert.match(result.message, /固定券已领取 1 张/);
  assert.ok(calls.some((c) => c.path.endsWith(ACX_PATH.redeemCoupon) && c.body.activityCode === "4BORvkfC"));
  assert.ok(calls.some((c) => c.path.endsWith(ACX_PATH.claim)));

  const again = await plugin.auth.checkin(async () => makeAuth({ accountId: "acc-1", uid: "u-1" }));
  assert.equal(again.outcome, "claimed", "different account key runs its own checkin");
});

test("checkin skips the serial coupon when no BIOS serial is configured", async () => {
  const couponBodies = [];
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith(ACX_PATH.activities)) return jsonResponse({ code: "0", data: { pages: 1, records: [] } });
    if (u.endsWith(ACX_PATH.redeemCoupon)) {
      couponBodies.push(JSON.parse(init.body));
      return jsonResponse({ code: "0", data: {} });
    }
    throw new Error(`unexpected ${u}`);
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(couponBodies.length, 1);
  assert.equal(couponBodies[0].activityCode, "4BORvkfC");

  const withSerial = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith(ACX_PATH.activities)) return jsonResponse({ code: "0", data: { pages: 1, records: [] } });
    if (u.endsWith(ACX_PATH.redeemCoupon)) return jsonResponse({ code: "0", data: {} });
    throw new Error(`unexpected ${u}`);
  }, { serial: "BIOS-1234" });
  const result2 = await withSerial.auth.checkin(async () => makeAuth());
  assert.equal(result2.outcome, "claimed");
  assert.match(_scnet.couponCodeOf("BIOS-1234"), /^[0-9a-f]{32}$/);
});

test("models merge the gateway list with built-in metadata and mark free models", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u === `${BASE}/models`) {
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TEST_KEY}`);
      return jsonResponse({ data: [{ id: "SCNet-Max" }, { id: "Brand-New-Model" }] });
    }
    if (u.includes(ACX_PATH.accountStatus)) return jsonResponse({ code: "0", data: { accountId: "acc-1" } });
    if (u.endsWith(ACX_PATH.creditList)) {
      return jsonResponse({ code: "0", data: { records: [{ status: "enable", resourceId: "SCNet-Max", balance: 10, purchaseCount: 10 }] } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const models = await plugin.provider.models({}, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["SCNet-Max", "Brand-New-Model"]);
  assert.equal(models["SCNet-Max"].free, true);
  assert.equal(models["SCNet-Max"].limit.context, 1048576);
  assert.equal(models["Brand-New-Model"].limit.context, 131072);
  assert.equal(models["Brand-New-Model"].api.url, BASE);
});

test("gateway pins the URL, injects the activity key and normalizes the body", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
    return textResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', 200, { "content-type": "text/event-stream" });
  });
  const auth = makeAuth();
  const loader = await plugin.auth.loader(async () => auth);
  assert.equal(loader.baseURL, BASE);
  const res = await loader.fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "x=1", "x-magpie-effort": "high" },
    body: JSON.stringify({
      model: "scnet/SCNet-Max",
      messages: [{ role: "developer", content: "s" }, { role: "user", content: "hi" }],
      max_completion_tokens: 64,
      reasoning_effort: "off",
      stream: true,
    }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /data: \[DONE\]/);
  const first = calls[0];
  assert.equal(first.url, `${BASE}/chat/completions`);
  assert.equal(first.headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(first.headers.get("cookie"), null);
  assert.equal(first.headers.get("x-magpie-effort"), null);
  const body = JSON.parse(first.body);
  assert.equal(body.model, "SCNet-Max");
  assert.equal(body.max_tokens, 64);
  assert.equal("max_completion_tokens" in body, false);
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.messages[0].role, "system");
});

test("gateway maps quota/402 failures to 429 so accounts rotate, and 401 to kept for renewing accounts", async () => {
  const quotaPlugin = await makePlugin(async () => jsonResponse({ error: { code: "QUOTA_EXCEEDED", message: "无可用额度" } }, 402));
  const quotaLoader = await quotaPlugin.auth.loader(async () => makeAuth());
  const quotaRes = await quotaLoader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(quotaRes.status, 429);
  assert.equal(quotaRes.headers.get("x-magpie-sign-in"), "kept");
  const quotaJson = await quotaRes.json();
  assert.equal(quotaJson.error.code, "SCNET_FREE_CREDIT_EMPTY");
  assert.equal(quotaJson.error.type, "insufficient_quota");

  // 带网页会话的账号：单次 401 保持登录态（由 usage/checkin 续期并判断是否真正过期），避免瞬时 401 把账号池全部下线。
  const authPlugin = await makePlugin(async () => jsonResponse({ code: "401", msg: "登录已失效" }, 401));
  const authLoader = await authPlugin.auth.loader(async () => makeAuth());
  const authRes = await authLoader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(authRes.status, 401);
  assert.equal(authRes.headers.get("x-magpie-sign-in"), "kept");

  // 纯 API Key 账号无法续期：401 仍标记 expired。
  const keyPlugin = await makePlugin(async () => jsonResponse({ error: { message: "Authentication Failed" } }, 401));
  const keyLoader = await keyPlugin.auth.loader(async () => makeAuth({ cookies: undefined, key: TEST_KEY, access: TEST_KEY }));
  const keyRes = await keyLoader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(keyRes.status, 401);
  assert.equal(keyRes.headers.get("x-magpie-sign-in"), "expired");

  // 请求头格式错误（插件宿主重启/代理等）不是令牌失效，不标记 expired。
  const fmtPlugin = await makePlugin(async () => jsonResponse({ error: { message: "Authorization格式错误，正确格式为Bearer <APIKey>" } }, 401));
  const fmtLoader = await fmtPlugin.auth.loader(async () => makeAuth({ cookies: undefined }));
  const fmtRes = await fmtLoader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(fmtRes.status, 401);
  assert.equal(fmtRes.headers.get("x-magpie-sign-in"), "kept");
});

test("gateway maps another origin onto the SCNet base", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url) => {
    calls.push(String(url));
    return jsonResponse({ ok: true });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const res = await loader.fetch("https://evil.example/v1/chat/completions?foo=1", { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.equal(calls[0], `${BASE}/chat/completions?foo=1`);
});

test("silent renewal of an expired web session updates cookies and the activity key", async () => {
  let auth = makeAuth({ access: "sk-old", cookies: { Token: "jwt-old", jsessionid: "sess-old" } });
  const plugin = await ScnetPlugin(
    { client: { auth: { set: async ({ body }) => { auth = body; } } } },
    {
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes(ACX_PATH.currentUser)) {
          return jsonResponse({ code: "0", data: { id: "u-1" } }, 200, { "set-cookie": "Token=jwt-new; Path=/" });
        }
        if (u === `${WWW}/acx${ACX_PATH.activityApiKey}`) {
          return jsonResponse({ code: "0", data: { apiKey: "sk-new" } });
        }
        throw new Error(`unexpected ${u}`);
      },
    },
  );
  const next = await plugin.auth.refresh(auth);
  assert.equal(next.access, "sk-new");
  assert.equal(next.jwt, "jwt-new");
  assert.equal(next.cookies.Token, "jwt-new");
  assert.equal(typeof next.expires, "number");
});

test("模型目录过滤 embedding/image/video 等非对话模型", async () => {
  const { catalogFromIds, fetchGatewayModelIds, isChatModelId } = await import("../../src/vendors/scnet/models.mjs");
  assert.equal(isChatModelId("Qwen3-Embedding-8B"), false);
  assert.equal(isChatModelId("Kling-Video-V3"), false);
  assert.equal(isChatModelId("GLM-5.4"), true);
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/models")) {
      return jsonResponse({
        object: "list",
        data: [{ id: "GLM-5.4" }, { id: "Qwen3-Embedding-8B" }, { id: "qwen-image-2" }, { id: "SCNet-Max" }],
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const fetched = await fetchGatewayModelIds({ apiKey: loader.apiKey, baseURL: loader.baseURL, fetchImpl: async (url) => {
    return jsonResponse({ object: "list", data: [{ id: "GLM-5.4" }, { id: "Qwen3-Embedding-8B" }, { id: "qwen-image-2" }, { id: "SCNet-Max" }] });
  } });
  assert.deepEqual(fetched.ids, ["GLM-5.4", "SCNet-Max"]);
  const catalog = catalogFromIds(["GLM-5.4", "Qwen3-Embedding-8B"], { baseURL: BASE });
  assert.deepEqual(Object.keys(catalog).sort(), ["GLM-5.4"]);
});
