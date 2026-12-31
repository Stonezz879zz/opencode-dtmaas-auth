import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

import { SybilPlugin } from "../../src/vendors/sybil/index.mjs";
import { TEST_KEY, TEST_KEY_2 } from "./helpers.mjs";

const RESETS_AT = "2027-01-01T00:00:00.000Z";
const WEEK_RESETS_AT = "2026-12-28T00:00:00.000Z";

async function startMockSybil() {
  const state = { modelsOutage: false };
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const url = new URL(req.url, "http://127.0.0.1");
    const headers = new Headers(req.headers);
    const origin = `http://${req.headers.host}`;
    requests.push({ method: req.method, path: url.pathname, search: url.search, headers, body });

    const json = (status, payload, extra = {}) => {
      const data = JSON.stringify(payload);
      res.writeHead(status, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(data),
        ...extra,
      });
      res.end(data);
    };
    const error = (status, reason, message, errorType, extra = {}) =>
      json(
        status,
        {
          error: {
            code: status,
            message,
            type: "invalid_request_error",
            param: null,
            metadata: { error_type: errorType, reason },
          },
        },
        extra,
      );

    // --- Inference API (api.hub.sybil.com/v1) ---
    if (req.method === "GET" && url.pathname === "/v1/models") {
      if (state.modelsOutage) {
        return json(503, { error: { message: "models unavailable", metadata: { reason: "provider_overloaded" } } });
      }
      return json(200, {
        object: "list",
        data: [
          { id: "Qwen/Qwen3-8B", object: "model", created: 0, owned_by: "Qwen", context_length: 40960, unbilled: true },
          {
            id: "zai-org/GLM-5.3-Flash",
            object: "model",
            created: 0,
            owned_by: "Z.ai",
            context_length: 262144,
            unbilled: true,
          },
          {
            id: "Tongyi-MAI/Z-Image-Turbo",
            object: "model",
            modality: "image",
            availability: "coming_soon",
            endpoints: ["/v1/images/generations"],
          },
        ],
      });
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const auth = headers.get("authorization");
      if (auth !== `Bearer ${TEST_KEY}`) {
        return error(401, "invalid_api_key", "Provide a valid Sybil API key or sign in to Hub.", "authentication");
      }
      if (!body || !Array.isArray(body.messages)) {
        return error(400, "invalid_request", "Invalid request.", "invalid_request");
      }
      const prompt = String(body.messages[0]?.content ?? "");
      if (prompt === "billing") {
        return error(402, "insufficient_balance", "Add credits or subscribe on Billing.", "payment_required");
      }
      if (prompt === "rate") {
        return error(429, "free_tier_rate_limit", "Too many requests.", "rate_limit_exceeded", {
          "retry-after": "2",
        });
      }
      if (prompt === "missing-model") {
        return error(404, "not_found", "The model does not exist or is not offered.", "not_found");
      }
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"zai-org/GLM-5.3-Flash","choices":[{"index":0,"delta":{"role":"assistant","content":"来自 Sybil"}}]}\n\n',
        );
        res.write(
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"zai-org/GLM-5.3-Flash","choices":[],"usage":{"prompt_tokens":8,"completion_tokens":4,"total_tokens":12}}\n\n',
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      return json(200, {
        id: "chatcmpl-2",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: "来自 Sybil" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      });
    }

    // --- Hub account APIs (sybil.com/api/*) ---
    if (url.pathname.startsWith("/api/")) {
      const cookie = String(headers.get("cookie") || "");
      if (!cookie.includes("sybil_session=session-ok")) {
        return json(401, { error: { message: "Sign in to continue." } });
      }
      if (headers.get("origin") !== origin) {
        return json(403, { error: { message: "This request must originate from the Hub." } });
      }
      if (req.method === "GET" && url.pathname === "/api/account/me") {
        return json(200, {
          id: "acct-int-1",
          email: "int@example.com",
          role: "USER",
          credits: "6000000000",
          unbilled: true,
          canInfer: true,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/account/subscription") {
        return json(200, {
          status: "active",
          plan: "starter",
          interval: "m",
          priceKeys: ["starter_monthly"],
          allowance: {
            totalCredits: "6000000000",
            remainingCredits: "5500000000",
            resetsAt: RESETS_AT,
            weekCapCredits: "2000000000",
            weekRemainingCredits: "1800000000",
            weekResetsAt: WEEK_RESETS_AT,
          },
        });
      }
      if (req.method === "GET" && url.pathname === "/api/platform/account/usage") {
        return json(200, {
          totals: {
            requests: 10,
            succeeded: 9,
            failed: 1,
            canceled: 0,
            inputTokens: 1000,
            outputTokens: 500,
            credits: 1000000,
          },
          accountingMode: "unbilled",
        });
      }
      return json(404, { error: { message: "not found" } });
    }

    return json(404, { error: { message: "not found" } });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    baseURL: `${origin}/v1`,
    origin,
    requests,
    state,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  };
}

