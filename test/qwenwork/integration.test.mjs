import assert from "node:assert/strict";
import test from "node:test";
import { QwenworkIntlPlugin, QwenworkPlugin } from "../../index.mjs";
import { CN, INTL, makeAuth, startFakeGateway } from "./helpers.mjs";

function parseSse(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)));
}

test("end-to-end streaming chat, live models and usage for both sites", async () => {
  const fake = await startFakeGateway();
  try {
    const cnAuth = makeAuth("cn-token-live", CN, "machine-cn");
    const intlAuth = makeAuth("intl-token-live", INTL, "machine-intl");
    const cnPlugin = await QwenworkPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const intlPlugin = await QwenworkIntlPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });

    const cnModels = await cnPlugin.provider.models({}, { auth: cnAuth });
    const intlModels = await intlPlugin.provider.models({}, { auth: intlAuth });
    assert.deepEqual(Object.keys(cnModels), ["qwen4-max", "qwen3.8-flash", "minimax-m4", "flash", "pro"]);
    assert.deepEqual(Object.keys(intlModels), [
      "qwen4-max",
      "qwen3.8-max",
      "qwen3.8-flash",
      "minimax-m4",
      "deepseek-flash",
      "glm-5.3",
      "pro",
      "flash",
    ]);
    assert.equal(cnModels.pro.api.url, fake.baseURL + "/v1");
    assert.equal(intlModels["qwen3.8-flash"].name, "Qwen3.8-Flash");
    assert.equal(intlModels["qwen3.8-flash"].attachment, true);
    assert.equal(intlModels["minimax-m4"].attachment, false);
    assert.equal(intlModels["minimax-m4"].limit.context, 500_000);
    assert.equal(intlModels["glm-5.3"].name, "GLM-5.3");
    assert.equal(intlModels.pro.name, "高级");

    const chatModesReq = fake.state.requests.find((r) => r.path === "/api/desktop/chat-modes");
    assert.ok(chatModesReq);
    assert.match(chatModesReq.headers.authorization, /^Bearer /);
    assert.ok(!chatModesReq.headers.authorization.includes("COSY."));
    assert.equal(chatModesReq.headers["x-qwenwork-version"], CN.appVersion);

    const cnUsage = await cnPlugin.auth.usage(() => Promise.resolve(cnAuth));
    const intlUsage = await intlPlugin.auth.usage(() => Promise.resolve(intlAuth));
    assert.equal(cnUsage.plan, "Pro");
    assert.equal(cnUsage.windows[0].amount, 200);
    assert.equal(intlUsage.windows[0].used, 20);

    const cnLoader = await cnPlugin.auth.loader(() => Promise.resolve(cnAuth));
    const res = await cnLoader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "qwenwork/flash",
        messages: [{ role: "user", content: "你好" }],
        stream: true,
      }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    const chunks = parseSse(await res.text());
    assert.ok(chunks.some((c) => c.choices?.[0]?.delta?.content === "你好"));
    assert.ok(chunks.some((c) => c.usage?.total_tokens === 12));
    assert.equal(chunks[chunks.length - 1].choices[0].finish_reason, "stop");

    const inferReq = fake.state.requests.find((r) => r.path === "/algo/api/v2/service/pro/sse/agent_chat_generation");
    assert.ok(inferReq);
    assert.equal(inferReq.headers["x-model-key"], "flash");
    assert.match(inferReq.headers.authorization, /^Bearer COSY\./);
    assert.equal(inferReq.headers["cosy-version"], CN.cosyVersion);
  } finally {
    await fake.close();
  }
});

