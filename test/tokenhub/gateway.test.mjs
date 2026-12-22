import test from "node:test";
import assert from "node:assert/strict";

import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "../../src/vendors/tokenhub/gateway.mjs";
import { normalizeOptions } from "../../src/vendors/tokenhub/config.mjs";
import {
  API_BASE,
  PLAN_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  sseResponse,
  tokenhubError,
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
  const request = new Request("https://tokenhub.tencentmaas.com/v1/chat/completions", {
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
      "x-forwarded-for": "1.2.3.4",
      "content-type": "application/json",
      accept: "text/event-stream",
    },
  });
  const headers = requestHeaders(request, "sk-test-key-123");
  assert.equal(headers.get("authorization"), "Bearer sk-test-key-123");
  assert.equal(headers.get("x-api-key"), null);
  assert.equal(headers.get("api-key"), null);
  assert.equal(headers.get("proxy-authorization"), null);
  assert.equal(headers.get("cookie"), null);
  assert.equal(headers.get("origin"), null);
  assert.equal(headers.get("referer"), null);
  assert.equal(headers.get("x-magpie-account"), null);
  assert.equal(headers.get("x-forwarded-for"), null);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("accept"), "text/event-stream");
  assert.match(headers.get("user-agent"), /^magpie-tokenhub\//);

  const customUa = new Request("https://example.com", { headers: { "user-agent": "custom-agent/1.0" } });
  assert.equal(requestHeaders(customUa, "sk-test-key-123").get("user-agent"), "custom-agent/1.0");
});

test("stripModelPrefix only strips the tokenhub provider prefix", () => {
  assert.equal(stripModelPrefix("tokenhub/hy4-flash"), "hy4-flash");
  assert.equal(stripModelPrefix("  tokenhub/glm-5.3  "), "glm-5.3");
  assert.equal(stripModelPrefix("hy4-flash"), "hy4-flash");
  assert.equal(stripModelPrefix("other/hy4-flash"), "other/hy4-flash");
  assert.equal(stripModelPrefix("tokenhub/"), "tokenhub/");
  assert.equal(stripModelPrefix(undefined), undefined);
});

test("mapGatewayBody maps model prefix, developer role and token field while preserving TokenHub parameters", () => {
  const raw = {
    model: "tokenhub/hy4-flash",
    messages: [
      { role: "developer", content: "be brief" },
      { role: "user", content: "ping" },
      { role: "assistant", content: "pong" },
    ],
    max_completion_tokens: 64,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: "high",
    thinking: { type: "enabled" },
    temperature: 0.2,
    tools: [{ type: "function", function: { name: "get_time", parameters: {} } }],
  };
  const mapped = mapGatewayBody(JSON.stringify(raw));
  assert.equal(mapped.changed, true);
  const body = JSON.parse(mapped.body);
  assert.equal(body.model, "hy4-flash");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
  assert.equal(body.messages[2].role, "assistant");
  assert.equal(body.max_tokens, 64);
  assert.equal("max_completion_tokens" in body, false);
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.reasoning_effort, "high");
  assert.deepEqual(body.thinking, { type: "enabled" });
  assert.equal(body.temperature, 0.2);
  assert.deepEqual(body.tools, raw.tools);

  assert.equal(
    JSON.parse(mapGatewayBody(JSON.stringify({ model: "hy4", max_tokens: 20, max_completion_tokens: 99 })).body).max_tokens,
    20,
  );
  const unchanged = JSON.stringify({ model: "hy4", messages: [{ role: "user", content: "hi" }] });
  assert.equal(mapGatewayBody(unchanged).changed, false);
  assert.equal(mapGatewayBody(unchanged).body, unchanged);
  assert.equal(mapGatewayBody("not json").body, "not json");
  assert.equal(mapGatewayBody("").body, "");
  assert.equal(mapGatewayBody("[1,2]").body, "[1,2]");
  assert.equal(mapGatewayBody(undefined).body, undefined);
});

