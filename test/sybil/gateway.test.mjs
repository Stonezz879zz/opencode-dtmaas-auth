import test from "node:test";
import assert from "node:assert/strict";

import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "../../src/vendors/sybil/gateway.mjs";
import { normalizeOptions } from "../../src/vendors/sybil/config.mjs";
import { _sybil } from "../../src/vendors/sybil/index.mjs";
import {
  API_BASE,
  TEST_KEY,
  TEST_KEY_2,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  openRouterError,
  sseResponse,
} from "./helpers.mjs";

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const call = {
      url: String(url),
      method: init.method || "GET",
      headers,
      body: init.body,
      signal: init.signal,
    };
    calls.push(call);
    return handler(call, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("requestHeaders strips caller credentials/internal headers and injects the current key", () => {
  const request = new Request("https://api.hub.sybil.com/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      "api-key": "stale-api-key",
      "proxy-authorization": "Basic abc",
      cookie: "sybil_session=leak",
      origin: "https://evil.example",
      referer: "https://evil.example/",
      "x-magpie-account": "10001",
      "x-forwarded-for": "203.0.113.1",
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-custom-trace": "keep-me",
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
  assert.equal(headers.get("x-custom-trace"), "keep-me");
  assert.match(headers.get("user-agent"), /^magpie-sybil\//);

  const customUa = new Request("https://api.hub.sybil.com/v1/chat/completions", {
    headers: { "user-agent": "custom-agent/1.0" },
  });
  assert.equal(requestHeaders(customUa, TEST_KEY).get("user-agent"), "custom-agent/1.0");
});

test("stripModelPrefix only strips the sybil provider prefix", () => {
  assert.equal(stripModelPrefix("sybil/zai-org/GLM-5.3-Flash"), "zai-org/GLM-5.3-Flash");
  assert.equal(stripModelPrefix("  sybil/Qwen/Qwen3-8B  "), "Qwen/Qwen3-8B");
  assert.equal(stripModelPrefix("zai-org/GLM-5.3-Flash"), "zai-org/GLM-5.3-Flash");
  assert.equal(stripModelPrefix("megaseek/sybil/model"), "megaseek/sybil/model");
  assert.equal(stripModelPrefix("sybil/"), "sybil/");
  assert.equal(stripModelPrefix(""), "");
  assert.equal(stripModelPrefix(undefined), undefined);
});

test("mapGatewayBody strips the provider prefix and maps developer/max_completion_tokens", () => {
  const mapped = mapGatewayBody(
    JSON.stringify({
      model: "sybil/zai-org/GLM-5.3-Flash",
      messages: [
        { role: "developer", content: "be brief" },
        { role: "user", content: "hi" },
      ],
      max_completion_tokens: 128,
      stream: true,
      temperature: 0.2,
    }),
  );
  assert.equal(mapped.changed, true);
  const body = JSON.parse(mapped.body);
  assert.equal(body.model, "zai-org/GLM-5.3-Flash");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
  assert.equal(body.max_tokens, 128);
  assert.equal("max_completion_tokens" in body, false);
  assert.equal(body.stream, true);
  assert.equal(body.temperature, 0.2);

  const untouched = mapGatewayBody(JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [] }));
  assert.equal(untouched.changed, false);
  assert.equal(mapGatewayBody("not json").changed, false);
});

test("classifySignIn maps Sybil/OpenRouter error reasons to expired / kept / none", () => {
  const error = (status, reason, errorType, message) => ({
    error: { code: status, message, metadata: { error_type: errorType, reason } },
  });
  assert.equal(classifySignIn(401, error(401, "invalid_api_key", "authentication", "bad key")), "expired");
  assert.equal(classifySignIn(401, null, "unauthorized"), "expired");
  assert.equal(classifySignIn(403, error(403, "billing_hold", "payment_required", "billing hold")), "kept");
  assert.equal(classifySignIn(402, error(402, "insufficient_balance", "payment_required", "no credits")), "kept");
  assert.equal(classifySignIn(402, error(402, "allowance_exhausted", "payment_required", "used up")), "kept");
  assert.equal(classifySignIn(429, error(429, "plan_weekly_limit", "rate_limit_exceeded", "weekly")), "kept");
  assert.equal(classifySignIn(429, error(429, "free_tier_rate_limit", "rate_limit_exceeded", "rpm")), "kept");
  assert.equal(classifySignIn(400, error(400, "invalid_request", "invalid_request", "bad param")), "");
  assert.equal(classifySignIn(404, error(404, "not_found", "not_found", "no model")), "");
  assert.equal(classifySignIn(413, error(413, "payload_too_large", "invalid_request", "too big")), "");
  assert.equal(classifySignIn(502, error(502, "provider_unavailable", "provider_unavailable", "down")), "");
  assert.equal(classifySignIn(503, error(503, "provider_overloaded", "provider_overloaded", "busy")), "");
  assert.equal(classifySignIn(200, null, ""), "");
});

test("handleResponse passes 2xx through untouched and preserves error bodies with sign-in marking", async () => {
  const stream = sseResponse(['data: {"id":"1"}\n\n', "data: [DONE]\n\n"]);
  assert.equal(await handleResponse(stream), stream);

  const upstream = new Response(
    JSON.stringify({ error: { code: 429, message: "weekly limit", metadata: { reason: "plan_weekly_limit" } } }),
    {
      status: 429,
      statusText: "Too Many Requests",
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": "999",
        "transfer-encoding": "chunked",
        "retry-after": "120",
        "x-request-id": "req-1",
      },
    },
  );
  const mapped = await handleResponse(upstream);
  assert.equal(mapped.status, 429);
  assert.equal(mapped.statusText, "Too Many Requests");
  assert.equal(mapped.headers.get("x-magpie-sign-in"), "kept");
  assert.equal(mapped.headers.get("retry-after"), "120");
  assert.equal(mapped.headers.get("x-request-id"), "req-1");
  assert.equal(mapped.headers.get("content-encoding"), null);
  assert.equal(mapped.headers.get("content-length"), null);
  assert.equal(mapped.headers.get("transfer-encoding"), null);
  assert.match(await mapped.text(), /weekly limit/);

  const plain = await handleResponse(new Response("upstream exploded", { status: 500 }));
  assert.equal(plain.status, 500);
  assert.equal(plain.headers.get("x-magpie-sign-in"), null);
  assert.equal(await plain.text(), "upstream exploded");
});

