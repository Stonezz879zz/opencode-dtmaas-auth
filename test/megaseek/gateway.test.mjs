import test from "node:test";
import assert from "node:assert/strict";

import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "../../src/vendors/megaseek/gateway.mjs";
import { normalizeOptions } from "../../src/vendors/megaseek/config.mjs";
import { readEntry } from "../../src/vendors/megaseek/ledger.mjs";
import { _megaseek } from "../../src/vendors/megaseek/index.mjs";
import {
  API_BASE,
  TEST_KEY,
  TEST_KEY_2,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  openAIError,
  sseResponse,
  tempStateFile,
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
  const request = new Request("https://api.megaseek.dev/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      "api-key": "stale-api-key",
      "proxy-authorization": "Basic abc",
      cookie: "session=test-cookie",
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
  assert.match(headers.get("user-agent"), /^magpie-megaseek\//);

  const customUa = new Request("https://api.megaseek.dev", { headers: { "user-agent": "custom-agent/1.0" } });
  assert.equal(requestHeaders(customUa, TEST_KEY).get("user-agent"), "custom-agent/1.0");
});

test("stripModelPrefix only strips the megaseek provider prefix", () => {
  assert.equal(stripModelPrefix("megaseek/deepseek-v4.1-flash"), "deepseek-v4.1-flash");
  assert.equal(stripModelPrefix("  megaseek/deepseek-v4.1-flash  "), "deepseek-v4.1-flash");
  assert.equal(stripModelPrefix("deepseek-v4.1-flash"), "deepseek-v4.1-flash");
  assert.equal(stripModelPrefix("other/deepseek-v4.1-flash"), "other/deepseek-v4.1-flash");
  assert.equal(stripModelPrefix("megaseek/"), "megaseek/");
  assert.equal(stripModelPrefix(undefined), undefined);
});

test("mapGatewayBody strips the prefix, maps developer to system and max_completion_tokens to max_tokens", () => {
  const raw = {
    model: "megaseek/deepseek-v4.1-flash",
    messages: [
      { role: "developer", content: "be brief" },
      { role: "user", content: "ping" },
    ],
    max_completion_tokens: 512,
    stream: true,
    stream_options: { include_usage: true },
    tools: [{ type: "function", function: { name: "get_time", parameters: {} } }],
    response_format: { type: "json_object" },
  };
  const mapped = mapGatewayBody(JSON.stringify(raw));
  assert.equal(mapped.changed, true);
  const body = JSON.parse(mapped.body);
  assert.equal(body.model, "deepseek-v4.1-flash");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.max_tokens, 512);
  assert.equal("max_completion_tokens" in body, false);
  assert.equal(body.stream, true);
  assert.equal(body.tools[0].function.name, "get_time");
  assert.deepEqual(body.response_format, { type: "json_object" });

  const unchanged = JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] });
  assert.equal(mapGatewayBody(unchanged).changed, false);
  assert.equal(mapGatewayBody("not json").body, "not json");
  assert.equal(mapGatewayBody("[1,2]").body, "[1,2]");
  assert.equal(mapGatewayBody(undefined).body, undefined);
});

test("classifySignIn marks 401/auth as expired, 402/403/429 as kept and leaves others unmarked", () => {
  assert.equal(classifySignIn(401, { error: { code: "invalid_api_key", message: "Incorrect API key provided." } }), "expired");
  assert.equal(classifySignIn(401, { error: { code: "something", message: "Incorrect API key provided" } }), "expired");
  assert.equal(classifySignIn(403, { error: { message: "API key is expired" } }), "expired");
  assert.equal(classifySignIn(403, { error: { code: "forbidden", message: "Access denied" } }), "kept");
  assert.equal(classifySignIn(402, { error: { code: "insufficient_quota", message: "no quota" } }), "kept");
  assert.equal(classifySignIn(429, { error: { type: "insufficient_quota", code: "insufficient_quota" } }), "kept");
  assert.equal(classifySignIn(429, { error: { type: "rate_limit_error", message: "slow down" } }), "kept");
  assert.equal(classifySignIn(400, { error: { code: "invalid_request_error", message: "bad param" } }), "");
  assert.equal(classifySignIn(404, { error: { code: "model_not_found", message: "missing" } }), "");
  assert.equal(classifySignIn(500, { error: { code: "server_error", message: "boom" } }), "");
});