test("classifySignIn follows TokenHub 6-digit business codes and protocol error shapes", () => {
  const error = (code, message = "x") => ({ error: { code, message } });
  assert.equal(classifySignIn(401, error("401001")), "expired");
  assert.equal(classifySignIn(401, error("401002")), "expired");
  assert.equal(classifySignIn(401, error("401003")), "expired");
  assert.equal(classifySignIn(401, error("401004")), "expired");
  assert.equal(classifySignIn(401, error("401005")), "expired");
  assert.equal(classifySignIn(403, error("403003", "account disabled")), "expired");
  assert.equal(classifySignIn(403, error("403002", "model access denied")), "kept");
  assert.equal(classifySignIn(403, error("403005", "source IP not allowed")), "kept");
  assert.equal(classifySignIn(403, error("403006", "tool unavailable")), "kept");
  assert.equal(classifySignIn(402, error("401007", "no free package")), "kept");
  assert.equal(classifySignIn(402, error("401008", "free quota exhausted")), "kept");
  assert.equal(classifySignIn(402, error("403004", "account in arrears")), "kept");
  assert.equal(classifySignIn(429, error("429003", "TPM exceeded")), "kept");
  assert.equal(classifySignIn(429, { error: { code: 429001, message: "rate limited" } }), "kept");
  assert.equal(classifySignIn(400, error("400004", "model not found")), "");
  assert.equal(classifySignIn(400, error("400003", "input too long")), "");
  assert.equal(classifySignIn(400, error("401006", "invalid endpoint")), "");
  assert.equal(classifySignIn(451, error("451001", "content filtered")), "");
  assert.equal(classifySignIn(500, error("500001", "internal error")), "");
  assert.equal(classifySignIn(502, error("502001", "upstream error")), "");
  // Anthropic-style errors carry no business code.
  assert.equal(classifySignIn(401, { type: "error", error: { type: "authentication_error", message: "invalid" } }), "expired");
  assert.equal(classifySignIn(403, { type: "error", error: { type: "permission_error", message: "denied" } }), "kept");
  assert.equal(classifySignIn(429, { type: "error", error: { type: "rate_limit_error", message: "slow" } }), "kept");
});

test("handleResponse passes 2xx untouched and preserves non-2xx bodies while marking sign-in", async () => {
  const original = new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  assert.equal(await handleResponse(original), original);

  const unauthorized = tokenhubError(401, "401002", "The API Key does not exist", { message_zh: "API Key 不存在" });
  unauthorized.headers.set("content-encoding", "gzip");
  unauthorized.headers.set("content-length", "999");
  const handled = await handleResponse(unauthorized);
  assert.equal(handled.status, 401);
  assert.equal(handled.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(handled.headers.get("content-encoding"), null);
  assert.equal(handled.headers.get("content-length"), null);
  const parsed = await handled.json();
  assert.equal(parsed.error.code, "401002");
  assert.equal(parsed.error.message_zh, "API Key 不存在");

  for (const [status, code, expected] of [
    [402, "401008", "kept"],
    [403, "403002", "kept"],
    [429, "429001", "kept"],
    [400, "400004", null],
    [500, "500001", null],
  ]) {
    const response = await handleResponse(tokenhubError(status, code, "message"));
    assert.equal(response.headers.get("x-magpie-sign-in"), expected, `${status} ${code}`);
  }
});

test("gatewayFetch pins URL, maps body, injects key, strips caller headers and streams SSE untouched", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"，TokenHub"}}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const fetchImpl = recordingFetch(() => sseResponse(chunks));
  const { loader } = await makeLoader(fetchImpl, makeAuth());
  const response = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      cookie: "sid=abc",
      "x-magpie-account": "10001",
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({
      model: "tokenhub/hy4-flash",
      messages: [
        { role: "developer", content: "be brief" },
        { role: "user", content: "ping" },
      ],
      max_completion_tokens: 32,
      stream: true,
      reasoning_effort: "max",
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(await response.text(), chunks.join(""));

  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, `${API_BASE}/chat/completions?trace=local`);
  assert.equal(call.method, "POST");
  assert.equal(call.headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(call.headers.get("x-api-key"), null);
  assert.equal(call.headers.get("cookie"), null);
  assert.equal(call.headers.get("x-magpie-account"), null);
  assert.equal(call.headers.get("accept"), "text/event-stream");
  assert.equal(call.headers.get("content-type"), "application/json");
  const forwarded = JSON.parse(call.body);
  assert.equal(forwarded.model, "hy4-flash");
  assert.equal(forwarded.messages[0].role, "system");
  assert.equal(forwarded.max_tokens, 32);
  assert.equal("max_completion_tokens" in forwarded, false);
  assert.equal(forwarded.reasoning_effort, "max");
  assert.equal(forwarded.stream, true);
});

