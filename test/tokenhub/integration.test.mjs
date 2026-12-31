import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { TokenhubPlugin } from "../../src/vendors/tokenhub/index.mjs";
import {
  API_BASE as REAL_API_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  cloudEnvelope,
  cloudError,
  jsonResponse,
  tokenhubError,
} from "./helpers.mjs";

const UIN = "100012345678";
const APP_ID = "1250000000";
const BROWSER_ACCESS = "at-browser-login-001";
const REFRESHED_ACCESS = "at-after-refresh-002";
const REFRESH_TOKEN = "rt-browser-refresh-001";
const OPEN_ID = "oid-browser-001";
const INITIAL_TEMP = { secretId: "temp-sid-initial", secretKey: "temp-skey-initial", token: "temp-token-initial" };
const REFRESHED_TEMP = { secretId: "temp-sid-refreshed", secretKey: "temp-skey-refreshed", token: "temp-token-refreshed" };
const FUTURE = 4_102_444_800;
const BAD_KEY = "sk-lsxa-bad-422";

function activePackage(extra = {}) {
  return {
    ProductType: "personal",
    PackageStatus: "active",
    TotalCredits: "1980",
    TotalUsed: "180.5",
    CycleCredits: "1980",
    TotalCycles: 1,
    CurrentCycle: 1,
    RemainCycles: 1,
    StartTime: "2026-12-01 00:00:00",
    ExpireTime: "2026-12-31 23:59:59",
    PeriodEndDate: "2026-12-31 23:59:59",
    AutoRenewFlag: 1,
    PrepayInquiryKey: "sv_lmp_tokenplan_eh_standard",
    ...extra,
  };
}

