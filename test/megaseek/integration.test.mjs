import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

import { MegaseekPlugin } from "../../src/vendors/megaseek/index.mjs";
import { CHAT_MODEL } from "../../src/vendors/megaseek/constants.mjs";
import { readEntry } from "../../src/vendors/megaseek/ledger.mjs";
import { makeAuth, tempStateFile } from "./helpers.mjs";

const RESET_S = Math.floor(Date.UTC(2030, 0, 1, 0, 0, 0) / 1000);

async function startFakeMegaseek() {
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
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;

    const json = (status, payload, extra = {}) => {
      const data = JSON.stringify(payload);
      res.writeHead(status, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(data),
        ...extra,
      });
      res.end(data);
    };

    if (req.headers.authorization !== "Bearer good-key") {
      return json(401, {
        error: { message: "Incorrect API key provided.", type: "invalid_request_error", code: "invalid_api_key" },
      });
    }

    const quota = {
      "x-quota-limit": "100000000",
      "x-quota-used": "500",
      "x-quota-remaining": "99999500",
      "x-quota-reset": String(RESET_S),
    };

    if (req.method === "GET" && pathname === "/v1/models") {
      return json(200, {
        object: "list",
        data: [{ id: CHAT_MODEL, object: "model", created: 1, owned_by: "megaseek" }],
      });
    }

    if (req.method === "POST" && pathname === "/v1/chat/completions") {
      if (body?.max_tokens === 1 && !body?.stream) {
        return json(
          200,
          {
            id: "chatcmpl-seed",
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
            usage: { total_tokens: 12 },
          },
          quota,
        );
      }
      if (body?.messages?.[0]?.content === "spent") {
        return json(
          429,
          {
            error: {
              message: "daily allowance exhausted",
              type: "insufficient_quota",
              code: "insufficient_quota",
            },
          },
          quota,
        );
      }
      if (body?.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", ...quota });
        res.write('data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":"来自 MegaSeek"}}]}\n\n');
        res.write('data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n');
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      return json(
        200,
        {
          id: "chatcmpl-2",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
          usage: { total_tokens: 25 },
        },
        quota,
      );
    }

    return json(404, { error: { message: "not found" } });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  };
}

async function waitForEntry(stateFile, key, predicate, attempts = 30) {
  let entry = null;
  for (let i = 0; i < attempts && !entry; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const candidate = readEntry(stateFile, key);
    if (candidate && predicate(candidate)) entry = candidate;
  }
  return entry;
}

test("end-to-end: login, models, streaming chat, quota ledger and usage over a local MegaSeek server", async () => {
  const fake = await startFakeMegaseek();
  try {
    const stateFile = tempStateFile();
    const plugin = await MegaseekPlugin({}, { fetchImpl: fetch, stateFile, baseURL: fake.baseURL });

    const cfg = { provider: {} };
    await plugin.config(cfg);
    assert.equal(cfg.provider.megaseek.api, fake.baseURL);

    // Login validates the key against GET /v1/models.
    const bad = await plugin.auth.methods[0].authorize({ key: "bad-key" });
    assert.equal(bad.type, "failed");
    assert.match(bad.error, /无效|失效/);
    const good = await plugin.auth.methods[0].authorize({ key: "good-key" });
    assert.deepEqual(good, { type: "success", key: "good-key", metadata: { loginMethod: "api-key" } });

    // Model listing comes from the live /v1/models endpoint.
    const models = await plugin.provider.models({ models: {} }, { auth: makeAuth({ key: "good-key" }) });
    assert.deepEqual(Object.keys(models), [CHAT_MODEL]);
    assert.equal(models[CHAT_MODEL].limit.context, 200_000);
    assert.equal(models[CHAT_MODEL].api.url, fake.baseURL);

    // Gateway: streamed tool-capable chat, URL pinned, prefix stripped.
    const loader = await plugin.auth.loader(async () => makeAuth({ key: "good-key" }));
    const response = await loader.fetch("https://evil.example/v1/chat/completions?trace=local", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({
        model: "megaseek/deepseek-v4.1-flash",
        messages: [{ role: "user", content: "你好" }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const streamed = await response.text();
    assert.equal(streamed.includes("来自 MegaSeek"), true);
    assert.equal(streamed.includes("[DONE]"), true);

    const chatRequest = fake.requests.find((req) => req.method === "POST" && req.url === "/v1/chat/completions?trace=local");
    assert.ok(chatRequest);
    assert.equal(chatRequest.headers.authorization, "Bearer good-key");
    assert.equal(chatRequest.body.model, "deepseek-v4.1-flash");
    assert.equal(chatRequest.body.stream, true);

    // The stream's final usage (15) is added to x-quota-used (500).
    const entry = await waitForEntry(stateFile, "good-key", (item) => item.used === 515);
    assert.ok(entry, "expected the ledger to record x-quota-used + streamed usage.total_tokens");
    assert.equal(entry.limit, 100_000_000);
    assert.equal(entry.resetsAt, new Date(RESET_S * 1000).toISOString());

    const usage = await plugin.auth.usage(async () => makeAuth({ key: "good-key" }));
    assert.equal(usage.plan, "Free");
    assert.equal(usage.windows.length, 1);
    assert.equal(usage.windows[0].limit, 100_000_000);
    assert.equal(usage.windows[0].amount, 515);
    assert.equal(usage.windows[0].unit, "tokens");
    assert.equal(usage.windows[0].resetsAt, new Date(RESET_S * 1000).toISOString());

    // A 429 insufficient_quota gains a Retry-After up to x-quota-reset.
    const spent = await loader.fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "spent" }],
      }),
    });
    assert.equal(spent.status, 429);
    assert.equal(spent.headers.get("x-magpie-sign-in"), "kept");
    assert.ok(Number(spent.headers.get("retry-after")) > 0);
    assert.equal((await spent.json()).error.type, "insufficient_quota");

    // Invalid auth on model listing surfaces as a sign-in error.
    await assert.rejects(
      () => plugin.provider.models({ models: {} }, { auth: makeAuth({ key: "bad-key" }) }),
      (error) => {
        assert.equal(error.signIn, "expired");
        assert.match(error.message, /无效|失效/);
        return true;
      },
    );
  } finally {
    await fake.close();
  }
});

test("end-to-end: a fresh key seeds usage with one max_tokens=1 chat and does not repeat it", async () => {
  const fake = await startFakeMegaseek();
  try {
    const stateFile = tempStateFile();
    const plugin = await MegaseekPlugin({}, { fetchImpl: fetch, stateFile, baseURL: fake.baseURL });
    const auth = makeAuth({ key: "good-key" });

    const first = await plugin.auth.usage(async () => auth);
    assert.equal(first.plan, "Free");
    assert.equal(first.windows[0].amount, 512); // 500 from headers + 12 from seed usage
    assert.equal(first.windows[0].limit, 100_000_000);

    const seeds = fake.requests.filter((req) => req.method === "POST" && req.body?.max_tokens === 1);
    assert.equal(seeds.length, 1);
    assert.equal(seeds[0].body.model, CHAT_MODEL);
    assert.equal(seeds[0].body.stream, false);
    assert.deepEqual(seeds[0].body.messages, [{ role: "user", content: "hi" }]);

    const second = await plugin.auth.usage(async () => auth);
    assert.equal(second.windows[0].amount, 512);
    assert.equal(fake.requests.filter((req) => req.body?.max_tokens === 1).length, 1);
  } finally {
    await fake.close();
  }
});
