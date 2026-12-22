import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { BailianPlugin } from "../../src/vendors/bailian/index.mjs";
import { rpcSignature } from "../../src/vendors/bailian/aliyun.mjs";
import {
  TEST_AK_ID,
  TEST_AK_SECRET,
  TEST_KEY,
  TEST_PLAN_KEY,
  dashScopeError,
  jsonResponse,
  openAIError,
} from "./helpers.mjs";

const MODEL_QWEN = {
  model: "qwen3.8-max",
  name: "通义千问3.8-Max",
  provider: "qwen",
  capabilities: ["TG", "Reasoning"],
  features: ["function-calling", "structured-outputs", "web-search"],
  published_time: "2025-11-11 12:00:00",
  inference_metadata: { request_modality: ["Text"], response_modality: ["Text"] },
  model_info: { context_window: 131072, max_input_tokens: 130048, max_output_tokens: 16384 },
};
const MODEL_KIMI = {
  model: "kimi-k2.5",
  name: "Kimi K2.5",
  provider: "moonshot-ai",
  capabilities: ["TG", "VU", "Reasoning"],
  features: ["function-calling"],
  inference_metadata: { request_modality: ["Text", "Image"], response_modality: ["Text"] },
  model_info: { context_window: 256000, max_output_tokens: 65536 },
};
const MODEL_IMAGE = {
  model: "qwen-image-3.0",
  name: "Qwen-Image-3.0",
  provider: "qwen",
  capabilities: ["IG"],
  features: [],
  model_info: {},
};
const CODING_MODELS = [
  { id: "kimi-k2.5", object: "model", created: 1781439068, ownedBy: "system" },
  { id: "qwen3.5-plus", object: "model", created: 1781447035, ownedBy: "system" },
  { id: "glm-5", object: "model", created: 1781449043, ownedBy: "system" },
  { id: "MiniMax-M2.5", object: "model", created: 1773633333, ownedBy: "system" },
  { id: "qwen3.6-plus", object: "model", created: 1781449033, ownedBy: "system" },
  { id: "qwen3.7-plus", object: "model", created: 1781449225, ownedBy: "system" },
];

