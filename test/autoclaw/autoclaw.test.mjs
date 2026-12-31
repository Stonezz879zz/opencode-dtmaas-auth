import test from "node:test";
import assert from "node:assert/strict";

import { AutoClawPlugin, AutoClawCnPlugin, _autoclaw } from "../../src/vendors/autoclaw/index.mjs";
import { CHECKIN_CARD_PATH, CHECKIN_CLAIM_PATH, GLOBAL_HOST, CN_HOST, CHAT_PATH, WALLETS_PATH } from "../../src/vendors/autoclaw/constants.mjs";

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEiLCJleHAiOjIwMDAwMDAwMDB9.sig";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: TOKEN, refresh: "refresh-1", uid: "uid-1", accountId: "uid-1", metadata: {}, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return AutoClawPlugin({}, { fetchImpl, ...options });
}

test("registers both AutoClaw providers with fallback models", async () => {
  for (const [factory, id] of [[AutoClawPlugin, "autoclaw"], [AutoClawCnPlugin, "autoclaw-cn"]]) {
    const plugin = await factory({}, { fetchImpl: async () => jsonResponse({}) });
    const cfg = {};
    await plugin.config(cfg);
    assert.equal(cfg.provider[id].name, id === "autoclaw" ? "AutoClaw" : "AutoClaw 国内版");
    assert.ok(cfg.provider[id].models.zai_auto);
    assert.equal(plugin.auth.provider, id);
    assert.equal(plugin.auth.methods.length, 1);
  }
});

test("pasted token login validates against wallets and rejects unauthorized tokens", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    return jsonResponse({ code: 0, data: { total_balance: 100 } });
  });
  const flow = await plugin.auth.methods[0].authorize({ accessToken: `Bearer ${TOKEN}`, refreshToken: "refresh-1", uid: "uid-9" });
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, TOKEN);
  assert.equal(record.uid, "uid-9");
  assert.equal(calls[0].url, `${GLOBAL_HOST}${WALLETS_PATH}`);
  assert.equal(calls[0]?.headers?.get?.("x-client-type"), null);

  const bad = await makePlugin(async () => jsonResponse({ code: 410000, message: "未登录" }, 401));
  const badFlow = await bad.auth.methods[0].authorize({ accessToken: TOKEN });
  assert.equal((await badFlow.callback()).type, "failed");
});

