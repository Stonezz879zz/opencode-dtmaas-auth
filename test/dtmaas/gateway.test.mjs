import test from "node:test";
import assert from "node:assert/strict";
import { resolveTargetURL } from "../../src/vendors/dtmaas/config.mjs";
import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "../../src/vendors/dtmaas/gateway.mjs";
import {
  API_BASE,
  TEST_KEY,
  jsonResponse,
  makeLoader,
  sseResponse,
  textResponse,
} from "./helpers.mjs";

test("resolveTargetURL pins requests to the configured DTMaaS base and preserves endpoints/query", () => {
  assert.equal(resolveTargetURL(`${API_BASE}/chat/completions`, API_BASE), `${API_BASE}/chat/completions`);
  assert.equal(
    resolveTargetURL(`${API_BASE}/chat/completions?trace=1`, API_BASE),
    `${API_BASE}/chat/completions?trace=1`,
  );
  assert.equal(resolveTargetURL(`${API_BASE}/models?limit=100`, API_BASE), `${API_BASE}/models?limit=100`);
  assert.equal(
    resolveTargetURL("https://proxy.example/v1/chat/completions?trace=1", API_BASE),
    `${API_BASE}/chat/completions?trace=1`,
  );
  assert.equal(
    resolveTargetURL("https://open.bigmodel.cn/api/paas/v4/models", API_BASE),
    `${API_BASE}/models`,
  );
  assert.equal(resolveTargetURL("/chat/completions", API_BASE), `${API_BASE}/chat/completions`);
  assert.equal(resolveTargetURL("chat/completions", API_BASE), `${API_BASE}/chat/completions`);

  const compatible = "https://maas-api.antdigital.com/compatible-mode/v1";
  assert.equal(
    resolveTargetURL(`${compatible}/chat/completions`, compatible),
    `${compatible}/chat/completions`,
  );
  assert.equal(
    resolveTargetURL(`${API_BASE}/chat/completions`, compatible),
    `${compatible}/chat/completions`,
  );

  const custom = "https://proxy.example.com/gateway/v1";
  assert.equal(resolveTargetURL(`${API_BASE}/chat/completions`, custom), `${custom}/chat/completions`);
  assert.equal(resolveTargetURL(`${custom}/models`, custom), `${custom}/models`);
  assert.equal(
    resolveTargetURL("https://evil.example/steal?x=1", custom),
    "https://proxy.example.com/gateway/v1/steal?x=1",
  );
  assert.equal(resolveTargetURL("http://[invalid", API_BASE), null);
});

test("requestHeaders replaces credentials, strips caller secrets/hop headers and keeps content headers", () => {
  const request = {
    headers: new Headers({
      authorization: "Bearer stale-key",
      "x-api-key": "stale-key",
      "api-key": "stale-key",
      "x-goog-api-key": "stale-key",
      "proxy-authorization": "Basic abc",
      host: "localhost",
      "content-length": "123",
      "content-encoding": "gzip",
      "transfer-encoding": "chunked",
      connection: "keep-alive",
      cookie: "session=caller",
      origin: "http://localhost",
      referer: "http://localhost/",
      "x-forwarded-for": "127.0.0.1",
      "x-magpie-account": "dtmaas/abc",
      "x-magpie-caller-agent": "claude",
      "x-custom": "keep-me",
      "content-type": "application/json",
      accept: "text/event-stream",
      "user-agent": "agent/1.0",
    }),
  };
  const headers = requestHeaders(request, "sk-new-key");
  assert.equal(headers.get("authorization"), "Bearer sk-new-key");
  for (const removed of [
    "x-api-key",
    "api-key",
    "x-goog-api-key",
    "proxy-authorization",
    "host",
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "connection",
    "cookie",
    "origin",
    "referer",
    "x-forwarded-for",
    "x-magpie-account",
    "x-magpie-caller-agent",
  ]) {
    assert.equal(headers.has(removed), false, `${removed} must be stripped`);
  }
  assert.equal(headers.get("x-custom"), "keep-me");
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("accept"), "text/event-stream");
  assert.equal(headers.get("user-agent"), "agent/1.0");

  const minimal = requestHeaders({ headers: new Headers() }, "sk-new-key");
  assert.equal(minimal.get("user-agent"), "magpie-dtmaas/0.1.0");
});

test("stripModelPrefix only strips the dtmaas provider prefix", () => {
  assert.equal(stripModelPrefix("dtmaas/qwen4-max"), "qwen4-max");
  assert.equal(stripModelPrefix("  dtmaas/deepseek-v4.1-flash-1017  "), "deepseek-v4.1-flash-1017");
  assert.equal(stripModelPrefix("qwen4-max"), "qwen4-max");
  assert.equal(stripModelPrefix("other/qwen4-max"), "other/qwen4-max");
  assert.equal(stripModelPrefix("dtmaas/"), "dtmaas/");
  assert.equal(stripModelPrefix(undefined), undefined);
});