async function startMockBackend() {
  const state = { modelsOutage: false, codingUnauthorized: false, bssUnauthorized: false };
  const requests = [];

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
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
        query: Object.fromEntries(url.searchParams.entries()),
        headers,
        body,
      });
      const json = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      const auth = headers.get("authorization") ?? "";

      // --- Standard Bailian official model list ---
      if (req.method === "GET" && url.pathname === "/api/v1/models") {
        if (auth !== `Bearer ${TEST_KEY}`) {
          json(401, {
            error: {
              message: "Incorrect API key provided.",
              type: "invalid_request_error",
              param: null,
              code: "invalid_api_key",
            },
          });
          return;
        }
        if (state.modelsOutage) {
          json(503, { error: { code: "ServiceUnavailable", message: "temporarily unavailable" } });
          return;
        }
        json(200, {
          code: null,
          message: null,
          success: true,
          request_id: "bailian-models-1",
          output: {
            total: 3,
            page_no: Number(url.searchParams.get("page_no") ?? 1),
            page_size: Number(url.searchParams.get("page_size") ?? 50),
            models: [MODEL_QWEN, MODEL_KIMI, MODEL_IMAGE],
          },
        });
        return;
      }

      // --- Coding Plan model list (public, OpenAI-style) ---
      if (req.method === "GET" && url.pathname === "/coding/v1/models") {
        if (state.codingUnauthorized) {
          json(401, {
            error: { message: "invalid access token", type: "authentication_error", code: "invalid access token or token expired" },
          });
          return;
        }
        json(200, { object: "list", data: CODING_MODELS, hasMore: false });
        return;
      }

      // --- Standard chat completions ---
      if (req.method === "POST" && url.pathname === "/compatible-mode/v1/chat/completions") {
        if (auth !== `Bearer ${TEST_KEY}`) {
          json(401, {
            error: {
              message: "Incorrect API key provided.",
              type: "invalid_request_error",
              param: null,
              code: "invalid_api_key",
            },
          });
          return;
        }
        if (body?.stream) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
          setTimeout(() => {
            res.write('data: {"choices":[{"delta":{"content":"，百炼"}}]}\n\n');
            res.write("data: [DONE]\n\n");
            res.end();
          }, 5);
          return;
        }
        json(200, {
          id: "chatcmpl-bailian",
          object: "chat.completion",
          model: body?.model,
          choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
        });
        return;
      }

      // --- Coding Plan chat completions ---
      if (req.method === "POST" && url.pathname === "/coding/v1/chat/completions") {
        if (auth !== `Bearer ${TEST_PLAN_KEY}`) {
          json(401, { error: { message: "invalid access token", type: "authentication_error", code: "invalid access token or token expired" } });
          return;
        }
        if (body?.stream) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write('data: {"choices":[{"delta":{"content":"Coding"}}]}\n\n');
          res.write('data: {"choices":[{"delta":{"content":" Plan"}}]}\n\n');
          res.end("data: [DONE]\n\n");
          return;
        }
        json(200, {
          id: "chatcmpl-coding",
          object: "chat.completion",
          model: body?.model,
          choices: [{ index: 0, message: { role: "assistant", content: "coding-pong" }, finish_reason: "stop" }],
        });
        return;
      }

      // --- Mock Alibaba Cloud BSS QueryAccountBalance (RPC signature checked) ---
      if (req.method === "GET" && url.pathname === "/bss/") {
        const query = Object.fromEntries(url.searchParams.entries());
        const { Signature, ...unsigned } = query;
        const expected = rpcSignature(unsigned, TEST_AK_SECRET, "GET").signature;
        if (query.Action !== "QueryAccountBalance" || query.Version !== "2017-12-14" || Signature !== expected) {
          json(400, { Code: "SignatureDoesNotMatch", Message: "signature mismatch", Success: false });
          return;
        }
        if (state.bssUnauthorized || query.AccessKeyId !== TEST_AK_ID) {
          json(404, { Code: "InvalidAccessKeyId.NotFound", Message: "Specified access key is not found.", Success: false });
          return;
        }
        json(200, {
          Code: "200",
          Message: "success",
          RequestId: "req-bss-mock",
          Success: true,
          Data: {
            AvailableAmount: "1234.50",
            AvailableCashAmount: "1200.00",
            CreditAmount: "0.00",
            Currency: "CNY",
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/__unused") {
        json(200, { ok: true });
        return;
      }
      // Unused helpers keep imports referenced for consistency with other suites.
      void dashScopeError;
      void openAIError;
      void jsonResponse;
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `no route ${req.method} ${url.pathname}` }));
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
    base_url: `${base}/compatible-mode/v1`,
    coding_base_url: `${base}/coding/v1`,
    bss_endpoint: `${base}/bss`,
    timeout_ms: 4000,
  };
}

