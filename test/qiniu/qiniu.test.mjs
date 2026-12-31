import test from "node:test";
import assert from "node:assert/strict";

import { QiniuPlugin, _qiniu } from "../../src/vendors/qiniu/index.mjs";
import { BASE, COST_URL, ID, MARKET_URL, NPM } from "../../src/vendors/qiniu/constants.mjs";

const KEY = "sk-abcdef1234567890";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth() {
  return { type: "api", key: KEY, metadata: {} };
}

test("registers qiniu provider and validates API key against billing", async () => {
  const calls = [];
  const plugin = await QiniuPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers) });
      if (String(url).startsWith(COST_URL)) return jsonResponse({ status: true, data: { api_keys: [] } });
      throw new Error(`unexpected ${url}`);
    },
  });
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "七牛云");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  const bad = await plugin.auth.methods[0].authorize({ key: "not-sk" });
  assert.equal(bad.type, "failed");
  const ok = await plugin.auth.methods[0].authorize({ key: KEY });
  assert.equal(ok.type, "success");
  assert.equal(ok.key, KEY);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${KEY}`);

  const rejected = await QiniuPlugin({}, { fetchImpl: async () => jsonResponse({}, 401) });
  const fail = await rejected.auth.methods[0].authorize({ key: KEY });
  assert.equal(fail.type, "failed");
});

test("models merge market metadata with gateway availability and keep chat models only", async () => {
  const seen = [];
  const fixed = await QiniuPlugin({}, {
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
      if (String(url) === MARKET_URL) {
        return jsonResponse({
          data: [
            { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", architecture: { output_modalities: ["text"], input_modalities: ["text", "image"], reasoning: { supported: true }, function_calling: { supported: true } }, support_api_protocols: ["openai"], model_constraints: { context_length: 200000, max_completion_tokens: 32000 } },
            { id: "kling/kling-video-4.0", architecture: { output_modalities: ["video"] }, support_api_protocols: ["openai"] },
            { id: "kimi/kimi-k2.5", architecture: { output_modalities: ["text"], input_modalities: ["text"] }, support_api_protocols: ["openai"] },
          ],
        });
      }
      return jsonResponse({ data: [{ id: "kimi/kimi-k2.5", service_status: "unavailable" }] });
    },
  });
  const models = await fixed.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["deepseek/deepseek-v4.1-flash"]);
  assert.equal(models["deepseek/deepseek-v4.1-flash"].limit.context, 200000);
  assert.equal(models["deepseek/deepseek-v4.1-flash"].capabilities.reasoning, true);
  assert.equal(models["deepseek/deepseek-v4.1-flash"].capabilities.attachment, true);
  assert.ok(seen.some((c) => c.url === `${BASE}/models` && c.auth === `Bearer ${KEY}`));
  assert.equal(_qiniu.isChatModel({ id: "x", architecture: { output_modalities: ["image"] } }), false);
});

test("usage reports monthly cost and usage units", async () => {
  const plugin = await QiniuPlugin({}, {
    fetchImpl: async () =>
      jsonResponse({
        status: true,
        data: {
          api_keys: [
            {
              api_key_id: 4242,
              total_fee: 12.34,
              models: [{ items: [{ usage: { unit: "tokens", count: 1000 } }, { usage: { unit: "tokens", count: 500 } }, { usage: { unit: "images", count: 3 } }] }],
            },
          ],
        },
      }),
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "七牛云 · Key ID 4242");
  assert.equal(usage.windows[0].name, "本月预估费用");
  assert.equal(usage.windows[0].display, "¥12.34");
  assert.equal(usage.windows[0].aside, true);
  assert.ok(usage.windows.some((w) => w.name === "本月用量（tokens）" && w.display === "1,500 tokens"));
  assert.ok(usage.windows.some((w) => w.name === "本月用量（images）"));

  const expired = await QiniuPlugin({}, { fetchImpl: async () => jsonResponse({}, 401) });
  const bad = await expired.auth.usage(async () => makeAuth());
  assert.equal(bad.signIn, "expired");
});

test("gateway pins URL, injects auth, strips prefix and maps errors", async () => {
  const calls = [];
  const plugin = await QiniuPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
      if (String(url).includes("fail")) return jsonResponse({ error: { message: "invalid api key" } }, 401);
      return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
    },
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, BASE);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "x=1" },
    body: JSON.stringify({ model: "qiniu/deepseek/deepseek-v4.1-flash", messages: [{ role: "developer", content: "s" }], max_completion_tokens: 32 }),
  });
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `${BASE}/chat/completions`);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${KEY}`);
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.model, "deepseek/deepseek-v4.1-flash");
  assert.equal(sent.messages[0].role, "system");
  assert.equal(sent.max_tokens, 32);

  const errPlugin = await QiniuPlugin({}, { fetchImpl: async () => jsonResponse({ error: { message: "invalid api key" } }, 401) });
  const errLoader = await errPlugin.auth.loader(async () => makeAuth());
  const errRes = await errLoader.fetch(`${errLoader.baseURL}/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(errRes.headers.get("x-magpie-sign-in"), "expired");
});

test("七牛云模型能力在 architecture 与 features 冲突时以 features 兜底", async () => {
  const { normalizeMarketModel } = await import("../../src/vendors/qiniu/models.mjs");
  const model = normalizeMarketModel({
    id: "openai/gpt-5-pro",
    name: "GPT-5-Pro",
    features: ["工具调用", "深度思考"],
    model_constraints: { context_length: 400000, max_completion_tokens: 128000 },
    architecture: {
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
      function_calling: { supported: false },
      reasoning: { supported: false },
    },
    support_api_protocols: ["openai"],
  });
  assert.equal(model.tool_call, true);
  assert.equal(model.reasoning, true);
  assert.equal(model.limit.context, 400000);
  assert.equal(model.attachment, true);
});