async function startMockBackend() {
  const state = {
    personalPlan: true,
    planKey: true,
    keys: [
      {
        ApiKeyId: "key-std-001",
        Name: "magpie-key",
        Status: "enable",
        BindType: "all",
        CreateTime: "2026-12-01 10:00:00",
        Uin: UIN,
      },
    ],
    tempError: false,
    outageV1: false,
    outagePlan: false,
  };
  const requests = [];

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      void (async () => {
        const url = new URL(req.url, `http://${req.headers.host}`);
        const headers = new Headers(req.headers);
        let body = null;
        if (raw.trim()) {
          try {
            body = JSON.parse(raw);
          } catch {
            body = raw;
          }
        }
        requests.push({
          method: req.method,
          path: url.pathname,
          search: url.search,
          headers,
          body,
          raw,
        });

        const json = (status, payload) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(payload));
        };
        const redirect = (location) => {
          res.writeHead(302, { location });
          res.end();
        };

        // --- mock OAuth portal: redirect to the loopback callback with tokens ---
        if (req.method === "GET" && url.pathname === "/oauth/authorize") {
          const outer = new URL(url.searchParams.get("redirect_url"));
          const loopback = new URL(outer.searchParams.get("redirect_url"));
          loopback.searchParams.set("open_id", OPEN_ID);
          loopback.searchParams.set("access_token", BROWSER_ACCESS);
          loopback.searchParams.set("refresh_token", REFRESH_TOKEN);
          loopback.searchParams.set("expires_at", String(FUTURE));
          loopback.searchParams.set("state", url.searchParams.get("state") ?? "");
          loopback.searchParams.set("site", outer.searchParams.get("site") ?? "cn");
          loopback.searchParams.set("redirect_url", `${url.origin}/done`);
          redirect(loopback.href);
          return;
        }
        if (req.method === "GET" && url.pathname === "/done") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<html><body>done</body></html>");
          return;
        }

        // --- mock TokenHub OAuth backend ---
        if (req.method === "POST" && url.pathname === "/cli/get_temp_cred") {
          if (state.tempError) {
            json(502, { Error: { Code: "FailedOperation", Message: "user access token error or expire" } });
            return;
          }
          const creds = body?.AccessToken === REFRESHED_ACCESS ? REFRESHED_TEMP : INITIAL_TEMP;
          if (body?.AccessToken !== BROWSER_ACCESS && body?.AccessToken !== REFRESHED_ACCESS) {
            json(502, { Error: { Code: "FailedOperation", Message: "user access token error or expire" } });
            return;
          }
          json(200, {
            SecretId: creds.secretId,
            SecretKey: creds.secretKey,
            Token: creds.token,
            ExpiresAt: FUTURE,
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/cli/refresh_user_token") {
          if (body?.RefreshToken !== REFRESH_TOKEN || body?.OpenId !== OPEN_ID || body?.Site !== "cn") {
            json(502, { Error: { Code: "FailedOperation.RefreshTokenError", Message: "refresh user access token error!" } });
            return;
          }
          json(200, { AccessToken: REFRESHED_ACCESS, ExpiresAt: FUTURE });
          return;
        }

        // --- mock Tencent Cloud API (TC3-signed) ---
        if (req.method === "POST" && url.pathname === "/") {
          const action = headers.get("x-tc-action");
          const authorization = headers.get("authorization") ?? "";
          const entry = { action, body, token: headers.get("x-tc-token"), authorization };
          requests.push({ method: "CLOUD", path: "/", action, body, token: entry.token, authorization });
          if (!authorization.startsWith("TC3-HMAC-SHA256 Credential=")) {
            json(200, cloudError("AuthFailure.SignatureFailure", "missing TC3 signature"));
            return;
          }
          const expectedVersion = action === "GetUserAppId" ? "2019-01-16" : "2026-03-22";
          if (headers.get("x-tc-version") !== expectedVersion || headers.get("x-tc-region") !== "ap-guangzhou") {
            json(200, cloudError("InvalidParameter", "unexpected version or region"));
            return;
          }
          if (entry.token !== INITIAL_TEMP.token && entry.token !== REFRESHED_TEMP.token) {
            json(200, cloudError("AuthFailure.TokenFailure", "bad temp token"));
            return;
          }
          switch (action) {
            case "GetUserAppId":
              json(200, cloudEnvelope({ Uin: UIN, OwnerUin: UIN, AppId: Number(APP_ID) }));
              return;
            case "DescribeTokenPlanPersonalPackage": {
              const type = body?.ProductType;
              if (type === "personal" && state.personalPlan) json(200, cloudEnvelope(activePackage()));
              else json(200, cloudEnvelope({ ProductType: type, PackageStatus: "unpurchased" }));
              return;
            }
            case "DescribeTokenPlanPersonalApiKey":
              if (state.personalPlan && state.planKey) {
                json(
                  200,
                  cloudEnvelope({
                    ApiKeyId: "key-plan-001",
                    Name: "个人版共享 Key",
                    Status: "enable",
                    Uin: UIN,
                    AppId: APP_ID,
                  }),
                );
              } else {
                json(200, cloudEnvelope({}));
              }
              return;
            case "DescribeTokenPlanPersonalApiKeySecret":
              if (state.planKey) json(200, cloudEnvelope({ ApiKey: TEST_PLAN_KEY }));
              else json(200, cloudError("ResourceNotFound", "no personal key"));
              return;
            case "DescribeApiKeyList":
              json(200, cloudEnvelope({ ApiKeySet: state.keys, TotalCount: state.keys.length }));
              return;
            case "DescribeApiKey": {
              const wanted = body?.ApiKeyId ?? body?.ApiKey;
              if (wanted === "key-std-001" || wanted === TEST_KEY) {
                json(
                  200,
                  cloudEnvelope({
                    ApiKeyId: "key-std-001",
                    Name: "magpie-key",
                    ApiKey: TEST_KEY,
                    Status: "enable",
                    Uin: UIN,
                    AppId: APP_ID,
                    QuotaStatus: "active",
                    QuotaSet: [
                      {
                        PkgId: "pkg-key-quota",
                        Status: 1,
                        CycleUnit: "m",
                        CycleCredits: "5000000",
                        CycleUsed: "1200000",
                        StartTime: "2026-12-01 00:00:00",
                        ExpireTime: "2027-01-01 00:00:00",
                      },
                    ],
                  }),
                );
              } else {
                json(200, cloudError("ResourceNotFound.ApiKeyNotFound", "not found"));
              }
              return;
            }
            case "DescribeUsageRankList":
              json(
                200,
                cloudEnvelope({
                  TotalStats: {
                    TotalToken: 900000,
                    InputTotalToken: 700000,
                    OutputTotalToken: 200000,
                    CacheTotalToken: 50000,
                  },
                }),
              );
              return;
            case "DescribeModelList":
              json(
                200,
                cloudEnvelope({
                  ModelSet: [
                    {
                      ModelId: "hy4-flash",
                      DisplayName: "Hy4 flash (control)",
                      ModelSpec: { ContextLength: "1M", MaxOutputToken: "64k" },
                      Tags: ["深度思考", "图片理解"],
                      ReleaseAt: "2026-12-01",
                    },
                    { ModelId: "glm-5.3", DisplayName: "GLM-5.3 (control)", ModelSpec: {}, Tags: [] },
                    { ModelId: "tc-code-latest", DisplayName: "Auto (control)", ModelSpec: {}, Tags: [] },
                  ],
                  TotalCount: 3,
                }),
              );
              return;
            default:
              json(200, cloudError("InvalidAction", `unknown action ${action}`));
              return;
          }
        }

        // --- mock TokenHub data plane ---
        const auth = headers.get("authorization") ?? "";
        const jsonBody = body && typeof body === "object" ? body : {};
        if (req.method === "GET" && url.pathname === "/v1/models") {
          if (state.outageV1) {
            json(503, cloudError("503001", "temporarily unavailable").Response.Error);
            return;
          }
          if (auth !== `Bearer ${TEST_KEY}`) {
            json(401, {
              error: {
                type: "authentication_error",
                code: "401002",
                message: "The API Key does not exist or signature verification failed.",
                message_zh: "API Key 不存在或签名校验失败",
              },
            });
            return;
          }
          json(200, {
            object: "list",
            data: [
              { id: "hy4-flash", object: "model", name: "hy4-flash", created: 1_798_000_000, status: "online" },
              { id: "deepseek/deepseek-v4-pro", object: "model", name: "DeepSeek-V4-Pro", created: 1_798_000_000, status: "online" },
              { id: "glm-5.3", object: "model", name: "GLM-5.3", created: 1_700_000_000, status: "pre-offline" },
              { id: "hy-image-v3.5", object: "model", name: "Hy-Image-3.5", created: 1_750_000_000, status: "online" },
            ],
          });
          return;
        }
        if (req.method === "GET" && url.pathname === "/plan/v3/models") {
          if (state.outagePlan) {
            json(503, { error: { code: "503001", message: "temporarily unavailable" } });
            return;
          }
          if (auth !== `Bearer ${TEST_PLAN_KEY}`) {
            json(401, {
              error: {
                type: "authentication_error",
                code: "401002",
                message: "The API Key does not exist or signature verification failed.",
              },
            });
            return;
          }
          json(200, {
            object: "list",
            data: [
              { id: "glm-5.3", object: "model", name: "glm-5.3", created: 1_780_000_000, status: "online" },
              { id: "tc-code-latest", object: "model", name: "tc-code-latest", created: 1_790_000_000, status: "online" },
              { id: "hy4", object: "model", name: "hy4", created: 1_790_000_000, status: "online" },
              { id: "hy3", object: "model", name: "hy3", created: 1_790_000_000, status: "pre-offline" },
            ],
          });
          return;
        }
        if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/plan/v3/chat/completions")) {
          const expected = url.pathname.startsWith("/plan/") ? TEST_PLAN_KEY : TEST_KEY;
          if (auth !== `Bearer ${expected}`) {
            json(401, {
              error: {
                type: "authentication_error",
                code: "401002",
                message: "The API Key does not exist or signature verification failed.",
                message_zh: "API Key 不存在或签名校验失败",
              },
            });
            return;
          }
          if (jsonBody.stream) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
            setTimeout(() => {
              res.write('data: {"choices":[{"delta":{"content":"，TokenHub"}}]}\n\n');
              res.write("data: [DONE]\n\n");
              res.end();
            }, 5);
            return;
          }
          json(200, {
            id: "chatcmpl-local",
            object: "chat.completion",
            model: jsonBody.model,
            choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
          });
          return;
        }

        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `no route ${req.method} ${url.pathname}` }));
      })().catch((error) => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(error?.message ?? error) }));
      });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    state,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