test("handleResponse passes 2xx untouched and preserves non-2xx bodies while marking sign-in", async () => {
  const original = new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  assert.equal(await handleResponse(original), original);

  const unauthorized = openAIError(401, "invalid_api_key", "Incorrect API key provided.");
  unauthorized.headers.set("content-encoding", "gzip");
  unauthorized.headers.set("content-length", "999");
  const handled = await handleResponse(unauthorized);
  assert.equal(handled.status, 401);
  assert.equal(handled.headers.get("x-magpie-sign-in"), "expired");
  assert.equal(handled.headers.get("content-encoding"), null);
  assert.equal(handled.headers.get("content-length"), null);
  assert.equal((await handled.json()).error.code, "invalid_api_key");

  for (const [response, expected] of [
    [openAIError(403, "forbidden", "denied"), "kept"],
    [openAIError(429, "insufficient_quota", "spent"), "kept"],
    [openAIError(400, "invalid_request_error", "bad"), null],
    [openAIError(404, "model_not_found", "missing"), null],
    [openAIError(500, "server_error", "boom"), null],
  ]) {
    const out = await handleResponse(response);
    assert.equal(out.headers.get("x-magpie-sign-in"), expected);
  }
});

test("gatewayFetch pins URL, maps body, injects the key and streams SSE untouched", async () => {
  const stateFile = tempStateFile();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"，MegaSeek"}}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const fetchImpl = recordingFetch(() => sseResponse(chunks));
  const { loader } = await makeLoader(fetchImpl, makeAuth(), { stateFile });
  const response = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
    method: "POST",
    headers: {
      authorization: "Bearer stale-key",
      "x-api-key": "stale-x-key",
      cookie: "session=test-cookie",
      "x-magpie-account": "10001",
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({
      model: "megaseek/deepseek-v4.1-flash",
      messages: [
        { role: "developer", content: "be brief" },
        { role: "user", content: "ping" },
      ],
      max_completion_tokens: 32,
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
  assert.equal(forwarded.model, "deepseek-v4.1-flash");
  assert.equal(forwarded.messages[0].role, "system");
  assert.equal(forwarded.max_tokens, 32);
  assert.equal("max_completion_tokens" in forwarded, false);
  assert.equal(forwarded.stream, true);
});

test("gatewayFetch records x-quota headers and the response usage into the ledger", async () => {
  const stateFile = tempStateFile();
  const reset = Math.floor(Date.UTC(2030, 0, 1, 0, 0, 0) / 1000);
  const quotaHeaders = {
    "x-quota-limit": "100000000",
    "x-quota-used": "500",
    "x-quota-remaining": "99999500",
    "x-quota-reset": String(reset),
  };
  const fetchImpl = recordingFetch(() =>
    jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { total_tokens: 25 } }, 200, quotaHeaders),
  );
  const { loader } = await makeLoader(fetchImpl, makeAuth(), { stateFile });
  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "ping" }] }),
  });
  await response.json();
  // The clone that reads usage.total_tokens settles on the microtask queue.
  let entry = null;
  for (let i = 0; i < 20 && !entry; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    entry = readEntry(stateFile, TEST_KEY);
  }
  assert.ok(entry);
  assert.equal(entry.used, 525);
  assert.equal(entry.limit, 100_000_000);
  assert.equal(entry.resetsAt, new Date(reset * 1000).toISOString());
});

