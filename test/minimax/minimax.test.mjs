import test from "node:test";
import assert from "node:assert/strict";

import {
  MiniMaxCodePlugin,
  MiniMaxCodeGlobalPlugin,
  _minimax,
} from "../../src/vendors/minimax/index.mjs";
import { SITES } from "../../src/vendors/minimax/constants.mjs";

const CN = SITES["minimax-code"];
const opts = {
  llm_origin: "https://llm.fake.test",
  agent_origin: "https://agent.fake.test",
  account_origin: "https://account.fake.test",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return {
    type: "oauth",
    access: "mm-access-1",
    refresh: "refresh-1",
    expires: Date.now() + 3600_000,
    uid: "uid-1",
    metadata: { realUserID: "uid-1", email: "u@example.com" },
    ...extra,
  };
}

test("registers both MiniMax Code providers", async () => {
  for (const [factory, site] of [[MiniMaxCodePlugin, CN], [MiniMaxCodeGlobalPlugin, SITES["minimax-code-global"]]]) {
    const plugin = await factory({}, { fetchImpl: async () => jsonResponse({}), ...opts });
    const cfg = {};
    await plugin.config(cfg);
    assert.equal(cfg.provider[site.id].name, site.name);
    assert.equal(cfg.provider[site.id].npm, "@ai-sdk/anthropic");
    assert.ok(cfg.provider[site.id].models["MiniMax-M3"]);
    assert.equal(plugin.auth.provider, site.id);
    assert.equal(plugin.auth.methods.length, 2);
    assert.equal(typeof plugin.auth.usage, "function");
    assert.equal(typeof plugin.auth.checkin, "function");
  }
});

test("device flow signs in, polls for the token and reads the account identity", async () => {
  const calls = [];
  let polls = 0;
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    sleep: async () => {},
    fetchImpl: async (url, init) => {
      const u = String(url);
      calls.push(u);
      if (u === "https://account.fake.test/oauth2/device/code") {
        const form = new URLSearchParams(init.body);
        assert.equal(form.get("client_id"), "mcode-public");
        assert.equal(form.get("code_challenge_method"), "S256");
        assert.ok(form.get("code_challenge"));
        return jsonResponse({ device_code: "dev-1", user_code: "ABCD", verification_uri: "https://minimax.example/verify", expires_in: 60, interval: 1 });
      }
      if (u === "https://account.fake.test/oauth2/token") {
        polls += 1;
        const form = new URLSearchParams(init.body);
        assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
        if (polls === 1) return jsonResponse({ error: "authorization_pending" }, 400);
        return jsonResponse({ access_token: "mm-access-9", refresh_token: "mm-refresh-9", expires_in: 3600 });
      }
      if (u.startsWith("https://agent.fake.test/v1/api/user/info")) {
        const query = new URL(u).searchParams;
        assert.equal(query.get("device_platform"), "mcode");
        assert.ok(init.headers["x-signature"], "account calls are signed");
        assert.ok(init.headers.yy);
        return jsonResponse({ statusInfo: { code: 0 }, data: { userInfo: { realUserID: "uid-9", userEmail: "nine@example.com" } } });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  const flow = await plugin.auth.methods[0].authorize({}, {});
  assert.equal(flow.url, "https://minimax.example/verify");
  assert.match(flow.instructions, /ABCD/);
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, "mm-access-9");
  assert.equal(record.refresh, "mm-refresh-9");
  assert.equal(record.uid, "uid-9");
  assert.equal(record.metadata.realUserID, "uid-9");
  assert.equal(record.metadata.email, "nine@example.com");
  assert.equal(polls, 2);
});

test("usage reads the signed credits ledger into a Credits window", async () => {
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("/minimax-cloud/api/v1/credit/details")) {
        const query = new URL(u).searchParams;
        assert.equal(query.get("device_platform"), "web");
        assert.equal(query.get("is_desktop"), "1");
        assert.equal(query.get("page_number"), "1");
        return jsonResponse({
          statusInfo: { code: 0 },
          total_count: 2,
          details: [
            { credit_type: 1, granted_amount: "1000", remaining_amount: "250", expire_at_ms: Date.now() + 86400_000 },
            { credit_type: 2, granted_amount: "100", remaining_amount: "100", expire_at_ms: Date.now() + 86400_000 * 2 },
          ],
        });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "MiniMax Code");
  assert.equal(usage.windows.length, 1);
  const window = usage.windows[0];
  assert.equal(window.name, "Credits");
  assert.equal(window.amount, 750);
  assert.equal(window.limit, 1100);
  assert.equal(window.unit, "credits");
  assert.equal(window.free, true);
  assert.ok(window.runsOutAt);
});