test("gatewayFetch pins the URL, injects auth and maps the request body", async () => {
  const fetchImpl = recordingFetch(() =>
    jsonResponse({
      id: "chatcmpl-1",
      object: "chat.completion",
      model: "zai-org/GLM-5.3-Flash",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    }),
  );
  const { loader } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));
  const response = await loader.fetch("https://evil.example/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "leak=1" },
    body: JSON.stringify({
      model: "sybil/zai-org/GLM-5.3-Flash",
      messages: [{ role: "developer", content: "be brief" }, { role: "user", content: "hi" }],
      max_completion_tokens: 16,
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, `${API_BASE}/chat/completions`);
  assert.equal(call.headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(call.headers.get("cookie"), null);
  const body = JSON.parse(call.body);
  assert.equal(body.model, "zai-org/GLM-5.3-Flash");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.max_tokens, 16);
});

test("gatewayFetch streams SSE responses through untouched", async () => {
  const chunks = [
    'data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":"来自 Sybil"}}]}\n\n',
    'data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":8,"completion_tokens":4,"total_tokens":12}}\n\n',
    "data: [DONE]\n\n",
  ];
  const fetchImpl = recordingFetch(() => sseResponse(chunks));
  const { loader } = await makeLoader(fetchImpl);
  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "hi" }], stream: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const text = await response.text();
  assert.equal(text, chunks.join(""));
});

test("gatewayFetch marks upstream auth/quota errors and handles missing keys or network failures", async () => {
  const authFetch = recordingFetch(() =>
    openRouterError(
      401,
      "invalid_api_key",
      "Provide a valid Sybil API key or sign in to Hub.",
      "authentication",
      401,
    ),
  );
  const { loader } = await makeLoader(authFetch, makeAuth({ key: TEST_KEY }));
  const unauthorized = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("x-magpie-sign-in"), "expired");
  assert.match(await unauthorized.text(), /invalid_api_key/);

  const quotaFetch = recordingFetch(() =>
    openRouterError(402, "insufficient_balance", "Add credits or subscribe.", "payment_required", 402),
  );
  const quotaLoader = (await makeLoader(quotaFetch, makeAuth({ key: TEST_KEY_2 }))).loader;
  const paymentRequired = await quotaLoader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [] }),
  });
  assert.equal(paymentRequired.status, 402);
  assert.equal(paymentRequired.headers.get("x-magpie-sign-in"), "kept");
  assert.match(await paymentRequired.text(), /insufficient_balance/);

  let called = 0;
  const missing = await gatewayFetch(
    new Request(`${API_BASE}/chat/completions`, { method: "POST", body: "{}" }),
    {},
    {
      getAuth: async () => ({ type: "api", key: "" }),
      readOptions: () => normalizeOptions({}),
      fetchImpl: async () => {
        called++;
        return jsonResponse({});
      },
    },
  );
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(called, 0);

  const { loader: networkLoader } = await makeLoader(async () => {
    throw new Error("connect ECONNREFUSED");
  });
  const unreachable = await networkLoader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [] }),
  });
  assert.equal(unreachable.status, 502);
  const payload = await unreachable.json();
  assert.equal(payload.error.code, "upstream_unreachable");
  assert.equal(JSON.stringify(payload).includes(TEST_KEY), false);

  const authPlugin = await makePlugin(async () => jsonResponse({}));
  let authReads = 0;
  const authErrorLoader = await authPlugin.auth.loader(async () => {
    authReads++;
    if (authReads === 1) return makeAuth();
    throw new Error("auth store unreadable");
  });
  const failed = await authErrorLoader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [] }),
  });
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).error.code, "auth_unavailable");

  const { loader: badBaseLoader } = await makeLoader(
    async () => jsonResponse({}),
    makeAuth({ metadata: { baseURL: "not a url" } }),
  );
  const badBase = await badBaseLoader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [] }),
  });
  assert.equal(badBase.status, 500);
  assert.equal((await badBase.json()).error.code, "invalid_base_url");
});

test("gatewayFetch honours metadata.baseURL overrides for a switched account", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ ok: true }));
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));
  setAuth(makeAuth({ key: TEST_KEY_2, metadata: { baseURL: "http://127.0.0.1:9/v1" } }));
  const response = await loader.fetch("https://api.hub.sybil.com/v1/models");
  assert.equal(response.status, 200);
  assert.equal(fetchImpl.calls[0].url, "http://127.0.0.1:9/v1/models");
  assert.equal(fetchImpl.calls[0].headers.get("authorization"), `Bearer ${TEST_KEY_2}`);

  assert.equal(
    _sybil.resolveTargetURL("https://other.example/v1/models", API_BASE),
    `${API_BASE}/models`,
  );
  const plugin = await makePlugin(fetchImpl);
  assert.equal(plugin.provider.id, "sybil");
});
