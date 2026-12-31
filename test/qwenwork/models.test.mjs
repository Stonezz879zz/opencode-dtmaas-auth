import assert from "node:assert/strict";
import test from "node:test";
import {
  buildProviderModels,
  builtinModelCatalog,
  fetchCatalog,
  parseCatalog,
  parseChatModes,
} from "../../src/vendors/qwenwork/catalog.mjs";
import { buildInferBody, normalizeModelKey } from "../../src/vendors/qwenwork/body.mjs";
import { parseWallets, usageError, windowsFromContext } from "../../src/vendors/qwenwork/quota.mjs";
import { parseFrame, parseRawUsage } from "../../src/vendors/qwenwork/stream.mjs";
import { CN, INTL, makeAuth } from "./helpers.mjs";

test("parseCatalog picks the first non-empty scene and normalizes fields", () => {
  const entries = parseCatalog({
    qwork: [
      { key: "pro", display_name: "高级", is_vl: true, price_factor: 1, context_config: { "1M": { token_count: 1_000_000 } } },
      { key: "pro", display_name: "重复", is_vl: true },
      { key: "flash", display_name: "标准", is_vl: false, max_input_tokens: 180_000, enable: false },
    ],
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].key, "pro");
  assert.equal(entries[0].vision, true);
  assert.equal(entries[0].context, 1_000_000);
  assert.equal(entries[0].output, 32_000);
  assert.equal(parseCatalog({ chat: [{ key: "c", enable: true }] })[0].key, "c");
  assert.deepEqual(parseCatalog({}), []);
});