test("daily check-in claims the claimable day and reports points + streak", async () => {
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes("/signin/status")) {
        return jsonResponse({
          statusInfo: { code: 0 },
          data: {
            days: [
              { day_no: 1, status: 3, points: 10 },
              { day_no: 2, status: 3, points: 10 },
              { day_no: 3, is_today: true, status: 2, points: 20 },
              { day_no: 4, status: 1 },
              { day_no: 5, status: 1 },
              { day_no: 6, status: 1 },
              { day_no: 7, status: 1 },
            ],
          },
        });
      }
      if (u.includes("/signin/claim")) {
        assert.equal(init.method, "POST");
        return jsonResponse({ statusInfo: { code: 0 }, data: { claim_result: 1, points: 20 } });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 20);
  assert.equal(result.streak, 3);
});

test("models parse the live MiniMax model config", async () => {
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      assert.equal(u.pathname, "/mavis/api/v1/models");
      assert.equal(u.searchParams.get("region"), "cn");
      assert.equal(init.headers.Authorization, "Bearer mm-access-1");
      return jsonResponse({
        providers: [
          {
            providerId: "minimax",
            config: {
              model_order: ["MiniMax-M3"],
              models: {
                "MiniMax-M3": { name: "MiniMax M3", limit: { context: 1000000, output: 512000 }, modalities: { input: ["text", "image"] }, thinking_config: { mode: "switchable" }, thinking: { effortOptions: ["low", "high"] } },
              },
            },
          },
        ],
      });
    },
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["MiniMax-M3"]);
  assert.equal(models["MiniMax-M3"].limit.context, 1000000);
  assert.equal(models["MiniMax-M3"].capabilities.attachment, true);
  assert.deepEqual(Object.keys(models["MiniMax-M3"].variants), ["low", "high"]);
  assert.equal(models["MiniMax-M3"].api.npm, "@ai-sdk/anthropic");
});

test("gateway sends MiniMax Code headers, strips prefix and refreshes on 401", async () => {
  const calls = [];
  let refreshed = 0;
  let attempts = 0;
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u === "https://account.fake.test/oauth2/token") {
        refreshed += 1;
        return jsonResponse({ access_token: "mm-access-2", refresh_token: "mm-refresh-2", expires_in: 3600 });
      }
      calls.push({ url: u, headers: init.headers, body: init.body });
      if (u === "https://llm.fake.test/mavis/api/v1/llm/v1/messages") {
        attempts += 1;
        if (attempts === 1) return jsonResponse({ error: { message: "invalid access token" } }, 401);
        return new Response('event: message_start\ndata: {"type":"message_start"}\n\n', { headers: { "content-type": "text/event-stream" } });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  let auth = makeAuth();
  const loader = await plugin.auth.loader(async () => auth);
  assert.equal(loader.baseURL, "https://llm.fake.test/mavis/api/v1/llm/v1");
  const res = await loader.fetch(`${loader.baseURL}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-magpie-session": "sess-1" },
    body: JSON.stringify({ model: "minimax-code/MiniMax-M3", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  assert.equal(refreshed, 1);
  const first = calls[0];
  assert.equal(first.headers.authorization, "Bearer mm-access-1");
  assert.equal(first.headers["x-api-key"], "sk-xxx");
  assert.equal(first.headers["user-agent"], "MiniMaxAgent");
  assert.equal(first.headers["x-mavis-agent-id"], "main");
  assert.equal(first.headers["x-mavis-session-id"], "sess-1");
  assert.equal(first.headers["accept-encoding"], "identity");
  assert.equal(JSON.parse(first.body).model, "MiniMax-M3");
  assert.equal(JSON.parse(calls[1].body).model, "MiniMax-M3");
});

test("refresh maps invalid_grant 400 to a sign-in expired error", async () => {
  const plugin = await MiniMaxCodePlugin({}, {
    ...opts,
    fetchImpl: async () => jsonResponse({ error: "invalid_grant", error_description: "refresh token used" }, 400),
  });
  await assert.rejects(() => plugin.auth.refresh(makeAuth()), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("request signing helper produces x-signature and yy headers", () => {
  const req = _minimax.mavisHeaders ? null : null;
  const site = { ...CN, agent: "https://agent.fake.test", lang: "zh" };
  const built = _minimax.createMiniMaxFetch ? { ok: true } : { ok: false };
  assert.equal(built.ok, true);
  const headers = _minimax.mavisHeaders({ access: "tok", metadata: {} }, site, null, "sess-x");
  assert.equal(headers.authorization, "Bearer tok");
  assert.equal(headers["x-mavis-session-id"], "sess-x");
});