function makeOptions(fake, extra = {}) {
  return {
    fetchImpl: fetch,
    base_url: fake.baseURL,
    console_origin: fake.origin,
    browser_login_url: `${fake.origin}/keys`,
    timeout_ms: 5000,
    browser_poll_ms: 10,
    browser_login_timeout_ms: 2000,
    ...extra,
  };
}

test("end-to-end: API key login, live model catalog, chat streaming and error mapping", async () => {
  const fake = await startMockSybil();
  try {
    const plugin = await SybilPlugin({}, makeOptions(fake));

    const ok = await plugin.auth.methods[0].authorize({ apiKey: TEST_KEY });
    assert.equal(ok.type, "success");
    assert.equal(ok.key, TEST_KEY);
    assert.equal(ok.metadata.loginMethod, "api-key");
    const probe = fake.requests.find((req) => req.path === "/v1/chat/completions");
    assert.ok(probe);
    assert.equal(probe.method, "POST");
    assert.equal(JSON.stringify(probe.body), "{}");

    const refused = await plugin.auth.methods[0].authorize({ apiKey: TEST_KEY_2 });
    assert.equal(refused.type, "failed");
    assert.match(refused.error, /无效|失效/);

    const cfg = { provider: {} };
    await plugin.config(cfg);
    assert.equal(cfg.provider.sybil.api, fake.baseURL);

    const auth = { type: "api", key: TEST_KEY, metadata: ok.metadata };
    const models = await plugin.provider.models(undefined, { auth });
    assert.deepEqual(Object.keys(models).sort(), ["Qwen/Qwen3-8B", "zai-org/GLM-5.3-Flash"]);
    assert.equal(models["Qwen/Qwen3-8B"].limit.context, 40_960);
    assert.equal(models["Qwen/Qwen3-8B"].free, true);
    assert.equal(models["zai-org/GLM-5.3-Flash"].api.url, fake.baseURL);

    const loader = await plugin.auth.loader(async () => auth);
    const completion = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "sybil/zai-org/GLM-5.3-Flash",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(completion.status, 200);
    const completionJson = await completion.json();
    assert.equal(completionJson.model, "zai-org/GLM-5.3-Flash");
    assert.equal(completionJson.choices[0].message.content, "来自 Sybil");

    const streamed = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({
        model: "sybil/zai-org/GLM-5.3-Flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get("content-type"), "text/event-stream");
    const streamText = await streamed.text();
    assert.match(streamText, /来自 Sybil/);
    assert.match(streamText, /data: \[DONE\]/);

    const billing = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "billing" }] }),
    });
    assert.equal(billing.status, 402);
    assert.equal(billing.headers.get("x-magpie-sign-in"), "kept");
    assert.match(await billing.text(), /insufficient_balance/);

    const rate = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "rate" }] }),
    });
    assert.equal(rate.status, 429);
    assert.equal(rate.headers.get("x-magpie-sign-in"), "kept");
    assert.equal(rate.headers.get("retry-after"), "2");

    const missingModel = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "missing-model" }] }),
    });
    assert.equal(missingModel.status, 404);
    assert.equal(missingModel.headers.get("x-magpie-sign-in"), null);

    const badKeyLoader = await plugin.auth.loader(async () => ({
      type: "api",
      key: TEST_KEY_2,
      metadata: {},
    }));
    const unauthorized = await badKeyLoader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Qwen/Qwen3-8B", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("x-magpie-sign-in"), "expired");
  } finally {
    await fake.close();
  }
});

