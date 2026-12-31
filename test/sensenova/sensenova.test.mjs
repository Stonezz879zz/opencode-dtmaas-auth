import test from "node:test";
import assert from "node:assert/strict";

import { SenseNovaPlugin, _sensenova } from "../../src/vendors/sensenova/index.mjs";
import {
  BASE,
  FALLBACK_MODELS,
  ID,
  NAME,
  NPM,
  ORIGIN,
} from "../../src/vendors/sensenova/constants.mjs";

const KEY = "sk-sense-test-key-0123456789";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function makePlugin(fetchImpl, options = {}) {
  return SenseNovaPlugin({}, { fetchImpl, validateKeyOnLogin: false, ...options });
}

function makeAuth(metadata = {}) {
  return { type: "api", key: KEY, metadata };
}

test("exports a provider plugin with the expected shape", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, NAME);
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  assert.equal(cfg.provider[ID].website, `${ORIGIN}/`);
  assert.equal(Object.keys(cfg.provider[ID].models).length, FALLBACK_MODELS.length);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.provider.id, ID);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(typeof plugin.auth.loader, "function");
  assert.equal(typeof plugin.auth.usage, "function");
});

test("api key login validates against /models and keeps console fields optional", async () => {
  const calls = [];
  const plugin = await SenseNovaPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init?.headers) });
        return jsonResponse({ data: [] });
      },
      validateKeyOnLogin: true,
    },
  );
  const bad = await plugin.auth.methods[0].authorize({ key: "" });
  assert.equal(bad.type, "failed");
  const ok = await plugin.auth.methods[0].authorize({ key: KEY });
  assert.equal(ok.type, "success");
  assert.equal(ok.key, KEY);
  assert.equal(ok.metadata.loginMethod, "api-key");
  assert.equal(calls[0].url, `${BASE}/models`);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${KEY}`);

  const withCreds = await plugin.auth.methods[0].authorize({ key: KEY, email: "13800000000", password: "pw" });
  assert.equal(withCreds.metadata.loginMethod, "api-key+console");
  assert.equal(withCreds.metadata.email, "13800000000");
  assert.equal(withCreds.metadata.password, "pw");
});

test("api key login rejects keys the upstream answers 401 for", async () => {
  const plugin = await SenseNovaPlugin({}, { fetchImpl: async () => jsonResponse({ error: { message: "bad key" } }, 401), validateKeyOnLogin: true });
  const result = await plugin.auth.methods[0].authorize({ key: KEY });
  assert.equal(result.type, "failed");
  assert.match(result.error, /401/);
});

test("models normalize SenseNova fields and drop image-only models", async () => {
  const payload = {
    data: [
      { id: "deepseek-flash", context_length: 1048576, max_output_length: 65536, input_modalities: ["text"], output_modalities: ["text"], supported_features: ["tools", "json_mode", "reasoning"] },
      { id: "sensenova-6.8-flash-lite", context_length: 262144, max_output_length: 65536, input_modalities: ["text", "image"], output_modalities: ["text"], supported_features: ["tools"] },
      { id: "sensenova-u1.5-lite", context_length: 131072, output_modalities: ["image"] },
    ],
  };
  const plugin = await makePlugin(async () => jsonResponse(payload));
  const models = await plugin.provider.models({}, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["deepseek-flash", "sensenova-6.8-flash-lite"]);
  assert.equal(models["deepseek-flash"].limit.output, 393216, "measured output limit wins over catalogue");
  assert.equal(models["deepseek-flash"].capabilities.toolcall, true);
  assert.equal(models["deepseek-flash"].capabilities.reasoning, true);
  assert.equal(models["sensenova-6.8-flash-lite"].capabilities.attachment, true);
  assert.equal(models["deepseek-flash"].api.url, BASE);
});

test("models fall back to the built-in catalogue on upstream failure", async () => {
  const plugin = await makePlugin(async () => {
    throw new Error("network down");
  });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.equal(models[Symbol.for("magpie.fellBack")], true);
  assert.ok(models["deepseek-flash"]);
  assert.ok(models["glm-5.2"]);
});

test("models fail with a sign-in error when the API key is rejected", async () => {
  const plugin = await makePlugin(async () => jsonResponse({ error: { message: "invalid api key" } }, 401));
  await assert.rejects(() => plugin.provider.models({}, { auth: makeAuth() }), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("gateway pins the URL, injects auth and strips the model prefix", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
    return sseResponse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', "data: [DONE]\n\n"]);
  });
  const auth = makeAuth();
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "leak=1", "x-magpie-run": "x" },
    body: JSON.stringify({
      model: "sensenova/deepseek-flash",
      messages: [{ role: "developer", content: "sys" }],
      max_completion_tokens: 128,
      stream: true,
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `${BASE}/chat/completions`);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(calls[0].headers.get("cookie"), null);
  assert.equal(calls[0].headers.get("x-magpie-run"), null);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, "deepseek-flash");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.max_tokens, 128);
  assert.equal("max_completion_tokens" in body, false);
});

test("gateway maps 401 to expired and 429 to kept", async () => {
  for (const [status, expected] of [[401, "expired"], [429, "kept"]]) {
    const plugin = await makePlugin(async () => jsonResponse({ error: { message: "nope" } }, status));
    const auth = makeAuth();
    const loader = await plugin.auth.loader(async () => auth);
    const res = await loader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("x-magpie-sign-in"), expected);
  }
});

test("gateway pins requests from another host onto the configured base", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url) => {
    calls.push(String(url));
    return jsonResponse({});
  });
  const auth = makeAuth();
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch("https://evil.example/v1/chat/completions?x=1", { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.equal(calls[0], `${BASE}/chat/completions?x=1`);
});

test("API-key-only account reports a hint instead of fabricating a quota", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.deepEqual(usage.windows, []);
  assert.match(usage.error, /控制台/);
  assert.equal(usage.signIn, "kept");
});

test("console quota: refresh token renewal, pool mapping and window maths", async () => {
  const calls = [];
  const tokens = {
    accessToken: "old-access",
    refreshToken: "refresh-1",
    expiresAt: Date.now() - 1000,
    idToken: "",
    cookie: "",
    email: "",
    password: "",
    iamBase: "",
  };
  let quotaFetched = 0;
  const fetchImpl = async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith("/oauth2/token")) {
      assert.match(String(init.body), /grant_type=refresh_token/);
      return jsonResponse({ access_token: "new-access", refresh_token: "refresh-2", expires_in: 3600, id_token: "" });
    }
    if (String(url).endsWith("/lite/console/v1/tokenplan/pool-usage")) {
      quotaFetched += 1;
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer new-access");
      return jsonResponse({
        plan: { id: "free", name: "Free Plan" },
        pools: [
          {
            id: "general",
            name: "通用积分池",
            pool_type: "general",
            model_ids: [],
            grant_balance: 600000,
            window_5h: { limit: 100, remaining: 60, reset_at: 1800000000 },
            window_7d: { limit: 600000, remaining: 150000, reset_at: 1800600000 },
          },
          {
            id: "flash",
            name: "Flash-Lite积分池",
            pool_type: "dedicated",
            model_ids: ["sensenova-6.8-flash-lite"],
            window_5h: { limit: 50, remaining: 50 },
          },
        ],
      });
    }
    throw new Error(`unexpected ${url}`);
  };
  const changed = await _sensenova.ensureConsoleToken(tokens, { fetchImpl, origin: ORIGIN });
  assert.equal(changed, true);
  assert.equal(tokens.accessToken, "new-access");
  assert.equal(tokens.refreshToken, "refresh-2");
  const payload = await _sensenova.fetchPoolUsage({ fetchImpl, origin: ORIGIN, accessToken: tokens.accessToken });
  const quota = _sensenova.toQuota(payload, { scopeModel: "flash-lite" });
  assert.equal(quota.plan, "Free Plan");
  assert.equal(quota.balance, "600,000 credits");
  assert.equal(quota.windows.length, 3);
  const five = quota.windows.find((w) => w.name === "通用积分池 · 5 小时窗口");
  assert.equal(five.used, 40);
  assert.equal(five.amount, 40);
  assert.equal(five.limit, 100);
  assert.equal(five.unit, "credits");
  assert.equal(five.span, 18000);
  assert.equal(five.resetsAt, 1800000000);
  const flash = quota.windows.find((w) => w.name === "Flash-Lite积分池 · 5 小时窗口");
  assert.deepEqual(flash.models, ["sensenova-6.8-flash-lite"]);
  assert.equal(flash.amount, 0);
  assert.equal("models" in five, false);
  assert.equal(quotaFetched, 1);
});

test("usage hook reads quota with refresh token and caches it", async () => {
  const auth = makeAuth({
    consoleAccess: "a1",
    consoleRefresh: "r1",
    consoleExpires: Date.now() + 3600_000,
    consoleOrigin: ORIGIN,
  });
  let quotaCalls = 0;
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/pool-usage")) {
      quotaCalls += 1;
      return jsonResponse({
        plan: { name: "Free Plan" },
        pools: [{ id: "g", name: "通用积分池", pool_type: "general", window_5h: { limit: 10, remaining: 8 } }],
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  const first = await plugin.auth.usage(async () => auth);
  assert.equal(first.plan, "Free Plan");
  assert.equal(first.windows.length, 1);
  assert.equal(first.windows[0].used, 20);
  const second = await plugin.auth.usage(async () => auth);
  assert.equal(second.windows[0].used, 20);
  assert.equal(quotaCalls, 1, "quota is cached for quotaTtlMs");
});

test("console password login follows the PKCE challenge and redirect chain", async () => {
  const tokens = {
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    idToken: "",
    cookie: "",
    email: "user@example.com",
    password: "secret-password",
    iamBase: "",
  };
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(`${init?.method ?? "GET"} ${url}`);
    if (new URL(String(url)).pathname === "/oauth2/auth") {
      return new Response("", {
        status: 302,
        headers: { location: "https://iam.sensecoreapi.cn/iam/authn/login?login_challenge=abc123" },
      });
    }
    if (String(url).includes("checkChallenge")) {
      return jsonResponse({ is_valid: true });
    }
    if (String(url).endsWith("/v1/auth/nova/login")) {
      const body = JSON.parse(init.body);
      assert.equal(body.username, "user@example.com");
      assert.equal(body.password, "secret-password");
      assert.equal(body.challenge, "abc123");
      assert.equal(body.is_encrypt, false);
      return jsonResponse({ redirect: `https://${new URL(ORIGIN).host}/oauth2/authorize?x=1` });
    }
    if (new URL(String(url)).pathname === "/oauth2/authorize") {
      return new Response("", {
        status: 302,
        headers: { location: `${ORIGIN}/oauth2/callback?code=code-42&state=s` },
      });
    }
    if (String(url).endsWith("/oauth2/token")) {
      assert.match(String(init.body), /grant_type=authorization_code/);
      assert.match(String(init.body), /code=code-42/);
      return jsonResponse({ access_token: "console-access", refresh_token: "console-refresh", expires_in: 8600 });
    }
    throw new Error(`unexpected ${init?.method} ${url}`);
  };
  const changed = await _sensenova.ensureConsoleToken(tokens, { fetchImpl, origin: ORIGIN });
  assert.equal(changed, true);
  assert.equal(tokens.accessToken, "console-access");
  assert.equal(tokens.refreshToken, "console-refresh");
  assert.ok(tokens.expiresAt > Date.now());
  assert.ok(seen.some((line) => line.includes("checkChallenge")));
  assert.ok(seen.some((line) => line.includes("nova/login")));
});

test("gateway reports upstream network failures as 502", async () => {
  const plugin = await makePlugin(async () => {
    throw new Error("connect ECONNREFUSED");
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  const res = await loader.fetch(`${BASE}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "upstream_unreachable");
});