function pluginOptions(base) {
  return {
    site: "cn",
    region: "gz",
    base_url: `${base}/v1`,
    plan_base_url: `${base}/plan/v3`,
    console_base_url: base,
    api_endpoint: base,
    cam_endpoint: base,
    oauth_auth_url: `${base}/oauth/authorize`,
    oauth_backend: base,
    oauth_callback_path: "/cli/auth",
    oauth_token_prefix: "/cli",
    oauth_app_id: 123456,
    oauth_landing_url: `${base}/done`,
    timeout_ms: 4000,
    login_timeout_ms: 30_000,
  };
}

function mockOAuthBrowserLauncher() {
  // Simulates the system browser launched by the plugin: open the OAuth
  // authorize URL, follow the portal redirect to the loopback callback, then
  // expose Tencent Cloud cookies like CDP Storage.getCookies would.
  return async ({ loginUrl }) => {
    assert.equal(loginUrl.startsWith("http://127.0.0.1:"), true);
    assert.equal(loginUrl.includes("/oauth/authorize?"), true);
    const portal = await fetch(loginUrl, { redirect: "manual" });
    assert.equal(portal.status, 302);
    const loopback = portal.headers.get("location");
    assert.equal(loopback.startsWith("http://localhost:"), true);
    const callbackResponse = await fetch(loopback, { redirect: "manual" });
    assert.equal(callbackResponse.status === 302 || callbackResponse.status === 400, true);
    return {
      cookies: async () => [{ name: "skey", value: "mock-tencent-skey", domain: "127.0.0.1", path: "/", expires: 4_102_444_800 }],
      isAlive: () => true,
      close: async () => {},
    };
  };
}