test("mapGatewayBody maps model prefix, developer role and token field while preserving DTMaaS parameters", () => {
  const tools = [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }];
  const raw = {
    model: "dtmaas/qwen4-max",
    messages: [
      { role: "developer", content: "be precise" },
      { role: "user", content: "hi" },
    ],
    max_completion_tokens: 128,
    temperature: 0.2,
    top_p: 0.9,
    stream: true,
    models: ["backup-model-1", "backup-model-2"],
    stream_options: { include_usage: true },
    tools,
    tool_choice: "auto",
    response_format: { type: "json_object" },
  };
  const mapped = mapGatewayBody(JSON.stringify(raw));
  assert.equal(mapped.changed, true);
  const parsed = JSON.parse(mapped.body);
  assert.equal(parsed.model, "qwen4-max");
  assert.deepEqual(parsed.messages, [
    { role: "system", content: "be precise" },
    { role: "user", content: "hi" },
  ]);
  assert.equal(parsed.max_tokens, 128);
  assert.equal("max_completion_tokens" in parsed, false);
  assert.equal(parsed.temperature, 0.2);
  assert.equal(parsed.top_p, 0.9);
  assert.equal(parsed.stream, true);
  assert.deepEqual(parsed.models, ["backup-model-1", "backup-model-2"]);
  assert.deepEqual(parsed.stream_options, { include_usage: true });
  assert.deepEqual(parsed.tools, tools);
  assert.equal(parsed.tool_choice, "auto");
  assert.deepEqual(parsed.response_format, { type: "json_object" });

  const existingMax = JSON.parse(
    mapGatewayBody(JSON.stringify({ model: "x", max_tokens: 20, max_completion_tokens: 99 })).body,
  );
  assert.equal(existingMax.max_tokens, 20);
  assert.equal("max_completion_tokens" in existingMax, false);

  const unchanged = '{ "model": "qwen4-max",  "messages": [] }';
  const same = mapGatewayBody(unchanged);
  assert.equal(same.changed, false);
  assert.equal(same.body, unchanged, "unchanged bodies must not be reserialized");

  for (const rawBody of ["", "not json", "[1,2,3]", '"text"', "null"]) {
    const result = mapGatewayBody(rawBody);
    assert.equal(result.body, rawBody);
    assert.equal(result.changed, false);
  }
});

test("classifySignIn marks only invalid/disabled keys as expired and keeps quota/rate/model errors", () => {
  assert.equal(classifySignIn(401, { error: { message: "Invalid API key", code: "invalid_api_key" } }), "expired");
  assert.equal(classifySignIn(401, {}, ""), "expired");
  assert.equal(
    classifySignIn(401, { type: "error", error: { type: "authentication_error", message: "Invalid API key" } }),
    "expired",
  );
  assert.equal(classifySignIn(403, { error: { message: "The API Key is disabled", code: "api_key_not_available" } }), "expired");
  assert.equal(classifySignIn(400, { error: { code: "invalid_api_key", message: "Invalid API key" } }), "expired");

  assert.equal(classifySignIn(403, { error: { message: "model not allowed for this key", code: "model_not_allowed" } }), "kept");
  assert.equal(classifySignIn(403, { error: { message: "Forbidden", code: "forbidden" } }), "kept");
  assert.equal(classifySignIn(403, {}, "Forbidden"), "kept");
  assert.equal(classifySignIn(429, { error: { message: "Allocated Quota Exceeded", code: "quota_exceeded" } }), "kept");
  assert.equal(classifySignIn(429, {}, "rate limited"), "kept");
  assert.equal(classifySignIn(402, { error: { message: "Insufficient Credits" } }), "kept");

  assert.equal(classifySignIn(400, { error: { message: "sensitive content", code: "content_safety" } }), "");
  assert.equal(classifySignIn(404, { error: { message: "model not found", code: "model_not_found" } }), "");
  assert.equal(classifySignIn(500, { error: { message: "internal error" } }), "");
  assert.equal(classifySignIn(200, {}), "");
});