test("gatewayFetch turns 429 insufficient_quota into a reset-aware Retry-After and leaves rate limits alone", async () => {
  const reset = Math.floor(Date.UTC(2026, 11, 24, 0, 0, 0) / 1000);
  const fetchImpl = recordingFetch((call) => {
    const body = JSON.parse(call.body ?? "{}");
    const marker = body.messages?.[0]?.content ?? "";
    const quota = { "x-quota-limit": "100000000", "x-quota-used": "100000000", "x-quota-reset": String(reset) };
    if (marker === "spent") {
      return jsonResponse({ error: { message: "daily allowance used", type: "insufficient_quota", code: "insufficient_quota" } }, 429, quota);
    }
    if (marker === "rate") {
      return jsonResponse(
        { error: { message: "rate limited", type: "rate_limit_error", code: "rate_limit_error" } },
        429,
        { ...quota, "retry-after": "2" },
      );
    }
    return jsonResponse({ ok: true });
  });
  const { loader } = await makeLoader(fetchImpl, makeAuth(), { now: () => Date.UTC(2026, 11, 23, 12, 0, 0) });
  const request = (content) =>
    loader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content }] }),
    });

  const spent = await request("spent");
  assert.equal(spent.status, 429);
  assert.equal(spent.headers.get("x-magpie-sign-in"), "kept");
  const retry = Number(spent.headers.get("retry-after"));
  assert.equal(retry, 12 * 60 * 60);
  assert.equal((await spent.json()).error.type, "insufficient_quota");

  const rate = await request("rate");
  assert.equal(rate.status, 429);
  assert.equal(rate.headers.get("retry-after"), "2");
  assert.equal(rate.headers.get("x-magpie-sign-in"), "kept");
  await rate.text();

  const spentNoRetry = await request("spent");
  assert.equal(spentNoRetry.headers.get("retry-after"), String(retry));
  await spentNoRetry.text();
});

test("gatewayFetch reports auth, config, network and cancellation failures without leaking keys", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ ok: true }));
  await makePlugin(fetchImpl);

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
      getAuth: async () => makeAuth({ metadata: { baseURL: "https://user:pass@evil.example/v1" } }),
      readOptions: () => normalizeOptions({}),
      fetchImpl,
    },
  );
  assert.equal(badBase.status, 500);
  assert.equal((await badBase.json()).error.code, "invalid_base_url");

  const offline = recordingFetch(() => {
    throw new Error(`connect ECONNREFUSED ${TEST_KEY}`);
  });
  const { loader } = await makeLoader(offline, makeAuth());
  const failed = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "ping" }] }),
  });
  assert.equal(failed.status, 502);
  const text = await failed.text();
  assert.equal(text.includes(TEST_KEY), false);
  assert.equal(JSON.parse(text).error.code, "upstream_unreachable");

  // Caller cancellation is rethrown for the host to handle.
  const controller = new AbortController();
  controller.abort();
  const aborting = recordingFetch(() => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  const { loader: abortLoader } = await makeLoader(aborting, makeAuth());
  await assert.rejects(() =>
    abortLoader.fetch(`${API_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: controller.signal,
    }),
  );
});

test("gatewayFetch follows account switches and metadata base URL overrides", async () => {
  const fetchImpl = recordingFetch(() => jsonResponse({ ok: true }));
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "ping" }] }),
  });
  assert.equal(fetchImpl.calls[0].url, `${API_BASE}/chat/completions`);
  assert.equal(fetchImpl.calls[0].headers.get("authorization"), `Bearer ${TEST_KEY}`);

  setAuth(makeAuth({ key: TEST_KEY_2, metadata: { baseURL: "http://127.0.0.1:8899/v1" } }));
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "ping" }] }),
  });
  assert.equal(fetchImpl.calls[1].url, "http://127.0.0.1:8899/v1/chat/completions");
  assert.equal(fetchImpl.calls[1].headers.get("authorization"), `Bearer ${TEST_KEY_2}`);
  assert.equal(_megaseek.resolveTargetURL("https://other.example/v1/models", API_BASE), `${API_BASE}/models`);
});
