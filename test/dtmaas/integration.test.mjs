import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DtmaasPlugin } from "../../src/vendors/dtmaas/index.mjs";
import { fakeBrowserLauncher } from "./helpers.mjs";

const LIVE_KEY = "sk-live-key";
const BAD_KEY = "sk-bad-key";
const LIVE_COOKIE = "sid=console-session";

function envelope(data) {
  return { success: true, errorMsg: "", errorCode: 0, errorDetail: "", data };
}

async function startMockServer(handler) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      try {
        const url = new URL(req.url, `http://${req.headers.host}`);
        await handler({ req, res, url, body });
      } catch (error) {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(error?.message ?? error) }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function createBackend() {
  const requests = [];
  const state = { modelsUnavailable: false };

  async function handler({ req, res, url, body }) {
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      headers: { ...req.headers },
      body,
    });

    const auth = req.headers.authorization;
    const cookie = String(req.headers.cookie ?? "");

    if (url.pathname === "/v1/models") {
      if (state.modelsUnavailable) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "temporarily unavailable" } }));
        return;
      }
      if (auth !== `Bearer ${LIVE_KEY}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            type: "error",
            error: { type: "authentication_error", message: "Invalid API key" },
          }),
        );
        return;
      }
      const after = url.searchParams.get("after_id");
      res.writeHead(200, { "content-type": "application/json" });
      if (!after) {
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "demo-chat",
                display_name: "Demo Chat",
                max_input_tokens: 200000,
                max_tokens: 64000,
                created_at: "2026-12-01T00:00:00Z",
              },
              { id: "demo-chat-2", display_name: "Demo Chat 2" },
            ],
            first_id: "demo-chat",
            last_id: "demo-chat-2",
            has_more: true,
          }),
        );
      } else if (after === "demo-chat-2") {
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "demo-image", display_name: "Demo Image" }],
            first_id: "demo-image",
            last_id: "demo-image",
            has_more: false,
          }),
        );
      } else {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad cursor" } }));
      }
      return;
    }

    if (url.pathname === "/compatible-mode/v1/models") {
      if (auth !== `Bearer ${LIVE_KEY}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid API key", code: "invalid_api_key" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [{ id: "fallback-chat", object: "model", created: 1_765_000_000, owned_by: "system" }],
          has_more: false,
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/model-service/public/page-list") {
      if (auth) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "public endpoint must not receive Authorization" }));
        return;
      }
      const free = url.searchParams.get("free") === "true";
      const chat = {
        name: "demo-chat",
        displayName: "Demo Chat",
        contextLength: "200000",
        maxTokens: 64000,
        minDiscountRate: "1",
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "INPUT_TYPE", key: "IMAGE" },
          { type: "OUTPUT_TYPE", key: "TEXT" },
        ],
        supportedParametersDefaultValue: {
          temperature: { enable: true },
          enable_thinking: { enable: true },
        },
        publishedTime: "2026-12-01 00:00:00",
      };
      const image = {
        name: "demo-image",
        displayName: "Demo Image",
        type: "IMAGE_GENERATE",
        typeList: ["IMAGE_GENERATE"],
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "OUTPUT_TYPE", key: "IMAGE" },
        ],
      };
      const items = free ? [chat] : [chat, image];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(envelope({ items, total: items.length })));
      return;
    }

    if (url.pathname === "/onexapi/common/spi/userInfo") {
      if (!cookie.includes("sid=console-session")) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: false, errorCode: 10002, errorMsg: "Forbidden", data: null }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(envelope({ tenantId: "t-123", email: "dev@example.com" })));
      return;
    }

    if (url.pathname === "/api/v1/user-tokens/t-123") {
      if (!cookie.includes("sid=console-session")) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: false, errorCode: 10002, errorMsg: "Forbidden", data: null }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          envelope({
            list: [
              {
                tokenId: "tok-live",
                tokenName: "Live Plan Key",
                tokenValue: LIVE_KEY,
                tokenType: "BY_CREDIT",
                status: 1,
                isDefault: true,
                userEnable: "ENABLED",
                systemEnable: "ENABLED",
              },
            ],
            count: 1,
          }),
        ),
      );
      return;
    }

    if (url.pathname === "/api/v1/tenants/t-123/credit/plan/overview") {
      if (!cookie.includes("sid=console-session")) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            success: false,
            errorCode: 10002,
            errorMsg: "Forbidden",
            errorDetail: "[AntCloudIamClientImpl] verifyUserSession failed",
            data: null,
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          envelope({
            totalCredit: 1000,
            totalRemainingCredit: 987.6543,
            totalConsumedCredit: 12.3457,
            monthlyConsumedCredit: 12.3457,
            activePackages: [
              {
                packageDisplayName: "探索版",
                totalCredit: 1000,
                remainingCredit: 987.6543,
                expireDays: 15,
              },
            ],
          }),
        ),
      );
      return;
    }

    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      if (auth !== `Bearer ${LIVE_KEY}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: { message: "Invalid API key", type: "invalid_request_error", code: "invalid_api_key" },
          }),
        );
        return;
      }
      const payload = JSON.parse(body);
      if (payload.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
        setTimeout(() => {
          res.write('data: {"choices":[{"delta":{"content":"，DTMaaS"}}]}\n\n');
          res.write("data: [DONE]\n\n");
          res.end();
        }, 10);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-local",
          object: "chat.completion",
          model: payload.model,
          choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
        }),
      );
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: `no route for ${req.method} ${url.pathname}` } }));
  }

  return { state, requests, handler };
}

test("end-to-end flow: browser sign-in, live models, Credits usage, streaming gateway and key failure", async () => {
  const backend = createBackend();
  const server = await startMockServer(backend.handler);

  try {
    const browserCookie = {
      name: "sid",
      value: "console-session",
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    };
    const launcher = fakeBrowserLauncher([browserCookie]);
    const plugin = await DtmaasPlugin(
      {},
      {
        baseURL: `${server.base}/v1`,
        consoleBaseURL: server.base,
        timeoutMs: 3000,
        browserLauncher: launcher,
      },
    );

    // 1. Zero-input browser sign-in: harvests the HttpOnly session Cookie,
    //    validates userInfo + overview, discovers and verifies the console key.
    const loginFlow = await plugin.auth.methods[0].authorize(undefined, {});
    assert.equal(loginFlow.url, "");
    assert.equal(loginFlow.opened, true);
    assert.equal(loginFlow.method, "auto");
    const signIn = await loginFlow.callback();
    assert.equal(signIn.type, "success");
    assert.equal(signIn.key, LIVE_KEY);
    assert.equal(signIn.accountId, "t-123");
    assert.deepEqual(signIn.metadata, {
      tenantId: "t-123",
      consoleCookie: LIVE_COOKIE,
      email: "dev@example.com",
      loginMethod: "browser",
      apiKeyId: "tok-live",
      apiKeyName: "Live Plan Key",
      apiKeyType: "BY_CREDIT",
    });
    assert.equal(launcher.state.closes, 1, "browser must close after harvesting the session");
    const tokenRequests = backend.requests.filter(
      (request) => request.path === "/api/v1/user-tokens/t-123",
    );
    assert.equal(tokenRequests.length, 1);
    assert.equal(tokenRequests[0].search.includes("tokenType=BY_CREDIT"), true);
    assert.equal(tokenRequests[0].headers.cookie, LIVE_COOKIE);
    assert.equal(tokenRequests[0].headers.authorization, undefined);

    let currentAuth = {
      type: "api",
      key: signIn.key,
      accountId: signIn.accountId,
      metadata: signIn.metadata,
    };
    const getAuth = async () => currentAuth;

    // 2. Models: /v1/models pagination + public catalog filter + free flag.
    const models = await plugin.provider.models(
      { id: "dtmaas", models: {} },
      { auth: currentAuth },
    );
    assert.deepEqual(Object.keys(models).sort(), ["demo-chat", "demo-chat-2"]);
    const chat = models["demo-chat"];
    assert.equal(models["demo-chat-2"].name, "Demo Chat 2");
    assert.equal("free" in models["demo-chat-2"], false);
    assert.equal(chat.name, "Demo Chat");
    assert.deepEqual(chat.limit, { context: 200000, output: 64000 });
    assert.deepEqual(chat.modalities.input, ["text", "image"]);
    assert.equal(chat.reasoning, true);
    assert.equal(chat.temperature, true);
    assert.equal(chat.free, true);
    assert.equal(chat.tag, "限时免费");
    assert.deepEqual(chat.api, { id: "demo-chat", url: `${server.base}/v1`, npm: "@ai-sdk/openai-compatible" });
    assert.equal(
      backend.requests.filter((request) => request.path === "/v1/models").length,
      4,
      "two cursor-paged requests to verify the discovered key during login, plus two catalog requests",
    );
    const catalogRequests = backend.requests.filter(
      (request) => request.path === "/api/v1/model-service/public/page-list",
    );
    assert.equal(catalogRequests.length, 2);
    assert.equal(catalogRequests.every((request) => request.headers.authorization === undefined), true);
    const modelRequests = backend.requests.filter((request) => request.path === "/v1/models");
    assert.equal(modelRequests.every((request) => request.headers.authorization === `Bearer ${LIVE_KEY}`), true);
    assert.equal(modelRequests[0].search, "?limit=100");
    assert.equal(modelRequests[1].search, "?limit=100&after_id=demo-chat-2");
    assert.equal(modelRequests[2].search, "?limit=100");
    assert.equal(modelRequests[3].search, "?limit=100&after_id=demo-chat-2");

    // 3. Remaining Credits from the console overview.
    const usage = await plugin.auth.usage(getAuth, { id: "dtmaas" });
    assert.equal(usage.plan, "Token Plan for Agent");
    assert.equal(usage.user, "t-123");
    assert.equal(usage.signIn, "kept");
    assert.equal(usage.windows.length, 3);
    assert.deepEqual(usage.windows[0], {
      name: "Credits",
      balance: 987.6543,
      balanceText: "987.65",
      unit: "credits",
      display: "剩余 987.65 / 1,000 credits",
    });
    assert.equal(usage.windows[1].name, "本月已消费 Credits");
    assert.equal(usage.windows[1].aside, true);
    assert.equal(usage.windows[1].display, "12.35 credits");
    const pkg = usage.windows[2];
    assert.equal(pkg.name, "探索版");
    assert.equal(pkg.aside, true);
    assert.equal(pkg.display, "987.65 / 1,000 credits");
    assert.ok(Math.abs(Date.parse(pkg.resetsAt) - (Date.now() + 15 * 86_400_000)) < 5000);
    const consoleRequests = backend.requests.filter(
      (request) =>
        request.path === "/onexapi/common/spi/userInfo" ||
        request.path === "/api/v1/tenants/t-123/credit/plan/overview",
    );
    assert.equal(consoleRequests.length, 3, "userInfo + overview (login) and overview (usage)");
    assert.equal(consoleRequests.every((request) => request.headers.cookie === LIVE_COOKIE), true);
    assert.equal(consoleRequests.every((request) => request.headers.authorization === undefined), true);

    // 4. Gateway streaming chat completion through loader.fetch.
    const loader = await plugin.auth.loader(getAuth);
    assert.equal(loader.baseURL, `${server.base}/v1`);
    assert.equal(loader.apiKey, LIVE_KEY);
    const streamResponse = await loader.fetch(`${server.base}/v1/chat/completions?trace=local`, {
      method: "POST",
      headers: {
        authorization: "Bearer stale-key",
        "x-api-key": "stale-key",
        cookie: "caller=secret",
        "x-magpie-account": "t-123",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: "dtmaas/demo-chat",
        messages: [
          { role: "developer", content: "be brief" },
          { role: "user", content: "ping" },
        ],
        max_completion_tokens: 32,
        models: ["demo-chat"],
        stream: true,
      }),
    });
    assert.equal(streamResponse.status, 200);
    assert.equal(streamResponse.headers.get("content-type"), "text/event-stream");
    const streamText = await streamResponse.text();
    assert.match(streamText, /"content":"你好"/);
    assert.match(streamText, /"content":"，DTMaaS"/);
    assert.match(streamText, /data: \[DONE\]/);

    const chatRequest = backend.requests.find(
      (request) => request.path === "/v1/chat/completions" && request.body.includes('"stream":true'),
    );
    assert.equal(chatRequest.search, "?trace=local");
    assert.equal(chatRequest.headers.authorization, `Bearer ${LIVE_KEY}`);
    assert.equal(chatRequest.headers.cookie, undefined);
    assert.equal(chatRequest.headers["x-api-key"], undefined);
    assert.equal(chatRequest.headers["x-magpie-account"], undefined);
    assert.equal(chatRequest.headers.accept, "text/event-stream");
    const forwarded = JSON.parse(chatRequest.body);
    assert.equal(forwarded.model, "demo-chat");
    assert.equal(forwarded.messages[0].role, "system");
    assert.equal(forwarded.max_tokens, 32);
    assert.equal("max_completion_tokens" in forwarded, false);
    assert.deepEqual(forwarded.models, ["demo-chat"]);

    // 4b. Non-streaming completion returns JSON unchanged.
    const jsonResponse = await loader.fetch(`${server.base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "demo-chat", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(jsonResponse.status, 200);
    const completion = await jsonResponse.json();
    assert.equal(completion.model, "demo-chat");
    assert.equal(completion.choices[0].message.content, "pong");

    // 5. Invalid API key: models hook marks signIn expired; gateway preserves 401 body and marks expired.
    currentAuth = { ...currentAuth, key: BAD_KEY };
    await assert.rejects(
      () => plugin.provider.models({ id: "dtmaas", models: {} }, { auth: currentAuth }),
      (error) => {
        assert.equal(error.signIn, "expired");
        assert.match(error.message, /API Key 无效、被禁用或已失效/);
        assert.equal(error.message.includes(BAD_KEY), false);
        return true;
      },
    );
    const badResponse = await loader.fetch(`${server.base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "demo-chat", messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(badResponse.status, 401);
    assert.equal(badResponse.headers.get("x-magpie-sign-in"), "expired");
    assert.equal(badResponse.headers.get("content-type"), "application/json");
    const badBody = await badResponse.json();
    assert.equal(badBody.error.code, "invalid_api_key");
    assert.equal(badBody.error.message, "Invalid API key");

    // 6. /v1/models outage falls back to the OpenAI-compatible list.
    currentAuth = { ...currentAuth, key: LIVE_KEY };
    backend.state.modelsUnavailable = true;
    const fallback = await plugin.provider.models({ id: "dtmaas", models: {} }, { auth: currentAuth });
    assert.deepEqual(Object.keys(fallback), ["fallback-chat"]);
    assert.equal(fallback["fallback-chat"].name, "fallback-chat");
    assert.equal(fallback["fallback-chat"].api.url, `${server.base}/v1`);
    const fallbackCall = backend.requests.find((request) => request.path === "/compatible-mode/v1/models");
    assert.equal(fallbackCall.headers.authorization, `Bearer ${LIVE_KEY}`);
  } finally {
    await server.close();
  }
});
