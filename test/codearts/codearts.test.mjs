import test from "node:test";
import assert from "node:assert/strict";

import { CodeartsPlugin, _codearts } from "../../src/vendors/codearts/index.mjs";
import { BENEFIT_CLAIM_URL, CHAT_API_BASE, ID, NPM, SNAP_HOST, STATISTICS_URL } from "../../src/vendors/codearts/constants.mjs";

const CRED = {
  access_key_id: "AKXAWE",
  secret_access_key: "skutvr",
  security_token: "secut699",
  expires_at: new Date(Date.now() + 86400_000).toISOString(),
  session_id: "sess-1",
  station: "mainland",
};

const MOCK_CRED = {
  access_key_id: "AKXAWE",
  secret_access_key: "skutvr",
  security_token: "secut699",
  expires_at: new Date(Date.now() + 86400_000).toISOString(),
  session_id: "sess-1",
  station: "mainland",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: JSON.stringify(CRED), refresh: "", expires: Date.now() + 86400_000, accountId: "domain-1", metadata: {}, ...extra };
}

function makePlugin(fetchImpl, options = {}) {
  return CodeartsPlugin({}, { fetchImpl, ...options });
}

test("registers codearts with OAuth and pasted credential methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "华为云 CodeArts");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, CHAT_API_BASE);
  assert.ok(cfg.provider[ID].models["glm-5.3"]);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(plugin.auth.maxConcurrency, 3);
});

test("pasted credential login validates with a signed request and rejects 401", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    return jsonResponse({ code: "0000", data: { available_credit: 100 } });
  });
  const flow = await plugin.auth.methods[1].authorize({ credential: JSON.stringify(CRED) });
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(JSON.parse(record.access).access_key_id, "AKXAWE");
  assert.equal(calls[0].url, "https://snap-access.cn-north-4.myhuaweicloud.com/v1/ops/credit/overview");
  const headers = calls[0].headers;
  assert.match(headers.get("authorization"), /^SDK-HMAC-SHA256 Access=AKXAWE,SignedHeaders=/);
  assert.equal(headers.get("x-security-token"), "secut699");
  assert.ok(headers.get("x-sdk-date"));
  assert.equal(headers.get("x-sdk-content-sha256").length, 64);

  const rejected = await makePlugin(async () => jsonResponse({}, 401));
  const bad = await rejected.auth.methods[1].authorize({ credential: JSON.stringify(CRED) });
  assert.equal(bad.type, "failed");
});

test("models and usage are read with signed requests", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith("/v1/model/builtin")) {
      assert.equal(new Headers(init.headers).get("agent-type"), "PromptCenter");
      return jsonResponse({
        count: 2,
        builtinModels: [
          { model_id: "glm-5.3", model_name: "GLM-5.3", model_category: "文本生成", enable: true, display_enabled: true, context_window: 202752, max_tokens: 65536, supports_images: false, credit: [{ ratio_display: "0.7x" }] },
          { model_id: "openpangu-2.1-pro", model_name: "OpenPangu-2.1-Pro", model_category: "文本生成", enable: true, display_enabled: true, context_window: 524288, max_tokens: 65535, supports_images: false },
          { model_id: "disabled-model", model_category: "文本生成", enable: false },
        ],
      });
    }
    if (u.endsWith("/snap-manager/v1/statistics/plugin")) {
      return jsonResponse({
        package: { package_name_cn: "体验版", is_token_package: false },
        end_date: "2027-01-31 23:59:59",
        metrics: [
          { name: "usageTokenChatMessages", usage_token_num: 899, package_token_amount: 1, show: true },
          { name: "usageTotalPackageCredit", package_credit_amount: 350, package_credit_used: 350, package_credit_remain: 0, show: true },
          { name: "usageBasicPackageCredit", package_credit_amount: 0, package_credit_remain: 0, show: true },
          { name: "usageBonusPackageCredit", package_credit_amount: 350, package_credit_used: 300, package_credit_remain: 50, show: true },
        ],
      });
    }
    throw new Error("unexpected " + u);
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["glm-5.3", "openpangu-2.1-pro"]);
  assert.equal(models["glm-5.3"].limit.context, 202752);
  assert.equal(models["glm-5.3"].limit.output, 65536);
  assert.equal(models["glm-5.3"].rate, 0.7);

  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "体验版");
  const names = usage.windows.map((w) => w.name);
  assert.deepEqual(names, ["赠送积分包", "总积分"]);
  const total = usage.windows.find((w) => w.name === "总积分");
  assert.equal(total.amount, 350);
  assert.equal(total.limit, 350);
  assert.equal(total.used, 100);
  const bonus = usage.windows.find((w) => w.name === "赠送积分包");
  assert.equal(bonus.amount, 300);
  assert.equal(bonus.limit, 350);
  assert.match(bonus.display, /剩 50/);
  assert.ok(total.resetsAt);
});