test("end-to-end: Bailian API key login validates, lists models and streams chat", async () => {
  const backend = await startMockBackend();
  try {
    const plugin = await BailianPlugin({}, { fetchImpl: fetch, ...pluginOptions(backend.base) });

    // 1. API key login validates against /api/v1/models (page_size=1).
    const signIn = await plugin.auth.methods[0].authorize({ apiKey: TEST_KEY });
    assert.equal(signIn.type, "success");
    assert.equal(signIn.key, TEST_KEY);
    assert.equal(signIn.metadata.loginMethod, "api-key");
    assert.equal(signIn.metadata.apiKeyType, "api_key");
    assert.equal(signIn.metadata.site, "cn");
    assert.equal(signIn.metadata.region, "beijing");
    const validation = backend.requests.find((req) => req.path === "/api/v1/models");
    assert.equal(validation.headers.get("authorization"), `Bearer ${TEST_KEY}`);
    assert.equal(validation.query.page_size, "1");
    assert.equal(validation.query.page_no, "1");

    // 2. Models: official list with limits/modalities, non-chat filtered.
    let currentAuth = { type: "api", key: signIn.key, accountId: "acct-1", metadata: signIn.metadata };
    const getAuth = async () => currentAuth;
    const models = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(models).sort(), ["kimi-k2.5", "qwen3.8-max"]);
    assert.equal(models["qwen3.8-max"].name, "通义千问3.8-Max");
    assert.deepEqual(models["qwen3.8-max"].limit, { context: 131072, output: 16384 });
    assert.equal(models["qwen3.8-max"].reasoning, true);
    assert.equal(models["qwen3.8-max"].structured_output, true);
    assert.equal(models["qwen3.8-max"].tool_call, true);
    assert.equal(models["qwen3.8-max"].attachment, false);
    assert.equal(models["qwen3.8-max"].api.url, `${backend.base}/compatible-mode/v1`);
    assert.equal(models["kimi-k2.5"].attachment, true);
    assert.deepEqual(models["kimi-k2.5"].limit, { context: 256000, output: 65536 });
    assert.equal(models["kimi-k2.5"].reasoning, true);
    const modelListCalls = backend.requests.filter((req) => req.path === "/api/v1/models");
    assert.equal(modelListCalls.length, 2, "login validation + provider.models");
    assert.equal(modelListCalls[1].query.language, "zh-CN");

    // 3. Usage without an AccessKey returns guidance instead of a fake balance.
    const guidance = await plugin.auth.usage(getAuth, { id: "bailian" });
    assert.equal(guidance.signIn, "kept");
    assert.deepEqual(guidance.windows, []);
    assert.match(guidance.error, /不提供余额\/额度查询接口/);

    // 4. Gateway: URL pinning, header hygiene, body mapping and streaming SSE.
    const loader = await plugin.auth.loader(getAuth);
    assert.equal(loader.baseURL, `${backend.base}/compatible-mode/v1`);
    assert.equal(loader.apiKey, TEST_KEY);
    const streamed = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
      method: "POST",
      headers: {
        authorization: "Bearer stale-key",
        "x-api-key": "stale-x-key",
        cookie: "sid=abc",
        "x-magpie-account": "acct-1",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: "bailian/qwen3.7-plus",
        messages: [
          { role: "developer", content: "be brief" },
          { role: "user", content: "ping" },
        ],
        max_completion_tokens: 32,
        enable_thinking: true,
        stream: true,
      }),
    });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get("content-type"), "text/event-stream");
    const streamText = await streamed.text();
    assert.match(streamText, /"content":"你好"/);
    assert.match(streamText, /"content":"，百炼"/);
    assert.match(streamText, /data: \[DONE\]/);
    const chatRequest = backend.requests.find(
      (req) => req.path === "/compatible-mode/v1/chat/completions" && req.body?.stream === true,
    );
    assert.equal(chatRequest.search, "?trace=local");
    assert.equal(chatRequest.headers.get("authorization"), `Bearer ${TEST_KEY}`);
    assert.equal(chatRequest.headers.get("x-api-key"), null);
    assert.equal(chatRequest.headers.get("cookie"), null);
    assert.equal(chatRequest.headers.get("x-magpie-account"), null);
    assert.equal(chatRequest.headers.get("accept"), "text/event-stream");
    assert.equal(chatRequest.body.model, "qwen3.7-plus");
    assert.equal(chatRequest.body.messages[0].role, "system");
    assert.equal(chatRequest.body.max_tokens, 32);
    assert.equal("max_completion_tokens" in chatRequest.body, false);
    assert.equal(chatRequest.body.enable_thinking, true);

    const nonStream = await loader.fetch(`${backend.base}/compatible-mode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen3.8-max", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(nonStream.status, 200);
    assert.equal((await nonStream.json()).choices[0].message.content, "pong");

    // 5. Invalid key: provider.models throws signIn expired; gateway preserves 401 + marks expired.
    currentAuth = { ...currentAuth, key: "sk-bad-key-000" };
    await assert.rejects(
      () => plugin.provider.models({ models: {} }, { auth: currentAuth }),
      (error) => {
        assert.equal(error.signIn, "expired");
        assert.match(error.message, /阿里云百炼 API Key 无效、被禁用或与当前地域\/站点不匹配/);
        assert.equal(error.message.includes(TEST_PLAN_KEY), false);
        return true;
      },
    );
    const unauthorized = await loader.fetch(`${backend.base}/compatible-mode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen3.8-max", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("x-magpie-sign-in"), "expired");
    assert.equal((await unauthorized.json()).error.code, "invalid_api_key");

    // 6. Outage keeps the previous model list with fallback markers.
    currentAuth = { ...currentAuth, key: TEST_KEY };
    backend.state.modelsOutage = true;
    const previous = { "old-model": { id: "old-model", name: "Old" } };
    const fallback = await plugin.provider.models({ models: previous }, { auth: currentAuth });
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
    assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /阿里云百炼模型列表获取失败/);
    assert.equal(fallback["old-model"], previous["old-model"]);
    backend.state.modelsOutage = false;

    // 7. A bad key is rejected at login time by online validation.
    const rejected = await plugin.auth.methods[0].authorize({ apiKey: "sk-bad-key-000" });
    assert.equal(rejected.type, "failed");
    assert.match(rejected.error, /无效|不匹配/);
  } finally {
    await backend.close();
  }
});