function assertBrowserFlow(flow) {
  assert.equal(flow.url, "");
  assert.equal(flow.opened, true);
  assert.equal(flow.method, "auto");
  assert.match(flow.instructions, /腾讯云/);
}

function cloudActions(requests) {
  return requests.filter((request) => request.method === "CLOUD").map((request) => request.action);
}

test("end-to-end: OAuth login discovers a personal Token Plan key, reads credits, lists models and streams chat", async () => {
  const backend = await startMockBackend();
  try {
    const persisted = [];
    const client = {
      auth: {
        async set(arg) {
          persisted.push(arg);
        },
      },
    };
    const plugin = await TokenhubPlugin({ client }, { fetchImpl: fetch, browserLauncher: mockOAuthBrowserLauncher(), ...pluginOptions(backend.base) });

    // 1. Zero-input browser login: auth URL -> loopback callback -> temp credential -> key discovery.
    const flow = await plugin.auth.methods[0].authorize(undefined, {});
    assertBrowserFlow(flow);
    const signIn = await flow.callback();
    assert.equal(signIn.type, "success");
    assert.equal(signIn.key, TEST_PLAN_KEY);
    assert.equal(signIn.accountId, UIN);
    assert.equal(signIn.metadata.loginMethod, "browser");
    assert.equal(signIn.metadata.consoleCookie, "skey=mock-tencent-skey");
    assert.equal(signIn.metadata.site, "cn");
    assert.equal(signIn.metadata.region, "gz");
    assert.equal(signIn.metadata.apiKeyType, "personal_plan");
    assert.equal(signIn.metadata.apiKeyId, "key-plan-001");
    assert.equal(signIn.metadata.apiKeyName, "个人版共享 Key");
    assert.equal(signIn.metadata.planSeries, "common");
    assert.equal(signIn.metadata.uin, UIN);
    assert.equal(signIn.metadata.appId, APP_ID);
    assert.deepEqual(signIn.metadata.oauth, {
      openId: OPEN_ID,
      accessToken: BROWSER_ACCESS,
      refreshToken: REFRESH_TOKEN,
      expiresAt: FUTURE,
    });
    assert.deepEqual(signIn.metadata.cloud, {
      secretId: INITIAL_TEMP.secretId,
      secretKey: INITIAL_TEMP.secretKey,
      token: INITIAL_TEMP.token,
      expiresAt: FUTURE,
    });

    const loginActions = cloudActions(backend.requests);
    assert.deepEqual(loginActions, [
      "GetUserAppId",
      "DescribeTokenPlanPersonalPackage",
      "DescribeTokenPlanPersonalApiKey",
      "DescribeTokenPlanPersonalApiKeySecret",
    ]);
    assert.equal(
      backend.requests.some((request) => request.path === "/v1/models"),
      false,
      "plan key is verified against /plan/v3/models, not /v1/models",
    );
    assert.equal(
      backend.requests.some((request) => request.path === "/plan/v3/models" && request.headers.get("authorization") === `Bearer ${TEST_PLAN_KEY}`),
      true,
    );
    const tempCall = backend.requests.find((request) => request.path === "/cli/get_temp_cred");
    assert.equal(tempCall.body.AccessToken, BROWSER_ACCESS);
    assert.equal(tempCall.body.Site, "cn");
    assert.equal(typeof tempCall.body.TraceId, "string");
    assert.equal(
      backend.requests.find((request) => request.path === "/oauth/authorize").search.includes("app_id=123456"),
      true,
    );

    let currentAuth = {
      type: "api",
      key: signIn.key,
      accountId: signIn.accountId,
      metadata: signIn.metadata,
    };
    const getAuth = async () => currentAuth;

    // 2. Usage: personal Token Plan credits + 30-day usage; no API key quota call for plan keys.
    const usage = await plugin.auth.usage(getAuth, { id: "tokenhub" });
    assert.equal(usage.plan, "通用 Token Plan");
    assert.equal(usage.user, UIN);
    assert.equal(usage.renew, "auto");
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows.length, 2);
    assert.deepEqual(usage.windows[0], {
      name: "通用 Token Plan · Standard",
      balance: 1799.5,
      balanceText: "1,799.5",
      unit: "credits",
      display: "剩余 1,799.5 / 1,980 积分 · 第 1/1 期",
      resetsAt: "2026-12-31T15:59:59.000Z",
    });
    assert.equal(usage.windows[1].name, "近 30 天 Token 用量");
    assert.equal(usage.windows[1].aside, true);
    assert.equal(usage.windows[1].display, "输入 700,000（含缓存 50,000） · 输出 200,000 · 合计 900,000 tokens");
    assert.equal(cloudActions(backend.requests).includes("DescribeApiKey"), false);
    const cloudTokens = backend.requests.filter((request) => request.method === "CLOUD").map((request) => request.token);
    assert.equal(cloudTokens.every((token) => token === INITIAL_TEMP.token), true);

    // 3. Models: /plan/v3/models + DescribeModelList enrichment + Token Plan tags.
    const models = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(models).sort(), ["glm-5.3", "hy3", "hy4", "tc-code-latest"]);
    const glm = models["glm-5.3"];
    assert.equal(glm.name, "GLM-5.3 (control)");
    assert.deepEqual(glm.limit, { context: 1_000_000, output: 128_000 });
    assert.equal(glm.reasoning, true);
    assert.equal(glm.tag, "Token Plan");
    assert.equal(glm.api.url, `${backend.base}/plan/v3`);
    assert.equal(models.hy3.tag, "即将下线");
    assert.equal(models["tc-code-latest"].name, "Auto (control)");
    assert.equal(models["tc-code-latest"].tag, "Token Plan");
    const describeModelCalls = cloudActions(backend.requests).filter((action) => action === "DescribeModelList").length;
    assert.equal(describeModelCalls, 1);

    // Catalog cache: another model refresh within TTL does not call DescribeModelList again.
    const modelsAgain = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(modelsAgain).sort(), ["glm-5.3", "hy3", "hy4", "tc-code-latest"]);
    assert.equal(
      cloudActions(backend.requests).filter((action) => action === "DescribeModelList").length,
      1,
    );

    // 4. Gateway: plan base, streaming SSE passthrough, body mapping and header hygiene.
    const loader = await plugin.auth.loader(getAuth);
    assert.equal(loader.baseURL, `${backend.base}/plan/v3`);
    assert.equal(loader.apiKey, TEST_PLAN_KEY);
    const streamed = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
      method: "POST",
      headers: {
        authorization: "Bearer stale-key",
        "x-api-key": "stale-x-key",
        cookie: "sid=abc",
        "x-magpie-account": UIN,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: "tokenhub/glm-5.3",
        messages: [
          { role: "developer", content: "be brief" },
          { role: "user", content: "ping" },
        ],
        max_completion_tokens: 32,
        reasoning_effort: "high",
        stream: true,
      }),
    });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get("content-type"), "text/event-stream");
    const streamText = await streamed.text();
    assert.match(streamText, /"content":"你好"/);
    assert.match(streamText, /"content":"，TokenHub"/);
    assert.match(streamText, /data: \[DONE\]/);

    const chatRequest = backend.requests.find(
      (request) => request.path === "/plan/v3/chat/completions" && request.body?.stream === true,
    );
    assert.equal(chatRequest.search, "?trace=local");
    assert.equal(chatRequest.headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);
    assert.equal(chatRequest.headers.get("x-api-key"), null);
    assert.equal(chatRequest.headers.get("cookie"), null);
    assert.equal(chatRequest.headers.get("x-magpie-account"), null);
    assert.equal(chatRequest.headers.get("accept"), "text/event-stream");
    const forwarded = chatRequest.body;
    assert.equal(forwarded.model, "glm-5.3");
    assert.equal(forwarded.messages[0].role, "system");
    assert.equal(forwarded.max_tokens, 32);
    assert.equal("max_completion_tokens" in forwarded, false);
    assert.equal(forwarded.reasoning_effort, "high");

    const nonStream = await loader.fetch(`${backend.base}/plan/v3/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(nonStream.status, 200);
    assert.equal((await nonStream.json()).choices[0].message.content, "pong");

    // 5. Invalid key: models hook marks the account expired, gateway preserves 401 body + marks expired.
    currentAuth = { ...currentAuth, key: BAD_KEY };
    await assert.rejects(
      () => plugin.provider.models({ models: {} }, { auth: currentAuth }),
      (error) => {
        assert.equal(error.signIn, "expired");
        assert.match(error.message, /TokenHub API Key 无效、被禁用或已失效/);
        assert.equal(error.message.includes(BAD_KEY), false);
        return true;
      },
    );
    const badResponse = await loader.fetch(`${backend.base}/plan/v3/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(badResponse.status, 401);
    assert.equal(badResponse.headers.get("x-magpie-sign-in"), "expired");
    const badBody = await badResponse.json();
    assert.equal(badBody.error.code, "401002");

    // 6. Plan model-list outage falls back to the previous successful list with a marker.
    currentAuth = { ...currentAuth, key: signIn.key };
    backend.state.outagePlan = true;
    const fallback = await plugin.provider.models({ models: { "old-model": { id: "old-model", name: "Old" } } }, { auth: currentAuth });
    // The plan model-list fallback via DescribeTokenPlanPersonalModelList failed too (mock only implements DescribeModelList),
    // so the account keeps the previous list and flags the fallback reason.
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
    assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /TokenHub 模型列表获取失败/);
    assert.deepEqual(fallback["old-model"], { id: "old-model", name: "Old" });
    backend.state.outagePlan = false;

    // Nothing persisted for an unrefreshed account.
    assert.equal(persisted.length, 0);
  } finally {
    await backend.close();
  }
});