test("international usage prefers wallet buckets over the clamped account-context quota", async () => {
  const fake = await startFakeGateway({
    accountContext: ({ send }) =>
      send(200, {
        data: { plan: { name: "Free" }, quota: { total: null, used: null, remaining: 0, exceeded: true } },
      }),
    wallets: ({ send }) =>
      send(200, {
        data: {
          daily_credits: { total_balance: 200 },
          monthly_credits: { total_balance: 0 },
          longterm_credits: { total_balance: 500.1234 },
        },
      }),
  });
  try {
    const auth = makeAuth("intl-token-wallets", INTL, "machine-intl");
    const plugin = await QwenworkIntlPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const usage = await plugin.auth.usage(() => Promise.resolve(auth));
    assert.equal(usage.plan, "Free");
    assert.equal(usage.windows[0].name, "积分余额");
    assert.equal(usage.windows[0].display, "积分余额 700.1234 积分（每日 200 · 每月 0 · 长期 500.1234）");
    assert.equal(usage.windows[0].balance, 700.1234);
    assert.equal(usage.windows[0].balanceText, "700.1234");
    assert.equal(usage.windows[0].display.includes("服务端未上报总量"), false);
    assert.equal(fake.state.requests.filter((r) => r.path === "/api/v1/adapter/user/wallets").length, 1);
    assert.equal(fake.state.requests.filter((r) => r.path === "/api/v1/adapter/user/account-context").length, 1);
  } finally {
    await fake.close();
  }
});

test("international usage falls back to account-context when wallets are missing", async () => {
  const fake = await startFakeGateway();
  try {
    const auth = makeAuth("intl-token-no-wallets", INTL, "machine-intl");
    const plugin = await QwenworkIntlPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const usage = await plugin.auth.usage(() => Promise.resolve(auth));
    assert.equal(usage.windows[0].amount, 200);
    assert.equal(usage.windows[0].display, "已用 200 / 1000 积分");
  } finally {
    await fake.close();
  }
});

test("non-stream chat aggregates the upstream SSE into one completion", async () => {
  const fake = await startFakeGateway();
  try {
    const auth = makeAuth("cn-token-nonstream", CN, "machine-cn");
    const plugin = await QwenworkPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const loader = await plugin.auth.loader(() => Promise.resolve(auth));
    const res = await loader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "pro", messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.object, "chat.completion");
    assert.equal(json.choices[0].message.content, "你好");
    assert.equal(json.choices[0].finish_reason, "stop");
    assert.equal(json.usage.total_tokens, 12);
  } finally {
    await fake.close();
  }
});

test("tool calls survive the COSY envelope with normalized indices", async () => {
  const frames = [
    { statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":' } }] }, finish_reason: null }] }) },
    { statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"杭州"}' } }] }, finish_reason: null }] }) },
    { statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_2", type: "function", function: { name: "get_time", arguments: '{}' } }] }, finish_reason: "tool_calls" }] }) },
  ];
  const fake = await startFakeGateway({
    infer({ res }) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    },
  });
  try {
    const auth = makeAuth("cn-token-tools", CN, "machine-cn");
    const plugin = await QwenworkPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const loader = await plugin.auth.loader(() => Promise.resolve(auth));
    const res = await loader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "pro", messages: [{ role: "user", content: "天气" }], stream: false }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    const calls = json.choices[0].message.tool_calls;
    assert.equal(calls.length, 2);
    assert.equal(calls[0].index, 0);
    assert.equal(calls[0].function.name, "get_weather");
    assert.equal(calls[0].function.arguments, '{"city":"杭州"}');
    assert.equal(calls[1].index, 1);
    assert.equal(calls[1].function.name, "get_time");
    assert.equal(json.choices[0].finish_reason, "tool_calls");
  } finally {
    await fake.close();
  }
});

test("upstream 401 marks sign-in expired and keeps the original message", async () => {
  const fake = await startFakeGateway({
    infer({ send }) {
      send(401, { message: "Login expired" });
    },
  });
  try {
    const auth = makeAuth("cn-token-bad", CN, "machine-cn");
    const plugin = await QwenworkPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const loader = await plugin.auth.loader(() => Promise.resolve(auth));
    const res = await loader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "pro", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("x-magpie-sign-in"), "expired");
    assert.match((await res.text()).toLowerCase(), /login expired/);
  } finally {
    await fake.close();
  }
});