test("daily benefit claim posts a signed request", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: new Headers(init.headers) });
    if (String(url) === BENEFIT_CLAIM_URL) return jsonResponse({ code: "0000", data: { credits: 50 } });
    throw new Error(`unexpected ${url}`);
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 50);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].headers.get("authorization"), /^SDK-HMAC-SHA256/);

  const ineligible = await makePlugin(async () => jsonResponse({ code: "4004", message: "no benefit" }));
  assert.equal((await ineligible.auth.checkin(async () => makeAuth())).outcome, "ineligible");
  const gone = await makePlugin(async () => jsonResponse({ code: "4006" }));
  assert.equal((await gone.auth.checkin(async () => makeAuth())).outcome, "done");
});

test("gateway signs chat requests and maps errors", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
    return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, CHAT_API_BASE);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "magpie/1.0", "x-magpie-session": "chat-1" },
    body: JSON.stringify({ model: "codearts/glm-5.3", stream: true, messages: [{ role: "developer", content: "sys" }, { role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const sent = calls[0];
  assert.equal(sent.url, `${CHAT_API_BASE}/chat/completions`);
  assert.match(sent.headers.get("authorization"), /^SDK-HMAC-SHA256 Access=AKXAWE/);
  assert.equal(sent.headers.get("user-agent"), "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4");
  assert.equal(sent.headers.get("accept"), "text/event-stream");
  assert.match(sent.headers.get("x-ot-session-id"), /^[0-9a-f]{32}$/);
  const body = JSON.parse(sent.body);
  assert.equal(body.model, "glm-5.3");
  assert.equal(body.messages[0].role, "system");

  const expired = await makePlugin(async () => jsonResponse({ code: "APIG.0613", message: "token expired" }, 401));
  const eLoader = await expired.auth.loader(async () => makeAuth());
  const eRes = await eLoader.fetch(`${eLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "glm-5.3", messages: [] }) });
  assert.equal(eRes.status, 401);
  assert.equal(eRes.headers.get("x-magpie-sign-in"), "expired");

  const waf = await makePlugin(async () => jsonResponse({ code: "TM.00000001", message: "网络繁忙，请稍后重试" }, 403));
  const wLoader = await waf.auth.loader(async () => makeAuth());
  const wRes = await wLoader.fetch(`${wLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "glm-5.3", messages: [] }) });
  assert.equal(wRes.status, 403);
  assert.equal((await wRes.json()).error.code, "waf_refused");
});

test("refresh posts a DPoP-signed refresh_token grant to STS", async () => {
  const calls = [];
  const credWithRefresh = { ...CRED, refresh_token: "rt-jwt", code_verifier: "verifier-1", dpop_private_key_jwk: null };
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    if (String(url).startsWith("https://sts.cn-north-4.myhuaweicloud.com")) {
      return jsonResponse({
        credentials: { access_key_id: "AKNEW", secret_access_key: "sknew", security_token: "secnew", expiration: new Date(Date.now() + 3600_000).toISOString() },
        refresh_token: "rt-new",
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  // generate a DPoP key through the public helper so the stored credential is complete
  const keyPair = await _codearts.generateDpopKey();
  credWithRefresh.dpop_private_key_jwk = keyPair.privateJwk;
  const next = await plugin.auth.refresh({ type: "oauth", access: JSON.stringify(credWithRefresh) });
  const parsed = JSON.parse(next.access);
  assert.equal(parsed.access_key_id, "AKNEW");
  assert.equal(next.refresh, "rt-new");
  assert.ok(next.expires > Date.now());
  assert.equal(calls[0].url, "https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens");
  assert.ok(calls[0].headers.get("dpop"));
  assert.match(calls[0].body, /grant_type=refresh_token/);
});

export const _mock = { MOCK_CRED, SNAP_HOST, STATISTICS_URL };