test("gatewayFetch switches to the Token Plan base and key, and follows account switches", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ id: "chatcmpl-1", choices: [] }));
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));

  await loader.fetch("https://evil.example/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "hy4" }),
  });
  assert.equal(fetchImpl.calls[0].url, `${API_BASE}/chat/completions`);
  assert.equal(fetchImpl.calls[0].headers.get("authorization"), `Bearer ${TEST_KEY}`);

  setAuth(makeAuth({ key: TEST_PLAN_KEY, accountId: "100099999999" }));
  await loader.fetch("https://evil.example/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "hy4" }),
  });
  assert.equal(fetchImpl.calls[1].url, `${PLAN_BASE}/chat/completions`);
  assert.equal(fetchImpl.calls[1].headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);
});

test("gatewayFetch preserves non-2xx TokenHub errors and adds X-Magpie-Sign-In", async () => {
  const fetchImpl = recordingFetch((call) => {
    if (call.body.includes('"bad-key"')) {
      return tokenhubError(401, "401002", "The API Key does not exist", { message_zh: "API Key 不存在" });
    }
    if (call.body.includes('"no-free"')) return tokenhubError(402, "401007", "No free trial quota");
    if (call.body.includes('"rate"')) return tokenhubError(429, "429003", "TPM limit exceeded");
    if (call.body.includes('"no-model"')) return tokenhubError(403, "403002", "Not authorized for model");
    if (call.body.includes('"bad-model"')) return tokenhubError(400, "400004", "The model does not exist");
    return jsonResponse({ ok: true });
  });
  const { loader } = await makeLoader(fetchImpl, makeAuth());

  const request = (content) =>
    loader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "hy4", messages: [{ role: "user", content }] }),
    });

  const unauthorized = await request("bad-key");
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("x-magpie-sign-in"), "expired");
  const body = await unauthorized.json();
  assert.equal(body.error.code, "401002");

  const quota = await request("no-free");
  assert.equal(quota.status, 402);
  assert.equal(quota.headers.get("x-magpie-sign-in"), "kept");

  const rate = await request("rate");
  assert.equal(rate.status, 429);
  assert.equal(rate.headers.get("x-magpie-sign-in"), "kept");

  const permission = await request("no-model");
  assert.equal(permission.status, 403);
  assert.equal(permission.headers.get("x-magpie-sign-in"), "kept");

  const invalid = await request("bad-model");
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("x-magpie-sign-in"), null);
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

  const invalidRequest = await plugin.auth.loader(async () => makeAuth());
  const badInput = await invalidRequest.fetch("http://[invalid", { method: "POST", body: "{}" });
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
  const aborting = async (url, init) =>
    new Promise((resolve, reject) => {
      const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (init.signal?.aborted) return fail();
      init.signal?.addEventListener("abort", fail, { once: true });
    });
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
      fetchImpl: aborting,
    },
  );
  controller.abort();
  await assert.rejects(() => pending, (error) => error.name === "AbortError");
});