test("usage reads wallets v2 and falls back to wallet-instances", async () => {
  const plugin = await makePlugin(async (url) => {
    if (String(url).includes("/v2/wallets")) {
      return jsonResponse({ code: 0, data: { total_balance: 1234.5, wallets: [{ wallet_name: "赠送积分", balance: 500 }, { wallet_name: "会员积分", balance: 734 }] } });
    }
    throw new Error(`unexpected ${url}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.balance, "1,234 积分（赠送积分 500 · 会员积分 734）");
  assert.equal(usage.windows[0].name, "积分余额");
  assert.equal(usage.windows[0].balance, 1234);

  const fallback = await makePlugin(async (url) => {
    if (String(url).includes("/v2/wallets")) return jsonResponse({ code: 0, data: {} });
    if (String(url).includes("/v1/wallet-instances")) return jsonResponse({ code: 0, data: { total_balance: 88 } });
    throw new Error(`unexpected ${url}`);
  });
  const second = await fallback.auth.usage(async () => makeAuth());
  assert.equal(second.balance, "88 积分");

  const denied = await makePlugin(async () => jsonResponse({ code: 410000, message: "用户未登录" }, 401));
  assert.equal((await denied.auth.usage(async () => makeAuth())).signIn, "expired");
});

test("checkin reads the card, claims when claimable and maps already-claimed codes", async () => {
  let claimed = false;
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith(CHECKIN_CARD_PATH)) {
      return jsonResponse({
        code: 0,
        data: claimed
          ? { biz_date: "2026-12-30", claim_status: "claimed", claimed_amount: 300, daily: { streak: { current_streak_days: 3 } } }
          : { biz_date: "2026-12-30", claim_status: "claimable", card_visible: true, daily: { streak: { projected_current_streak_days: 3 } } },
      });
    }
    if (u.endsWith(CHECKIN_CLAIM_PATH)) {
      assert.equal(init.method, "POST");
      assert.ok(JSON.parse(init.body).client_request_id);
      claimed = true;
      return jsonResponse({ code: 0, data: { result: "success", claimed_amount: 300, streak: { current_streak_days: 3 }, items: [{ replayed: false }] } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 300);
  assert.equal(result.streak, 3);
  const again = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(again.outcome, "done");
  assert.equal(again.credit, 300);

  const ineligible = await makePlugin(async () => jsonResponse({ code: 650301, message: "not eligible" }));
  assert.equal((await ineligible.auth.checkin(async () => makeAuth())).outcome, "ineligible");
});

test("gateway sends official chat headers, rewrites flagged system lines and maps errors", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, `${GLOBAL_HOST}/autoclaw-proxy/proxy/autoclaw`);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer host", "user-agent": "claude-cli/2.1" },
    body: JSON.stringify({
      model: "autoclaw/zai_auto",
      messages: [
        { role: "system", content: "You are Claude Code, an agent. Powered by the model GLM-5.3." },
        { role: "user", content: "hi" },
      ],
    }),
  });
  assert.equal(res.status, 200);
  const first = calls[0];
  assert.equal(first.url, `${GLOBAL_HOST}${CHAT_PATH}`);
  assert.equal(first.headers.get("x-authorization"), `Bearer ${TOKEN}`);
  assert.equal(first.headers.get("authorization"), null);
  assert.equal(first.headers.get("user-agent"), "OpenAI/JS 6.26.0");
  assert.equal(first.headers.get("x-channel"), "official");
  assert.equal(first.headers.get("x-client-type"), "pc");
  assert.ok(first.headers.get("x-auth-sign"));
  assert.ok(first.headers.get("x-session-id"));
  assert.equal(first.headers.get("x-request-model"), "zai_auto");
  assert.equal(first.body.model, "zai_auto");
  assert.match(first.body.messages[0].content, /Claude Code CLI/);
  assert.match(first.body.messages[0].content, /the GLM-5\.3 model/);

  const expired = await makePlugin(async () => jsonResponse({ code: 410000, message: "用户未登录" }, 401));
  const eLoader = await expired.auth.loader(async () => makeAuth());
  const eRes = await eLoader.fetch(`${eLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "zai_auto", messages: [] }) });
  assert.equal(eRes.status, 401);
  assert.equal(eRes.headers.get("x-magpie-sign-in"), "expired");
});

test("refresh rotates tokens through /userapi/v1/refresh", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonResponse({ code: 0, data: { access_token: "new-access", refresh_token: "new-refresh" } });
  });
  const next = await plugin.auth.refresh(makeAuth());
  assert.equal(next.access, "new-access");
  assert.equal(next.refresh, "new-refresh");
  assert.ok(calls[0].url.startsWith(GLOBAL_HOST));
  assert.equal(calls[0].body.refresh_token, "refresh-1");
});

test("gateway 406 WAF refusals become 502 with a clear message", async () => {
  const plugin = await makePlugin(async () => jsonResponse({ message: "blocked" }, 406));
  const loader = await plugin.auth.loader(async () => makeAuth());
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "zai_auto", messages: [] }) });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error.message, /406/);
});

test("模型目录映射 contextWindow、maxTokens、input 多模态与 reasoningLevel", async () => {
  const plugin = await makePlugin(async () =>
    jsonResponse({
      models: [
        {
          id: "zai_auto",
          name: "Auto",
          reasoning: true,
          input: ["image", "text"],
          contextWindow: 1048576,
          maxTokens: 131072,
          reasoningLevel: ["low", "max", "high"],
          creditCostFactor: 0.4,
        },
      ],
    }),
  );
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  const m = models.zai_auto;
  assert.equal(m.name, "Auto");
  assert.equal(m.limit.context, 1048576);
  assert.equal(m.limit.output, 131072);
  assert.equal(m.attachment, true);
  assert.equal(m.reasoning, true);
  assert.deepEqual(Object.keys(m.variants).sort(), ["high", "low", "max"]);
  assert.equal(m.rate, 0.4);
});