test("end-to-end: browser login captures the Hub cookie and usage reads plan and allowance", async () => {
  const fake = await startMockSybil();
  try {
    const cookie = {
      name: "sybil_session",
      value: "session-ok",
      domain: "127.0.0.1",
      path: "/",
      expires: 4_102_444_800,
    };
    const closed = [];
    const plugin = await SybilPlugin(
      {},
      makeOptions(fake, {
        browserLauncher: async () => ({
          async cookies() {
            return [cookie];
          },
          isAlive: () => true,
          async close() {
            closed.push(true);
          },
        }),
      }),
    );

    const flow = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
    assert.equal(flow.opened, true);
    const result = await flow.callback();
    assert.equal(result.type, "success");
    assert.equal(result.key, TEST_KEY);
    assert.equal(result.metadata.loginMethod, "browser");
    assert.match(result.metadata.consoleCookie, /sybil_session=session-ok/);
    assert.equal(result.metadata.consoleOrigin, fake.origin);
    assert.equal(result.metadata.accountId, "acct-int-1");
    assert.equal(result.metadata.accountEmail, "int@example.com");
    assert.equal(closed.length, 1);

    const auth = { type: "api", key: result.key, metadata: result.metadata };
    const beforeUsage = fake.requests.length;
    const usage = await plugin.auth.usage(async () => auth);
    assert.equal(usage.plan, "Starter");
    assert.equal(usage.signIn, "kept");
    assert.deepEqual(
      usage.windows.map((window) => window.name),
      ["本月套餐额度", "本周套餐额度", "Credits 余额", "近 30 天用量", "免费预览期"],
    );
    assert.equal(usage.windows[0].limit, 60);
    assert.equal(usage.windows[0].amount, 5);
    assert.equal(usage.windows[0].resetsAt, RESETS_AT);
    assert.equal(usage.windows[2].balance, 60);

    const hubRequests = fake.requests.slice(beforeUsage).filter((req) => req.path.startsWith("/api/"));
    assert.equal(hubRequests.length, 3);
    for (const req of hubRequests) {
      assert.match(String(req.headers.get("cookie")), /sybil_session=session-ok/);
      assert.equal(req.headers.get("origin"), fake.origin);
      assert.equal(req.headers.get("referer"), `${fake.origin}/keys`);
    }
    const usageRequest = hubRequests.find((req) => req.path === "/api/platform/account/usage");
    assert.equal(usageRequest.search, "?days=30&tz=UTC");

    const loader = await plugin.auth.loader(async () => auth);
    const completion = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "sybil/Qwen/Qwen3-8B", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(completion.status, 200);
    assert.equal((await completion.json()).model, "Qwen/Qwen3-8B");
  } finally {
    await fake.close();
  }
});

test("end-to-end: models outage falls back to the built-in catalog with fellBack marker", async () => {
  const fake = await startMockSybil();
  try {
    const plugin = await SybilPlugin({}, makeOptions(fake));
    const auth = { type: "api", key: TEST_KEY, metadata: { loginMethod: "api-key" } };

    const live = await plugin.provider.models(undefined, { auth });
    assert.equal(live["zai-org/GLM-5.3-Flash"].name, "GLM 5.3 Flash");

    fake.state.modelsOutage = true;
    const fallback = await plugin.provider.models(undefined, { auth });
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
    assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /模型列表获取失败/);
    assert.ok(fallback["Qwen/Qwen3-8B"]);
    assert.equal(JSON.stringify(fallback).includes(TEST_KEY), false);

    const previous = { "custom/model": { id: "custom/model", name: "Custom" } };
    const kept = await plugin.provider.models({ models: previous }, { auth });
    assert.deepEqual(Object.keys(kept), ["custom/model"]);
    assert.equal(kept[Symbol.for("magpie.fellBack")], true);
  } finally {
    await fake.close();
  }
});
