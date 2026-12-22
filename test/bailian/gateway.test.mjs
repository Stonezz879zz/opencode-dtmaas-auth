import test from "node:test";
import assert from "node:assert/strict";

import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "../../src/vendors/bailian/gateway.mjs";
import { normalizeOptions } from "../../src/vendors/bailian/config.mjs";
import {
  API_BASE,
  CODING_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  dashScopeError,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  openAIError,
  sseResponse,
} from "./helpers.mjs";

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const call = { url: String(url), method: init.method || "GET", headers, body: init.body, signal: init.signal };
    calls.push(call);
    return handler(call, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("requestHeaders strips caller credentials/internal headers and injects the current key", () => {
  const request = new Request("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      "api-key": "stale-api-key",
      "proxy-authorization": "Basic abc",
      cookie: "sid=abc",
      origin: "https://evil.example",
      referer: "https://evil.example/",
      "x-magpie-account": "10001",
      "x-forwarded-for": "203.0.113.1",
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-dashscope-async": "enable",
    },
  });
  const headers = requestHeaders(request, TEST_KEY);
  assert.equal(headers.get("authorization"), `Bearer ${TEST_KEY}`);
  for (const name of [
    "x-api-key",
    "api-key",
    "proxy-authorization",
    "cookie",
    "origin",
    "referer",
    "x-magpie-account",
    "x-forwarded-for",
  ]) {
    assert.equal(headers.get(name), null, name);
  }
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("accept"), "text/event-stream");
  assert.equal(headers.get("x-dashscope-async"), "enable");
  assert.match(headers.get("user-agent"), /^magpie-bailian\//);

  const customUa = new Request("https://example.com", { headers: { "user-agent": "custom-agent/1.0" } });
  assert.equal(requestHeaders(customUa, TEST_KEY).get("user-agent"), "custom-agent/1.0");
});

test("stripModelPrefix only strips the bailian provider prefix", () => {
  assert.equal(stripModelPrefix("bailian/qwen3.7-plus"), "qwen3.7-plus");
  assert.equal(stripModelPrefix("  bailian/qwen-plus  "), "qwen-plus");
  assert.equal(stripModelPrefix("qwen-plus"), "qwen-plus");
  assert.equal(stripModelPrefix("other/qwen-plus"), "other/qwen-plus");
  assert.equal(stripModelPrefix("bailian/"), "bailian/");
  assert.equal(stripModelPrefix(undefined), undefined);
});

test("mapGatewayBody maps minimal fields while preserving Bailian/Qwen parameters", () => {
  const raw = {
    model: "bailian/qwen3.7-plus",
    messages: [
      { role: "developer", content: "be brief" },
      { role: "user", content: "ping" },
    ],
    max_completion_tokens: 512,
    stream: true,
    stream_options: { include_usage: true },
    enable_thinking: true,
    thinking_budget: 2048,
    tools: [{ type: "function", function: { name: "get_time", parameters: {} } }],
    response_format: { type: "json_object" },
  };
  const mapped = mapGatewayBody(JSON.stringify(raw));
  assert.equal(mapped.changed, true);
  const body = JSON.parse(mapped.body);
  assert.equal(body.model, "qwen3.7-plus");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.max_tokens, 512);
  assert.equal("max_completion_tokens" in body, false);
  assert.equal(body.enable_thinking, true);
  assert.equal(body.thinking_budget, 2048);
  assert.deepEqual(body.tools, raw.tools);
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.deepEqual(body.stream_options, { include_usage: true });

  assert.equal(
    JSON.parse(mapGatewayBody(JSON.stringify({ model: "qwen-plus", max_tokens: 20, max_completion_tokens: 99 })).body).max_tokens,
    20,
  );
  const unchanged = JSON.stringify({ model: "qwen-plus", messages: [{ role: "user", content: "hi" }] });
  assert.equal(mapGatewayBody(unchanged).changed, false);
  assert.equal(mapGatewayBody("not json").body, "not json");
  assert.equal(mapGatewayBody("[1,2]").body, "[1,2]");
  assert.equal(mapGatewayBody(undefined).body, undefined);
});