test("parseChatModes keeps real models, filters unsupported entries and resolves duplicates", () => {
  const entries = parseChatModes(
    {
      schema_version: 2,
      catalog: [
        { key: "qwen3.8-flash", i18n: { display_name: { en: "Standard", zh: "标准" } }, is_default: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system" },
        { key: "qwen3.8-flash", i18n: { display_name: { en: "Qwen3.8-Flash", zh: "Qwen3.8-Flash" } }, frontier: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system", context_config: { "1M": { token_count: 1_000_000 } } },
        { key: "minimax-m4", i18n: { display_name: { en: "MiniMax-M4", zh: "MiniMax-M4" } }, frontier: true, is_vl: false, is_reasoning: true, price_factor: 0.72, max_input_tokens: 500_000, harness: "oc", source: "system" },
        { key: "gpt-6.1-sol", i18n: { display_name: { en: "Flagship", zh: "旗舰" } }, is_vl: true, harness: "cx", source: "system" },
        { key: "byok-custom", is_vl: true, frontier: true, harness: "oc", source: "byok" },
      ],
    },
    INTL,
  );
  assert.deepEqual(entries.map((entry) => entry.key), ["qwen3.8-flash", "minimax-m4"]);
  assert.equal(entries[0].name, "Qwen3.8-Flash");
  assert.equal(entries[0].context, 1_000_000);
  assert.equal(entries[0].rate, 0.1);
  assert.equal(entries[1].name, "MiniMax-M4");
  assert.equal(entries[1].vision, false);
  assert.equal(entries[1].reasoning, true);
  assert.equal(entries[1].context, 500_000);
  assert.deepEqual(parseChatModes({ catalog: [] }, CN), []);
});

test("builtin catalogs differ per site and produce full Magpie models", () => {
  const cn = builtinModelCatalog(CN, CN.gateway);
  const intl = builtinModelCatalog(INTL, INTL.gateway);
  assert.deepEqual(Object.keys(cn), ["pro", "flash", "frontier-1", "qwen3.8-max-preview"]);
  assert.deepEqual(Object.keys(intl), ["qwork-advanced", "qwork-auto", "qwork-ultimate"]);
  assert.equal(cn.flash.limit.context, 1_000_000);
  assert.equal(cn.flash.limit.output, 32_000);
  assert.equal(cn.flash.attachment, true);
  assert.equal(cn.flash.tool_call, true);
  assert.equal(cn.flash.api.url, CN.gateway + "/v1");
  assert.equal(intl["qwork-auto"].api.url, INTL.gateway + "/v1");

  const custom = buildProviderModels([{ key: "new-model", name: "New", vision: false, reasoning: true }], {
    gateway: CN.gateway,
    providerId: CN.provider,
  });
  assert.equal(custom["new-model"].attachment, false);
  assert.equal(custom["new-model"].reasoning, true);
  assert.deepEqual(custom["new-model"].modalities.input, ["text"]);
});

test("model key normalization and infer body mapping", () => {
  assert.equal(normalizeModelKey("qwenwork/flash", "qwenwork", "cn"), "flash");
  assert.equal(normalizeModelKey("qwen3.8-flash", "qwenwork", "cn"), "flash");
  assert.equal(normalizeModelKey("qwenwork-intl/qwork-auto", "qwenwork-intl", "intl"), "qwork-auto");
  assert.equal(normalizeModelKey("qwenwork/flash", "qwenwork-intl", "intl"), "qwenwork/flash");

  const body = JSON.parse(
    buildInferBody({
      body: {
        model: "flash",
        messages: [
          { role: "developer", content: "be helpful" },
          { role: "user", content: [{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
        ],
        tools: [{ type: "function", function: { name: "get_weather" } }],
        max_tokens: 500,
      },
      modelKey: "flash",
      siteId: "cn",
      spec: { vision: true },
      requestId: "req-fixed",
      sessionId: "sess-fixed",
    }),
  );
  assert.equal(body.request_id, "req-fixed");
  assert.equal(body.session_id, "sess-fixed");
  assert.equal(body.model_config.key, "flash");
  assert.equal(body.model_config.format, "openai");
  assert.equal(body.model_config.max_input_tokens, 1_000_000);
  assert.equal(body.business.product, "qoder_work");
  assert.equal(body.business.type, "agent");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.chat_context.text, "看图");
  assert.equal(body.chat_context.imageUrls.length, 1);
  assert.equal(body.tools.length, 1);
  assert.equal(body.parameters.max_tokens, 500);
  assert.equal(body.parameters.enable_thinking, true);

  const limited = JSON.parse(
    buildInferBody({
      body: { model: "qwen4-max", messages: [{ role: "user", content: "hi" }] },
      modelKey: "qwen4-max",
      siteId: "intl",
      spec: { vision: false, reasoning: true, apiFormat: "anthropic/messages", limit: { context: 500_000 } },
    }),
  );
  assert.equal(limited.model_config.format, "anthropic/messages");
  assert.equal(limited.model_config.is_vl, false);
  assert.equal(limited.model_config.max_input_tokens, 500_000);
  assert.equal(limited.parameters.context_length, 500_000);
});

test("fetchCatalog classifies auth failure", async () => {
  const auth = makeAuth("token", CN);
  await assert.rejects(
    fetchCatalog({
      credential: { token: auth.key, user: auth.metadata.user },
      gateway: "http://127.0.0.1:1",
      cosyVersion: CN.cosyVersion,
      machineId: "machine-1",
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
    }),
    (error) => error.kind === "auth",
  );
});

test("usage windows and stream frame parsing", () => {
  const result = windowsFromContext({ data: { plan: { name: "Pro" }, quota: { remaining: 800, total: 1000, used: 200 } } }, { site: CN });
  assert.equal(result.plan, "Pro");
  assert.equal(result.windows[0].name, "积分余额");
  assert.equal(result.windows[0].amount, 200);
  assert.equal(result.windows[0].limit, 1000);
  assert.equal(result.windows[0].used, 20);
  assert.equal(windowsFromContext({}, { site: INTL }).windows[0].amount, undefined);
  assert.equal(usageError("boom").signIn, "kept");

  // International wallets are authoritative: account-context clamps negative
  // balances to 0, and can report total/used as null for personal free plans.
  const intlWallets = {
    data: {
      daily_credits: { total_balance: 0 },
      monthly_credits: { total_balance: 0 },
      longterm_credits: { total_balance: -0.0021 },
    },
  };
  assert.deepEqual(parseWallets(intlWallets), {
    daily: 0,
    monthly: 0,
    longterm: -0.0021,
    balance: -0.0021,
    available: true,
  });
  const intl = windowsFromContext(
    { data: { plan: { name: "Free" }, quota: { total: null, used: null, remaining: 0, exceeded: true } } },
    { site: INTL, wallets: intlWallets },
  );
  assert.equal(intl.plan, "Free");
  assert.equal(intl.windows[0].display, "积分余额 0 积分（每日 0 · 每月 0 · 长期 0）");
  assert.equal(intl.windows[0].balance, 0);
  assert.equal(intl.windows[0].balanceText, "0");
  assert.equal(intl.windows[0].display.includes("服务端未上报总量"), false);
  assert.equal(intl.windows[0].amount, undefined);
  assert.equal(intl.windows[0].limit, undefined);

  const positive = windowsFromContext(
    { data: { plan: { name: "Personal" }, quota: { remaining: 0, total: null, used: null } } },
    {
      site: INTL,
      wallets: {
        data: {
          daily_credits: { total_balance: 200 },
          monthly_credits: { total_balance: 50 },
          longterm_credits: { total_balance: 500.1234 },
        },
      },
    },
  );
  assert.equal(positive.windows[0].display, "积分余额 750.1234 积分（每日 200 · 每月 50 · 长期 500.1234）");
  assert.equal(positive.windows[0].balance, 750.1234);
  assert.equal(positive.windows[0].balanceText, "750.1234");

  // Wallets unavailable (older deployments / 404) keeps the account-context fallback.
  const fallback = windowsFromContext(
    { data: { plan: { name: "Pro" }, quota: { remaining: 36.0568, total: null, used: null } } },
    { site: CN, wallets: null },
  );
  assert.equal(fallback.windows[0].display, "剩余 36.0568 积分");
  assert.equal(windowsFromContext({}, { site: INTL, wallets: null }).windows[0].amount, undefined);

  assert.equal(parseRawUsage({ data: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }).total_tokens, 7);
  const frame = parseFrame(JSON.stringify({ statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { content: "hi" } }] }) }));
  assert.equal(frame.kind, "chunk");
  assert.equal(frame.delta.content, "hi");
  const err = parseFrame(JSON.stringify({ statusCodeValue: 429, body: JSON.stringify({ message: "rate limited" }) }));
  assert.equal(err.kind, "error");
  assert.equal(err.error.status, 429);
});