test("handleResponse passes 2xx through untouched and annotates buffered error responses", async () => {
  const ok = jsonResponse({ ok: true });
  assert.equal(await handleResponse(ok), ok);

  const original = { error: { message: "Invalid API key", code: "invalid_api_key" } };
  const errorResponse = jsonResponse(original, 401, {
    "content-encoding": "gzip",
    "content-length": "999",
    "x-request-id": "req-1",
  });
  const handled = await handleResponse(errorResponse);
  assert.equal(handled.status, 401);
  assert.equal(handled.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(handled.headers.get("x-request-id"), "req-1");
  assert.equal(handled.headers.has("content-encoding"), false);
  assert.equal(handled.headers.has("content-length"), false);
  assert.deepEqual(await handled.json(), original);

  const kept = await handleResponse(jsonResponse({ error: { code: "quota_exceeded" } }, 429));
  assert.equal(kept.status, 429);
  assert.equal(kept.headers.get("x-magpie-sign-in"), "kept");

  const noMark = await handleResponse(textResponse("sensitive content", 400));
  assert.equal(noMark.status, 400);
  assert.equal(noMark.headers.has("x-magpie-sign-in"), false);
  assert.equal(await noMark.text(), "sensitive content");
});

test("loader.fetch forwards requests with current account key and mapped body", async () => {
  const seen = [];
  const { loader, setAuth } = await makeLoader(async (url, init) => {
    seen.push({
      url: String(url),
      method: init.method,
      headers: new Headers(init.headers),
      body: init.body,
      redirect: init.redirect,
      hasSignal: init.signal instanceof AbortSignal,
    });
    return jsonResponse({ id: "chatcmpl-test", choices: [] });
  });

  const response = await loader.fetch("https://proxy.example/v1/chat/completions?trace=1", {
    method: "POST",
    headers: {
      authorization: "Bearer old-key",
      "x-api-key": "old-key",
      cookie: "session=caller",
      "x-magpie-account": "pin",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "dtmaas/qwen4-max",
      messages: [
        { role: "developer", content: "be precise" },
        { role: "user", content: "hi" },
      ],
      max_completion_tokens: 64,
      models: ["fallback-model"],
    }),
  });
  assert.equal(response.status, 200);

  const first = seen[0];
  assert.equal(first.url, `${API_BASE}/chat/completions?trace=1`);
  assert.equal(first.method, "POST");
  assert.equal(first.redirect, "error");
  assert.equal(first.hasSignal, true);
  assert.equal(first.headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(first.headers.has("x-api-key"), false);
  assert.equal(first.headers.has("cookie"), false);
  assert.equal(first.headers.has("x-magpie-account"), false);
  const body = JSON.parse(first.body);
  assert.equal(body.model, "qwen4-max");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.max_tokens, 64);
  assert.deepEqual(body.models, ["fallback-model"]);

  setAuth({ type: "api", key: "sk-second-key" });
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(seen[1].headers.get("authorization"), "Bearer sk-second-key");
});

test("loader.fetch forwards GET requests without adding a body", async () => {
  const seen = [];
  const { loader } = await makeLoader(async (url, init) => {
    seen.push({ url: String(url), method: init.method, headers: new Headers(init.headers), hasBody: "body" in init });
    return jsonResponse({ data: [] });
  });
  const response = await loader.fetch(`${API_BASE}/models?limit=100`, {
    method: "GET",
    headers: { accept: "application/json", authorization: "Bearer stale" },
  });
  assert.equal(response.status, 200);
  assert.equal(seen[0].url, `${API_BASE}/models?limit=100`);
  assert.equal(seen[0].method, "GET");
  assert.equal(seen[0].hasBody, false);
  assert.equal(seen[0].headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(seen[0].headers.get("accept"), "application/json");
});

test("successful streaming responses are returned unbuffered", async () => {
  const original = sseResponse([
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    "data: [DONE]\n\n",
  ]);
  let calls = 0;
  const { loader } = await makeLoader(async () => {
    calls++;
    return original;
  });
  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [], stream: true }),
  });
  assert.equal(response, original);
  assert.equal(calls, 1);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const text = await response.text();
  assert.match(text, /"content":"你"/);
  assert.match(text, /data: \[DONE\]/);
});