test("classifySignIn handles OpenAI-style and DashScope error envelopes", () => {
  assert.equal(classifySignIn(401, { error: { code: "invalid_api_key", message: "Incorrect API key provided." } }), "expired");
  assert.equal(classifySignIn(401, { error: { code: "InvalidApiKey", message: "Invalid API-key provided." } }), "expired");
  assert.equal(classifySignIn(401, { code: "InvalidApiKey", message: "Invalid API-key provided." }), "expired");
  assert.equal(
    classifySignIn(401, { error: { code: "invalid access token or token expired", message: "invalid access token" } }),
    "expired",
  );
  assert.equal(classifySignIn(401, { error: { code: "something", message: "Incorrect API key provided" } }), "expired");

  assert.equal(classifySignIn(403, { error: { code: "access_denied", message: "Access denied" } }), "kept");
  assert.equal(classifySignIn(403, { error: { code: "Model.AccessDenied", message: "not activated" } }), "kept");
  assert.equal(classifySignIn(403, { code: "AllocationQuota.FreeTierOnly", message: "free tier only" }), "kept");
  assert.equal(classifySignIn(402, { error: { code: "insufficient_quota", message: "no quota" } }), "kept");
  assert.equal(classifySignIn(429, { code: "Throttling.RateQuota", message: "Requests rate limit exceeded" }), "kept");
  assert.equal(classifySignIn(429, { error: { code: "insufficient_quota", message: "quota" } }), "kept");
  assert.equal(classifySignIn(400, { code: "Arrearage", message: "Access denied, please make sure your account is in good standing" }), "kept");

  assert.equal(classifySignIn(400, { error: { code: "InvalidParameter", message: "bad param" } }), "");
  assert.equal(classifySignIn(400, { code: "DataInspectionFailed", message: "content risk" }), "");
  assert.equal(classifySignIn(404, { error: { code: "ModelNotFound", message: "not found" } }), "");
  assert.equal(classifySignIn(500, { error: { code: "InternalError", message: "boom" } }), "");
  assert.equal(classifySignIn(503, { error: { type: "service_unavailable", message: "busy" } }), "");
});

test("handleResponse passes 2xx untouched and preserves non-2xx bodies while marking sign-in", async () => {
  const original = new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  assert.equal(await handleResponse(original), original);

  const unauthorized = dashScopeError(401, "InvalidApiKey", "Invalid API-key provided.");
  unauthorized.headers.set("content-encoding", "gzip");
  unauthorized.headers.set("content-length", "999");
  const handled = await handleResponse(unauthorized);
  assert.equal(handled.status, 401);
  assert.equal(handled.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(handled.headers.get("content-encoding"), null);
  assert.equal(handled.headers.get("content-length"), null);
  const parsed = await handled.json();
  assert.equal(parsed.code, "InvalidApiKey");

  for (const [response, expected] of [
    [openAIError(403, "access_denied", "denied"), "kept"],
    [openAIError(429, "insufficient_quota", "quota"), "kept"],
    [openAIError(400, "InvalidParameter", "bad"), null],
    [openAIError(404, "ModelNotFound", "missing"), null],
    [openAIError(500, "InternalError", "boom"), null],
  ]) {
    const out = await handleResponse(response);
    assert.equal(out.headers.get("x-magpie-sign-in"), expected);
  }
});

test("gatewayFetch pins URL, maps body, injects the key, strips caller headers and streams SSE untouched", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"，百炼"}}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const fetchImpl = recordingFetch(() => sseResponse(chunks));
  const { loader } = await makeLoader(fetchImpl, makeAuth());
  const response = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      cookie: "acw_tc=abc",
      "x-magpie-account": "10001",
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
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(await response.text(), chunks.join(""));

  const call = fetchImpl.calls[0];
  assert.equal(call.url, `${API_BASE}/chat/completions?trace=local`);
  assert.equal(call.method, "POST");
  assert.equal(call.headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(call.headers.get("x-api-key"), null);
  assert.equal(call.headers.get("cookie"), null);
  assert.equal(call.headers.get("x-magpie-account"), null);
  assert.equal(call.headers.get("accept"), "text/event-stream");
  const forwarded = JSON.parse(call.body);
  assert.equal(forwarded.model, "qwen3.7-plus");
  assert.equal(forwarded.messages[0].role, "system");
  assert.equal(forwarded.max_tokens, 32);
  assert.equal("max_completion_tokens" in forwarded, false);
  assert.equal(forwarded.enable_thinking, true);
  assert.equal(forwarded.stream, true);
});

test("gatewayFetch switches to the Coding Plan base/key and follows account switches", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ id: "chatcmpl-1", choices: [] }));
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));

  await loader.fetch("https://evil.example/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "qwen-plus" }),
  });
  assert.equal(fetchImpl.calls[0].url, `${API_BASE}/chat/completions`);
  assert.equal(fetchImpl.calls[0].headers.get("authorization"), `Bearer ${TEST_KEY}`);

  setAuth(makeAuth({ key: TEST_PLAN_KEY, accountId: "bailian-other" }));
  await loader.fetch("https://evil.example/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "qwen3.7-plus" }),
  });
  assert.equal(fetchImpl.calls[1].url, `${CODING_BASE}/chat/completions`);
  assert.equal(fetchImpl.calls[1].headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);
});