test("end-to-end: manual API key + OAuth login reads key quota and models; key-only fallback keeps working", async () => {
  const backend = await startMockBackend();
  backend.state.personalPlan = false;
  backend.state.planKey = false;
  try {
    const plugin = await TokenhubPlugin({}, { fetchImpl: fetch, browserLauncher: mockOAuthBrowserLauncher(), ...pluginOptions(backend.base) });

    // Method 2: browser login + user-supplied API key (no key discovery calls).
    const flow = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
    assertBrowserFlow(flow);
    const signIn = await flow.callback();
    assert.equal(signIn.type, "success");
    assert.equal(signIn.key, TEST_KEY);
    assert.equal(signIn.accountId, UIN);
    assert.equal(signIn.metadata.apiKeyType, "api_key");
    assert.equal("apiKeyId" in signIn.metadata, false);
    assert.equal(signIn.metadata.uin, UIN);
    assert.deepEqual(cloudActions(backend.requests), ["GetUserAppId"]);
    assert.equal(
      backend.requests.find((request) => request.path === "/plan/v3/models"),
      undefined,
      "manual key does not trigger key discovery",
    );

    let currentAuth = {
      type: "api",
      key: signIn.key,
      accountId: signIn.accountId,
      metadata: signIn.metadata,
    };
    const getAuth = async () => currentAuth;

    // Usage: key quota looked up by plaintext key + 30-day usage.
    const usage = await plugin.auth.usage(getAuth, { id: "tokenhub" });
    assert.equal(usage.plan, "按量付费");
    assert.equal(usage.user, UIN);
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows.length, 2);
    assert.equal(usage.windows[0].name, "每月 Token 限额");
    assert.equal(usage.windows[0].used, 24);
    assert.equal(usage.windows[0].display, "已用 1,200,000 / 5,000,000 tokens");
    assert.equal(usage.windows[1].name, "近 30 天 Token 用量");
    const keyCall = backend.requests.find((request) => request.action === "DescribeApiKey");
    assert.deepEqual(keyCall.body, { Platform: "maas", ApiKey: TEST_KEY });

    // Models: /v1/models + control-plane enrichment; non-chat filtered; pre-offline tagged.
    const models = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(models).sort(), ["deepseek/deepseek-v4-pro", "glm-5.3", "hy4-flash"]);
    assert.equal(models["hy4-flash"].name, "Hy4 flash (control)");
    assert.equal(models["hy4-flash"].reasoning, true);
    assert.equal(models["hy4-flash"].attachment, true);
    assert.equal("tag" in models["hy4-flash"], false);
    assert.equal(models["deepseek/deepseek-v4-pro"].tag, "原厂直供");
    assert.equal(models["glm-5.3"].tag, "即将下线");
    assert.equal(models["hy4-flash"].api.url, `${backend.base}/v1`);

    // Gateway on the standard /v1 base.
    const loader = await plugin.auth.loader(getAuth);
    assert.equal(loader.baseURL, `${backend.base}/v1`);
    assert.equal(loader.apiKey, TEST_KEY);
    const response = await loader.fetch("https://evil.example/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "hy4-flash", messages: [{ role: "user", content: "ping" }], stream: true }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /data: \[DONE\]/);
    const chatRequest = backend.requests.find((request) => request.path === "/v1/chat/completions");
    assert.equal(chatRequest.headers.get("authorization"), `Bearer ${TEST_KEY}`);
    assert.equal(chatRequest.body.model, "hy4-flash");

    // Models outage keeps previous models with fallback markers.
    backend.state.outageV1 = true;
    const previous = { "old-model": { id: "old-model", name: "Old" } };
    const fallback = await plugin.provider.models({ models: previous }, { auth: currentAuth });
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
    assert.deepEqual(fallback["old-model"], previous["old-model"]);
    backend.state.outageV1 = false;

    // Key-only account: no quota control plane, but models and gateway work.
    currentAuth = { type: "api", key: TEST_KEY, metadata: {} };
    const keyOnlyUsage = await plugin.auth.usage(getAuth, { id: "tokenhub" });
    assert.equal(keyOnlyUsage.signIn, "kept");
    assert.deepEqual(keyOnlyUsage.windows, []);
    assert.match(keyOnlyUsage.error, /没有浏览器登录态/);
    const keyOnlyModels = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(keyOnlyModels).sort(), ["deepseek/deepseek-v4-pro", "glm-5.3", "hy4-flash"]);
    assert.equal(keyOnlyModels["hy4-flash"].name, "Hy4 flash");
    const keyOnlyLoader = await plugin.auth.loader(getAuth);
    const keyOnlyResp = await keyOnlyLoader.fetch(`${backend.base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "hy4-flash", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(keyOnlyResp.status, 200);
  } finally {
    await backend.close();
  }
});

test("end-to-end: auto-discovery falls back to a standard TokenHub API key when no personal plan exists", async () => {
  const backend = await startMockBackend();
  backend.state.personalPlan = false;
  backend.state.planKey = false;
  try {
    const plugin = await TokenhubPlugin({}, { fetchImpl: fetch, browserLauncher: mockOAuthBrowserLauncher(), ...pluginOptions(backend.base) });
    const flow = await plugin.auth.methods[0].authorize(undefined, {});
    assertBrowserFlow(flow);
    const signIn = await flow.callback();
    assert.equal(signIn.type, "success");
    assert.equal(signIn.key, TEST_KEY);
    assert.equal(signIn.metadata.apiKeyType, "api_key");
    assert.equal(signIn.metadata.apiKeyId, "key-std-001");
    assert.equal(signIn.metadata.apiKeyName, "magpie-key");
    assert.equal(signIn.metadata.uin, UIN);

    const actions = cloudActions(backend.requests);
    assert.deepEqual(actions, [
      "GetUserAppId",
      "DescribeTokenPlanPersonalPackage",
      "DescribeTokenPlanPersonalPackage",
      "DescribeApiKeyList",
      "DescribeApiKey",
    ]);
    assert.equal(
      backend.requests.some(
        (request) => request.path === "/v1/models" && request.headers.get("authorization") === `Bearer ${TEST_KEY}`,
      ),
      true,
    );
    const detailCall = backend.requests.find((request) => request.action === "DescribeApiKey");
    assert.deepEqual(detailCall.body, { Platform: "maas", ApiKeyId: "key-std-001" });

    const currentAuth = { type: "api", key: signIn.key, accountId: signIn.accountId, metadata: signIn.metadata };
    const usage = await plugin.auth.usage(async () => currentAuth, { id: "tokenhub" });
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows[0].name, "每月 Token 限额");
    assert.equal(usage.windows[1].name, "近 30 天 Token 用量");
  } finally {
    await backend.close();
  }
});

test("end-to-end: login fails cleanly with guidance when no active API key exists", async () => {
  const backend = await startMockBackend();
  backend.state.personalPlan = false;
  backend.state.planKey = false;
  backend.state.keys = [];
  try {
    const plugin = await TokenhubPlugin({}, { fetchImpl: fetch, browserLauncher: mockOAuthBrowserLauncher(), ...pluginOptions(backend.base) });
    const flow = await plugin.auth.methods[0].authorize(undefined, {});
    assertBrowserFlow(flow);
    const signIn = await flow.callback();
    assert.equal(signIn.type, "failed");
    assert.match(signIn.error, /未在 TokenHub 控制台找到已启用/);
    assert.equal(signIn.error.includes(BROWSER_ACCESS), false);
    assert.equal(signIn.error.includes(INITIAL_TEMP.secretKey), false);
    assert.equal(signIn.error.length <= 500, true);
  } finally {
    await backend.close();
  }
});

test("end-to-end: temp credential exchange failures return a failed login without exposing tokens", async () => {
  const backend = await startMockBackend();
  backend.state.tempError = true;
  try {
    const plugin = await TokenhubPlugin({}, { fetchImpl: fetch, browserLauncher: mockOAuthBrowserLauncher(), ...pluginOptions(backend.base) });
    const flow = await plugin.auth.methods[0].authorize(undefined, {});
    assertBrowserFlow(flow);
    const signIn = await flow.callback();
    assert.equal(signIn.type, "failed");
    assert.match(signIn.error, /access token|登录失败|腾讯云登录服务/);
    assert.equal(signIn.error.includes(BROWSER_ACCESS), false);
    assert.equal(signIn.error.includes(REFRESH_TOKEN), false);
  } finally {
    await backend.close();
  }
});