test("loader.fetch preserves vendor error bodies and adds sign-in headers", async () => {
  const originalBody = { error: { message: "Invalid API key", type: "invalid_request_error", code: "invalid_api_key" } };
  const { loader } = await makeLoader(async () =>
    jsonResponse(originalBody, 401, { "content-encoding": "gzip", "content-length": "999" }),
  );
  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(response.headers.has("content-encoding"), false);
  assert.equal(response.headers.has("content-length"), false);
  assert.deepEqual(await response.json(), originalBody);

  const anthropicShape = { type: "error", error: { type: "authentication_error", message: "Invalid API key" } };
  const anthropic = await makeLoader(async () => jsonResponse(anthropicShape, 401));
  const anthropicResponse = await anthropic.loader.fetch(`${API_BASE}/messages`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", max_tokens: 8, messages: [] }),
  });
  assert.equal(anthropicResponse.status, 401);
  assert.equal(anthropicResponse.headers.get("x-magpie-sign-in"), "expired");
  assert.deepEqual(await anthropicResponse.json(), anthropicShape);

  for (const [status, body, expected] of [
    [403, { error: { message: "model not allowed", code: "model_not_allowed" } }, "kept"],
    [429, { error: { message: "Allocated Quota Exceeded", code: "quota_exceeded" } }, "kept"],
    [402, { error: { message: "Insufficient Credits" } }, "kept"],
    [400, { error: { message: "sensitive content", code: "content_safety" } }, null],
    [404, { error: { message: "model not found", code: "model_not_found" } }, null],
    [500, { error: { message: "internal error" } }, null],
  ]) {
    const { loader: statusLoader } = await makeLoader(async () => jsonResponse(body, status));
    const res = await statusLoader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "qwen4-max", messages: [] }),
    });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("x-magpie-sign-in"), expected, `status ${status} sign-in header`);
    assert.deepEqual(await res.json(), body);
  }
});

test("non-JSON error responses are preserved and still classified by status", async () => {
  const { loader } = await makeLoader(async () => textResponse("upstream gateway rejected", 401));
  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(await response.text(), "upstream gateway rejected");

  const { loader: forbidden } = await makeLoader(async () => textResponse("Forbidden", 403));
  const kept = await forbidden.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(kept.status, 403);
  assert.equal(kept.headers.get("x-magpie-sign-in"), "kept");
  assert.equal(await kept.text(), "Forbidden");
});

test("loader.fetch returns 401 expired without calling upstream when no API key is signed in", async () => {
  let calls = 0;
  const { loader, setAuth } = await makeLoader(async () => {
    calls++;
    return jsonResponse({ ok: true });
  });
  setAuth({ type: "api", key: "" });
  const missing = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("x-magpie-sign-in"), "expired");
  const missingBody = await missing.json();
  assert.equal(missingBody.error.code, "invalid_api_key");
  assert.equal(missingBody.error.type, "authentication_error");

  setAuth(undefined);
  const signedOut = await loader.fetch(`${API_BASE}/models`, { method: "GET" });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(calls, 0);
});

test("network failures become 502 upstream_unreachable and aborts stay AbortError", async () => {
  const { loader } = await makeLoader(async () => {
    throw new TypeError("fetch failed: connect ECONNREFUSED");
  });
  const failed = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(failed.status, 502);
  const body = await failed.json();
  assert.equal(body.error.code, "upstream_unreachable");
  assert.equal(body.error.type, "api_error");
  assert.match(body.error.message, /connect ECONNREFUSED/);
  assert.equal(body.error.message.includes(TEST_KEY), false);

  const controller = new AbortController();
  const { loader: abortLoader } = await makeLoader(async () => {
    controller.abort();
    throw new DOMException("The operation was aborted.", "AbortError");
  });
  await assert.rejects(
    () =>
      abortLoader.fetch(`${API_BASE}/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "qwen4-max", messages: [] }),
        signal: controller.signal,
      }),
    (error) => error?.name === "AbortError",
  );
});

test("getAuth failures return a JSON 500 rather than leaking an exception", async () => {
  const response = await gatewayFetch(
    `${API_BASE}/models`,
    { method: "GET" },
    {
      getAuth: async () => {
        throw new Error("host store unavailable");
      },
      readOptions: () => ({ baseURL: API_BASE }),
      fetchImpl: async () => jsonResponse({}),
    },
  );
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.error.code, "auth_unavailable");
  assert.match(body.error.message, /host store unavailable/);
});

test("gatewayFetch sends bodies only for body-bearing methods and keeps URLs intact", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), body: init.body });
    return jsonResponse({ ok: true });
  };
  const get = await gatewayFetch(
    `${API_BASE}/models?limit=5`,
    { method: "GET" },
    {
      getAuth: async () => ({ type: "api", key: TEST_KEY }),
      readOptions: () => ({ baseURL: API_BASE }),
      fetchImpl,
    },
  );
  assert.equal(get.status, 200);
  assert.equal(seen[0].url, `${API_BASE}/models?limit=5`);
  assert.equal(seen[0].body, undefined);

  const post = await gatewayFetch(
    `${API_BASE}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "dtmaas/m" }) },
    {
      getAuth: async () => ({ type: "api", key: TEST_KEY }),
      readOptions: () => ({ baseURL: API_BASE }),
      fetchImpl,
    },
  );
  assert.equal(post.status, 200);
  assert.equal(seen[1].url, `${API_BASE}/chat/completions`);
  assert.equal(JSON.parse(seen[1].body).model, "m");
});