test("gatewayFetch preserves non-2xx Bailian errors and adds X-Magpie-Sign-In", async () => {
  const fetchImpl = recordingFetch((call) => {
    if (call.body.includes('"bad-key"')) return openAIError(401, "invalid_api_key", "Incorrect API key provided.");
    if (call.body.includes('"dash-bad-key"')) return dashScopeError(401, "InvalidApiKey", "Invalid API-key provided.");
    if (call.body.includes('"denied"')) return openAIError(403, "access_denied", "Access denied");
    if (call.body.includes('"free-only"')) return dashScopeError(403, "AllocationQuota.FreeTierOnly", "Free tier only");
    if (call.body.includes('"rate"')) return dashScopeError(429, "Throttling.RateQuota", "Requests rate limit exceeded");
    if (call.body.includes('"arrearage"')) return dashScopeError(400, "Arrearage", "Access denied, please make sure your account is in good standing");
    if (call.body.includes('"bad-param"')) return openAIError(400, "InvalidParameter", "bad param");
    return jsonResponse({ ok: true });
  });
  const { loader } = await makeLoader(fetchImpl, makeAuth());
  const request = (content) =>
    loader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen-plus", messages: [{ role: "user", content }] }),
    });

  const unauthorized = await request("bad-key");
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("x-magpie-sign-in"), "expired");
  assert.equal((await unauthorized.json()).error.code, "invalid_api_key");

  const dash = await request("dash-bad-key");
  assert.equal(dash.status, 401);
  assert.equal(dash.headers.get("x-magpie-sign-in"), "expired");
  assert.equal((await dash.json()).code, "InvalidApiKey");

  const denied = await request("denied");
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("x-magpie-sign-in"), "kept");

  const freeOnly = await request("free-only");
  assert.equal(freeOnly.status, 403);
  assert.equal(freeOnly.headers.get("x-magpie-sign-in"), "kept");

  const rate = await request("rate");
  assert.equal(rate.status, 429);
  assert.equal(rate.headers.get("x-magpie-sign-in"), "kept");

  const arrearage = await request("arrearage");
  assert.equal(arrearage.status, 400);
  assert.equal(arrearage.headers.get("x-magpie-sign-in"), "kept");

  const badParam = await request("bad-param");
  assert.equal(badParam.status, 400);
  assert.equal(badParam.headers.get("x-magpie-sign-in"), null);
});

test("gatewayFetch reports auth, config, network and cancellation failures without leaking keys", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ ok: true }));
  const plugin = await makePlugin(fetchImpl);
  const noKey = await gatewayFetch(
    `${API_BASE}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    { getAuth: async () => ({ type: "api", key: "" }), readOptions: () => normalizeOptions({}), fetchImpl },
  );
  assert.equal(noKey.status, 401);
  assert.equal(noKey.headers.get("x-magpie-sign-in"), "expired");
  assert.equal((await noKey.json()).error.code, "invalid_api_key");
  assert.equal(fetchImpl.calls.length, 0);

  const readFails = await gatewayFetch(
    `${API_BASE}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    {
      getAuth: async () => {
        throw new Error("auth file unreadable");
      },
      readOptions: () => normalizeOptions({}),
      fetchImpl,
    },
  );
  assert.equal(readFails.status, 500);
  assert.equal((await readFails.json()).error.code, "auth_unavailable");

  const badBase = await gatewayFetch(
    `${API_BASE}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    {
      getAuth: async () => makeAuth({ metadata: { baseURL: "http://evil.example/v1" } }),
      readOptions: () => normalizeOptions({}),
      fetchImpl,
    },
  );
  assert.equal(badBase.status, 500);
  assert.equal((await badBase.json()).error.code, "invalid_base_url");

  const loader = await plugin.auth.loader(async () => makeAuth());
  const badInput = await loader.fetch("http://[invalid", { method: "POST", body: "{}" });
  assert.equal(badInput.status, 400);
  assert.equal((await badInput.json()).error.code, "invalid_request");

  const network = await gatewayFetch(
    `${API_BASE}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    {
      getAuth: async () => makeAuth(),
      readOptions: () => normalizeOptions({}),
      fetchImpl: async () => {
        throw new TypeError(`connect ECONNREFUSED ${TEST_KEY}`);
      },
    },
  );
  assert.equal(network.status, 502);
  const networkBody = await network.json();
  assert.equal(networkBody.error.code, "upstream_unreachable");
  assert.equal(networkBody.error.message.includes(TEST_KEY), false);

  const controller = new AbortController();
  const pending = gatewayFetch(
    `${API_BASE}/chat/completions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: controller.signal,
    },
    {
      getAuth: async () => makeAuth(),
      readOptions: () => normalizeOptions({}),
      fetchImpl: async (url, init) =>
        new Promise((resolve, reject) => {
          const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (init.signal?.aborted) return fail();
          init.signal?.addEventListener("abort", fail, { once: true });
        }),
    },
  );
  controller.abort();
  await assert.rejects(() => pending, (error) => error.name === "AbortError");
});