test("end-to-end: Coding Plan key uses /v1 base, tags models, shows plan limits and calls plan chat", async () => {
  const backend = await startMockBackend();
  try {
    const plugin = await BailianPlugin({}, { fetchImpl: fetch, ...pluginOptions(backend.base) });
    const signIn = await plugin.auth.methods[0].authorize({ apiKey: TEST_PLAN_KEY });
    assert.equal(signIn.type, "success");
    assert.equal(signIn.metadata.apiKeyType, "coding_plan");
    assert.match(signIn.metadata.apiKeyTypeLabel, /Coding Plan/);
    assert.equal(
      backend.requests.some((req) => req.path === "/api/v1/models"),
      false,
      "plan keys skip online validation",
    );

    let currentAuth = { type: "api", key: signIn.key, accountId: "acct-plan", metadata: signIn.metadata };
    const getAuth = async () => currentAuth;

    const models = await plugin.provider.models({ models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(models).sort(), [
      "MiniMax-M2.5",
      "glm-5",
      "kimi-k2.5",
      "qwen3.5-plus",
      "qwen3.6-plus",
      "qwen3.7-plus",
    ]);
    assert.equal(models["qwen3.7-plus"].name, "Qwen3.7-Plus");
    assert.equal(models["qwen3.7-plus"].tag, "Coding Plan");
    assert.equal(models["qwen3.7-plus"].reasoning, true);
    assert.equal(models["qwen3.7-plus"].attachment, true);
    assert.equal(models["kimi-k2.5"].limit.context, 256000);
    assert.equal(models["qwen3.7-plus"].api.url, `${backend.base}/coding/v1`);
    const codingModelsCall = backend.requests.find((req) => req.path === "/coding/v1/models");
    assert.equal(codingModelsCall.headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);

    const usage = await plugin.auth.usage(getAuth, { id: "bailian" });
    assert.equal(usage.plan, "Coding Plan");
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows.length, 1);
    assert.equal(usage.windows[0].name, "Coding Plan 限额");
    assert.equal(usage.windows[0].aside, true);
    assert.equal("error" in usage, false);

    const loader = await plugin.auth.loader(getAuth);
    assert.equal(loader.baseURL, `${backend.base}/coding/v1`);
    const streamed = await loader.fetch("https://evil.example/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ model: "bailian/qwen3.7-plus", messages: [{ role: "user", content: "ping" }], stream: true }),
    });
    assert.equal(streamed.status, 200);
    const text = await streamed.text();
    assert.match(text, /"content":"Coding"/);
    assert.match(text, /"content":" Plan"/);
    const call = backend.requests.find((req) => req.path === "/coding/v1/chat/completions");
    assert.equal(call.headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);
    assert.equal(call.body.model, "qwen3.7-plus");

    // Invalid key on a coding host: 401 from /models is marked expired; the public
    // /v1/models list alone cannot validate a plan key, so simulate an auth failure.
    currentAuth = { ...currentAuth, key: "sk-sp-bad-000" };
    backend.state.codingUnauthorized = true;
    await assert.rejects(
      () => plugin.provider.models({ models: {} }, { auth: currentAuth }),
      (error) => error.signIn === "expired",
    );
    const rejected = await loader.fetch(`${backend.base}/coding/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen3.7-plus", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.get("x-magpie-sign-in"), "expired");
    assert.equal((await rejected.json()).error.code, "invalid access token or token expired");
    backend.state.codingUnauthorized = false;
  } finally {
    await backend.close();
  }
});

test("end-to-end: API key + Alibaba Cloud AccessKey login shows account balance alongside plan limits", async () => {
  const backend = await startMockBackend();
  try {
    const plugin = await BailianPlugin({}, { fetchImpl: fetch, ...pluginOptions(backend.base) });

    const signIn = await plugin.auth.methods[1].authorize({
      apiKey: TEST_KEY,
      accessKeyId: TEST_AK_ID,
      accessKeySecret: TEST_AK_SECRET,
    });
    assert.equal(signIn.type, "success");
    assert.equal(signIn.metadata.loginMethod, "api-key+accesskey");
    assert.deepEqual(signIn.metadata.aliyunAccessKey, {
      accessKeyId: TEST_AK_ID,
      accessKeySecret: TEST_AK_SECRET,
    });

    const standardAuth = { type: "api", key: signIn.key, accountId: "acct-ak", metadata: signIn.metadata };
    const usage = await plugin.auth.usage(async () => standardAuth, { id: "bailian" });
    assert.equal(usage.plan, "按量付费");
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows.length, 1);
    assert.deepEqual(usage.windows[0], {
      name: "阿里云账户余额",
      aside: true,
      display: "可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）",
    });
    const bssCall = backend.requests.find((req) => req.path === "/bss/");
    assert.equal(bssCall.query.Action, "QueryAccountBalance");
    assert.equal(bssCall.query.AccessKeyId, TEST_AK_ID);
    assert.equal(typeof bssCall.query.Signature, "string");

    // Same login with a Coding Plan key shows both windows.
    const planAuth = {
      type: "api",
      key: TEST_PLAN_KEY,
      accountId: "acct-ak-plan",
      metadata: { ...signIn.metadata, apiKeyType: "coding_plan" },
    };
    const planUsage = await plugin.auth.usage(async () => planAuth, { id: "bailian" });
    assert.equal(planUsage.plan, "Coding Plan");
    assert.deepEqual(planUsage.windows.map((win) => win.name), ["Coding Plan 限额", "阿里云账户余额"]);
    assert.equal(planUsage.windows[1].display, "可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）");

    // Unauthorized AccessKey keeps the account usable and explains the required permission.
    backend.state.bssUnauthorized = true;
    const denied = await plugin.auth.usage(async () => standardAuth, { id: "bailian" });
    assert.equal(denied.signIn, "kept");
    assert.deepEqual(denied.windows, []);
    assert.match(denied.error, /阿里云 AccessKey 无效或签名校验失败/);
    assert.equal(denied.error.includes(TEST_AK_SECRET), false);
    backend.state.bssUnauthorized = false;

    // Bad key at login: method 1 also rejects through validation.
    const rejected = await plugin.auth.methods[1].authorize({
      apiKey: "sk-bad-key-000",
      accessKeyId: TEST_AK_ID,
      accessKeySecret: TEST_AK_SECRET,
    });
    assert.equal(rejected.type, "failed");

    // Missing AccessKey fields are rejected locally.
    assert.equal((await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY, accessKeyId: "" })).type, "failed");
  } finally {
    await backend.close();
  }
});
