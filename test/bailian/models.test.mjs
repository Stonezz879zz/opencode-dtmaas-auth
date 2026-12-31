import test from "node:test";
import assert from "node:assert/strict";

import {
  bailianModelsUrl,
  buildProviderModels,
  fetchBailianModels,
  fetchOpenAIModels,
  listModelsForAccount,
  normalizeBailianModel,
  normalizeOpenAIModel,
  openAIModelsUrl,
} from "../../src/vendors/bailian/models.mjs";
import { normalizeOptions } from "../../src/vendors/bailian/config.mjs";
import {
  API_BASE,
  CODING_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  dashScopeError,
  jsonResponse,
  makeAuth,
  makePlugin,
  openAIError,
} from "./helpers.mjs";

const PROBE_ITEM = {
  model: "qwen3.8-max",
  name: "通义千问3.8-Max",
  description: "Qwen3.8 Max",
  provider: "qwen",
  capabilities: ["TG", "Reasoning"],
  features: ["function-calling", "structured-outputs", "web-search"],
  prices: [{ range_name: "Default", prices: [{ type: "input_token", price: "2", price_unit: "每百万tokens", price_name: "输入" }] }],
  published_time: "2025-11-11 12:00:00",
  inference_metadata: { response_modality: ["Text"], request_modality: ["Text"] },
  model_info: { context_window: 131072, max_input_tokens: 130048, max_output_tokens: 16384, max_reasoning_tokens: null },
};

function liveFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    const call = {
      url: target.href,
      path: target.pathname,
      search: target.search,
      params: Object.fromEntries(target.searchParams.entries()),
      auth: headers.get("authorization"),
      headers,
    };
    calls.push(call);
    return handler(call, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const DEFAULT_OPTIONS = normalizeOptions({});

test("fetchBailianModels paginates official /api/v1/models with page_no/page_size/language", async () => {
  const fetchImpl = liveFetch((call) => {
    if (call.params.page_no === "1") {
      return jsonResponse({
        success: true,
        output: {
          total: 3,
          page_no: 1,
          page_size: 2,
          models: [PROBE_ITEM, { model: "qwen-plus", name: "Qwen-Plus", capabilities: ["TG"] }],
        },
      });
    }
    return jsonResponse({
      success: true,
      output: { total: 3, page_no: 2, page_size: 2, models: [{ model: "glm-5", name: "GLM-5", capabilities: ["TG"] }] },
    });
  });
  const models = await fetchBailianModels(TEST_KEY, "https://dashscope.aliyuncs.com", {
    fetchImpl,
    timeoutMs: 3000,
    pageSize: 2,
  });
  assert.equal(models.length, 3);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[0].url.startsWith("https://dashscope.aliyuncs.com/api/v1/models?"), true);
  assert.deepEqual(fetchImpl.calls[0].params, { page_no: "1", page_size: "2", language: "zh-CN" });
  assert.deepEqual(fetchImpl.calls[1].params, { page_no: "2", page_size: "2", language: "zh-CN" });
  assert.equal(fetchImpl.calls[0].auth, `Bearer ${TEST_KEY}`);
  assert.equal(fetchImpl.calls[0].headers.get("accept"), "application/json");
  assert.match(fetchImpl.calls[0].headers.get("user-agent"), /^magpie-bailian\//);
  assert.equal(
    bailianModelsUrl("https://example.com/", 3, 10),
    "https://example.com/api/v1/models?page_no=3&page_size=10&language=zh-CN",
  );
});

test("fetchBailianModels stops on a short page and classifies auth/format errors", async () => {
  let page = 0;
  const short = liveFetch(() => {
    page++;
    return jsonResponse({
      success: true,
      output: { total: 100, page_no: page, page_size: 50, models: [PROBE_ITEM] },
    });
  });
  const models = await fetchBailianModels(TEST_KEY, "https://dashscope.aliyuncs.com", { fetchImpl: short });
  assert.equal(models.length, 1);
  assert.equal(short.calls.length, 1);

  await assert.rejects(
    () =>
      fetchBailianModels(TEST_KEY, "https://dashscope.aliyuncs.com", {
        fetchImpl: async () => openAIError(401, "invalid_api_key", "Incorrect API key provided."),
      }),
    (error) => error.kind === "auth" && error.code === "invalid_api_key" && error.message.includes(TEST_KEY) === false,
  );

  await assert.rejects(
    () =>
      fetchBailianModels(TEST_PLAN_KEY, "https://dashscope.aliyuncs.com", {
        fetchImpl: async () => dashScopeError(401, "InvalidApiKey", "Invalid API-key provided."),
      }),
    (error) => error.kind === "auth" && error.code === "InvalidApiKey" && /阿里云百炼拒绝了请求/.test(error.message),
  );

  await assert.rejects(
    () =>
      fetchBailianModels(TEST_KEY, "https://dashscope.aliyuncs.com", {
        fetchImpl: async () => jsonResponse({ success: false, code: "InvalidApiKey", message: "bad key" }),
      }),
    (error) => error.kind === "auth" && error.code === "InvalidApiKey",
  );

  await assert.rejects(
    () =>
      fetchBailianModels(TEST_KEY, "https://dashscope.aliyuncs.com", {
        fetchImpl: async () => jsonResponse({ success: true, output: { total: 1 } }),
      }),
    (error) => error.kind === "format" && /output\.models/.test(error.message),
  );
});

test("fetchOpenAIModels reads /models lists used by Coding Plan and Token Plan hosts", async () => {
  const fetchImpl = liveFetch(() =>
    jsonResponse({
      object: "list",
      data: [
        { id: "kimi-k2.5", object: "model", created: 1781439068, ownedBy: "system" },
        { id: "qwen3.5-plus", object: "model", created: 1781447035, ownedBy: "system" },
      ],
    }),
  );
  const models = await fetchOpenAIModels(TEST_PLAN_KEY, CODING_BASE, { fetchImpl, timeoutMs: 3000 });
  assert.equal(models.length, 2);
  assert.equal(fetchImpl.calls[0].url, "https://coding.dashscope.aliyuncs.com/v1/models");
  assert.equal(fetchImpl.calls[0].auth, `Bearer ${TEST_PLAN_KEY}`);
  assert.equal(openAIModelsUrl(`${CODING_BASE}/`), `${CODING_BASE}/models`);

  await assert.rejects(
    () =>
      fetchOpenAIModels(TEST_PLAN_KEY, CODING_BASE, {
        fetchImpl: async () => openAIError(401, "invalid access token or token expired", "invalid access token"),
      }),
    (error) => error.kind === "auth" && /invalid access token/.test(error.code),
  );

  await assert.rejects(
    () => fetchOpenAIModels(TEST_KEY, API_BASE, { fetchImpl: async () => jsonResponse({ object: "list" }) }),
    (error) => error.kind === "format" && /data 数组/.test(error.message),
  );
});

test("normalizeBailianModel maps the official model_info, modalities, features and capabilities", () => {
  const model = normalizeBailianModel(PROBE_ITEM, { baseURL: API_BASE, options: DEFAULT_OPTIONS });
  assert.equal(model.id, "qwen3.8-max");
  assert.equal(model.name, "通义千问3.8-Max");
  assert.deepEqual(model.limit, { context: 131072, output: 16384 });
  assert.equal(model.reasoning, true);
  assert.equal(model.tool_call, true);
  assert.equal(model.structured_output, true);
  assert.equal(model.attachment, false);
  assert.deepEqual(model.modalities, { input: ["text"], output: ["text"] });
  assert.equal(model.release_date, "2025-11-11");
  assert.deepEqual(model.api, { id: "qwen3.8-max", url: API_BASE, npm: "@ai-sdk/openai-compatible" });
  assert.equal("tag" in model, false);
  assert.deepEqual(model.cost, {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    cache: { read: 0, write: 0 },
  });

  const vision = normalizeBailianModel(
    {
      model: "qwen3.7-plus",
      name: "Qwen3.7-Plus",
      capabilities: ["TG", "VU", "Reasoning"],
      features: ["function-calling", "structured-outputs"],
      inference_metadata: { request_modality: ["Text", "Image", "Video"], response_modality: ["Text"] },
      model_info: { context_window: 1_000_000, max_output_tokens: 65_536 },
    },
    { baseURL: CODING_BASE, options: DEFAULT_OPTIONS, tag: "Coding Plan" },
  );
  assert.equal(vision.name, "Qwen3.7-Plus");
  assert.deepEqual(vision.limit, { context: 1_000_000, output: 65_536 });
  assert.deepEqual(vision.modalities.input, ["text", "image", "video"]);
  assert.equal(vision.attachment, true);
  assert.equal(vision.reasoning, true);
  assert.equal(vision.tag, "Coding Plan");
  assert.deepEqual(vision.capabilities.input, { text: true, image: true, audio: false, video: true, pdf: false });

  // Features array present but lacks function-calling / structured-outputs -> false; capabilities lacking Reasoning -> spec fallback.
  const plain = normalizeBailianModel(
    {
      model: "qwen-turbo",
      name: "Qwen-Turbo",
      capabilities: ["TG"],
      features: [],
      inference_metadata: { request_modality: ["Text"] },
      model_info: {},
    },
    { baseURL: API_BASE, options: DEFAULT_OPTIONS },
  );
  assert.equal(plain.tool_call, true, "empty features falls back to static spec");
  assert.equal(plain.structured_output, false);
  assert.equal(plain.reasoning, false);
  assert.deepEqual(plain.limit, { context: 128_000, output: 8_192 });

  const noFeatures = normalizeBailianModel(
    { model: "qwen3.8-max", capabilities: ["TG"], features: [], model_info: { context_window: 131072 } },
    { baseURL: API_BASE, options: DEFAULT_OPTIONS },
  );
  assert.equal(noFeatures.tool_call, true);
  assert.equal(noFeatures.structured_output, true);

  const limited = normalizeBailianModel(
    { model: "future-model", name: "Future", capabilities: ["TG"], features: ["function-calling"], model_info: {} },
    { baseURL: API_BASE, options: DEFAULT_OPTIONS },
  );
  assert.equal(limited.name, "Future");
  assert.equal(limited.tool_call, true);
  assert.equal(limited.structured_output, false);
  assert.equal(limited.reasoning, false);
  assert.equal(normalizeBailianModel({}, { baseURL: API_BASE, options: DEFAULT_OPTIONS }), null);
});

test("normalizeBailianModel filters image/video/audio/embedding models unless include_non_chat is enabled", () => {
  assert.equal(
    normalizeBailianModel({ model: "wan2.6-t2i", name: "Wan", capabilities: ["IG"], provider: "wan", model_info: {} }, { baseURL: API_BASE, options: DEFAULT_OPTIONS }),
    null,
  );
  assert.equal(
    normalizeBailianModel({ model: "qwen-image-3.0", name: "Qwen Image", capabilities: ["IG"], provider: "qwen", model_info: {} }, { baseURL: API_BASE, options: DEFAULT_OPTIONS }),
    null,
  );
  assert.equal(
    normalizeBailianModel({ model: "qwen3-tts-flash", name: "TTS", capabilities: ["TTS"], provider: "qwen", model_info: {} }, { baseURL: API_BASE, options: DEFAULT_OPTIONS }),
    null,
  );
  assert.equal(
    normalizeBailianModel({ model: "text-embedding-v4", name: "Embedding", capabilities: ["TR"], provider: "qwen", model_info: {} }, { baseURL: API_BASE, options: DEFAULT_OPTIONS }),
    null,
  );
  // Unknown capabilities/model ids are kept conservatively.
  assert.equal(
    normalizeBailianModel({ model: "mystery-chat", name: "Mystery", model_info: {} }, { baseURL: API_BASE, options: DEFAULT_OPTIONS }).id,
    "mystery-chat",
  );

  const withNonChat = { ...DEFAULT_OPTIONS, includeNonChat: true };
  const image = normalizeBailianModel(
    { model: "qwen-image-3.0", name: "Qwen Image", capabilities: ["IG"], provider: "qwen", model_info: {} },
    { baseURL: API_BASE, options: withNonChat },
  );
  assert.equal(image.id, "qwen-image-3.0");
  assert.equal(image.attachment, false);
});

test("normalizeOpenAIModel enriches Coding Plan models from the static catalog", () => {
  const qwen = normalizeOpenAIModel(
    { id: "qwen3.7-plus", object: "model", created: 1781449225 },
    { baseURL: CODING_BASE, options: DEFAULT_OPTIONS, tag: "Coding Plan" },
  );
  assert.equal(qwen.name, "Qwen3.7-Plus");
  assert.deepEqual(qwen.limit, { context: 1_000_000, output: 8_192 });
  assert.equal(qwen.reasoning, true);
  assert.equal(qwen.attachment, true);
  assert.equal(qwen.structured_output, true);
  assert.equal(qwen.tag, "Coding Plan");
  assert.equal(qwen.release_date, "2026-06-14");
  assert.deepEqual(qwen.modalities.input, ["text", "image"]);

  const kimi = normalizeOpenAIModel(
    { id: "kimi-k2.5", created: 1781439068 },
    { baseURL: CODING_BASE, options: DEFAULT_OPTIONS, tag: "Coding Plan" },
  );
  assert.equal(kimi.name, "Kimi K2.5");
  assert.equal(kimi.limit.context, 256_000);
  assert.equal(kimi.attachment, true);

  const minimax = normalizeOpenAIModel(
    { id: "MiniMax-M2.5", created: 1773633333 },
    { baseURL: CODING_BASE, options: DEFAULT_OPTIONS, tag: "Coding Plan" },
  );
  assert.equal(minimax.name, "MiniMax-M2.5");
  assert.equal(minimax.reasoning, true);

  const unknown = normalizeOpenAIModel(
    { id: "coding-future", object: "model" },
    { baseURL: CODING_BASE, options: DEFAULT_OPTIONS },
  );
  assert.equal(unknown.name, "coding-future");
  assert.deepEqual(unknown.limit, { context: 128_000, output: 8_192 });
  assert.equal(unknown.reasoning, false);
  assert.equal(normalizeOpenAIModel({}, { baseURL: CODING_BASE, options: DEFAULT_OPTIONS }), null);
});

test("buildProviderModels normalizes, dedupes and ignores invalid entries", () => {
  const models = buildProviderModels(
    [PROBE_ITEM, { ...PROBE_ITEM, name: "dup" }, { model: "glm-5", name: "GLM-5", capabilities: ["TG"] }, null, {}, { model: "" }],
    { mode: "bailian", baseURL: API_BASE, options: DEFAULT_OPTIONS },
  );
  assert.deepEqual(Object.keys(models).sort(), ["glm-5", "qwen3.8-max"]);
  assert.equal(models["qwen3.8-max"].name, "通义千问3.8-Max");

  const openai = buildProviderModels(
    [{ id: "kimi-k2.5" }, { id: "KIMI-K2.5" }, { id: "qwen3.7-plus" }],
    { mode: "openai", baseURL: CODING_BASE, options: DEFAULT_OPTIONS, tag: "Coding Plan" },
  );
  assert.deepEqual(Object.keys(openai), ["kimi-k2.5", "qwen3.7-plus"]);
});

test("listModelsForAccount picks the official list for compatible-mode bases and falls back to /models", async () => {
  const official = liveFetch((call) => {
    if (call.path === "/api/v1/models") {
      return jsonResponse({ success: true, output: { total: 1, page_no: 1, page_size: 50, models: [PROBE_ITEM] } });
    }
    throw new Error(`unexpected ${call.url}`);
  });
  const result = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    options: DEFAULT_OPTIONS,
    fetchImpl: official,
    timeoutMs: 3000,
  });
  assert.equal(result.source, "bailian");
  assert.equal(result.accessibleCount, 1);
  assert.deepEqual(Object.keys(result.models), ["qwen3.8-max"]);
  assert.equal(result.models["qwen3.8-max"].api.url, API_BASE);

  const fallback = liveFetch((call) => {
    if (call.path === "/api/v1/models") return jsonResponse({}, 503);
    if (call.path === "/compatible-mode/v1/models") {
      return jsonResponse({ object: "list", data: [{ id: "qwen-plus", name: "qwen-plus" }] });
    }
    throw new Error(`unexpected ${call.path}`);
  });
  const fb = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    options: DEFAULT_OPTIONS,
    fetchImpl: fallback,
    timeoutMs: 3000,
  });
  assert.equal(fb.source, "openai");
  assert.deepEqual(Object.keys(fb.models), ["qwen-plus"]);
  assert.equal(fallback.calls.filter((call) => call.path === "/api/v1/models").length, 1);

  const authFail = liveFetch((call) => {
    if (call.path === "/api/v1/models") return openAIError(401, "invalid_api_key", "Incorrect API key provided.");
    throw new Error("should not fall back after an auth failure");
  });
  await assert.rejects(
    () =>
      listModelsForAccount(TEST_KEY, {
        baseURL: API_BASE,
        options: DEFAULT_OPTIONS,
        fetchImpl: authFail,
        timeoutMs: 3000,
      }),
    (error) => error.kind === "auth",
  );
  assert.equal(authFail.calls.length, 1);
});

test("listModelsForAccount uses /models for coding-style bases, tags models and falls back to /api/v1/models", async () => {
  const coding = liveFetch((call) => {
    if (call.path === "/v1/models") {
      return jsonResponse({
        object: "list",
        data: [
          { id: "qwen3.7-plus", created: 1781449225 },
          { id: "glm-5", created: 1781449043 },
        ],
      });
    }
    throw new Error(`unexpected ${call.url}`);
  });
  const result = await listModelsForAccount(TEST_PLAN_KEY, {
    baseURL: CODING_BASE,
    options: DEFAULT_OPTIONS,
    fetchImpl: coding,
    timeoutMs: 3000,
  });
  assert.equal(result.source, "openai");
  assert.deepEqual(Object.keys(result.models).sort(), ["glm-5", "qwen3.7-plus"]);
  assert.equal(result.models["qwen3.7-plus"].tag, "Coding Plan");
  assert.equal(result.models["qwen3.7-plus"].api.url, CODING_BASE);

  const fallback = liveFetch((call) => {
    if (call.path === "/v1/models") return openAIError(404, "NotFound", "not found");
    if (call.path === "/api/v1/models") {
      return jsonResponse({ success: true, output: { total: 1, page_no: 1, page_size: 50, models: [PROBE_ITEM] } });
    }
    throw new Error(`unexpected ${call.path}`);
  });
  const fb = await listModelsForAccount(TEST_KEY, {
    baseURL: "https://proxy.example.com/v1",
    options: DEFAULT_OPTIONS,
    fetchImpl: fallback,
    timeoutMs: 3000,
  });
  assert.equal(fb.source, "bailian");
  assert.equal(fallback.calls[0].url, "https://proxy.example.com/v1/models");
  assert.equal(fallback.calls[1].url.startsWith("https://proxy.example.com/api/v1/models?"), true);

  await assert.rejects(
    () =>
      listModelsForAccount(TEST_KEY, {
        baseURL: "https://proxy.example.com/v1",
        options: DEFAULT_OPTIONS,
        fetchImpl: async () => jsonResponse({}, 503),
        timeoutMs: 3000,
      }),
    /阿里云百炼模型列表获取失败/,
  );
});

test("provider.models lists live models, marks invalid keys expired and falls back on upstream failures", async () => {
  let mode = "ok";
  const fetchImpl = liveFetch((call) => {
    if (mode === "401") return openAIError(401, "invalid_api_key", "Incorrect API key provided.");
    if (mode === "503") return jsonResponse({}, 503);
    return jsonResponse({
      success: true,
      output: {
        total: 3,
        page_no: 1,
        page_size: 50,
        models: [
          PROBE_ITEM,
          { model: "qwen-image-3.0", name: "Qwen Image", capabilities: ["IG"], provider: "qwen", model_info: {} },
          { model: "kimi-k2.5", name: "Kimi K2.5", capabilities: ["TG", "VU", "Reasoning"], features: ["function-calling"], model_info: { context_window: 256000, max_output_tokens: 65536 } },
        ],
      },
    });
  });
  const toggles = { include_non_chat: false };
  const input = { magpie: { option: (id, key) => (id === "bailian" && key in toggles ? toggles[key] : undefined) } };
  const plugin = await makePlugin(fetchImpl, {}, input);
  const auth = makeAuth();

  const models = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(models).sort(), ["kimi-k2.5", "qwen3.8-max"]);
  assert.equal(models["qwen3.8-max"].name, "通义千问3.8-Max");
  assert.deepEqual(models["qwen3.8-max"].limit, { context: 131072, output: 16384 });
  assert.equal(models["kimi-k2.5"].attachment, true);
  assert.equal(models["kimi-k2.5"].limit.context, 256000);
  assert.equal(fetchImpl.calls[0].url.startsWith("https://dashscope.aliyuncs.com/api/v1/models?"), true);

  toggles.include_non_chat = true;
  const withNonChat = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(withNonChat).sort(), ["kimi-k2.5", "qwen-image-3.0", "qwen3.8-max"]);

  mode = "401";
  await assert.rejects(
    () => plugin.provider.models({ models: {} }, { auth }),
    (error) => {
      assert.equal(error.signIn, "expired");
      assert.match(error.message, /阿里云百炼 API Key 无效、被禁用或与当前地域\/站点不匹配/);
      assert.equal(error.message.includes(TEST_KEY), false);
      return true;
    },
  );

  mode = "503";
  const previous = { "old-model": { id: "old-model", name: "Old" } };
  const fallback = await plugin.provider.models({ models: previous }, { auth });
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /阿里云百炼模型列表获取失败/);
  assert.equal(fallback["old-model"], previous["old-model"]);
});

test("provider.models uses the Coding Plan host and tags models", async () => {
  const fetchImpl = liveFetch((call) => {
    assert.equal(call.path, "/v1/models");
    return jsonResponse({
      object: "list",
      data: [
        { id: "kimi-k2.5", created: 1781439068 },
        { id: "qwen3.5-plus", created: 1781447035 },
        { id: "glm-5", created: 1781449043 },
        { id: "MiniMax-M2.5", created: 1773633333 },
        { id: "qwen3.6-plus", created: 1781449033 },
        { id: "qwen3.7-plus", created: 1781449225 },
      ],
    });
  });
  const plugin = await makePlugin(fetchImpl);
  const planAuth = makeAuth({ key: TEST_PLAN_KEY });
  const models = await plugin.provider.models({ models: {} }, { auth: planAuth });
  assert.deepEqual(Object.keys(models).sort(), [
    "MiniMax-M2.5",
    "glm-5",
    "kimi-k2.5",
    "qwen3.5-plus",
    "qwen3.6-plus",
    "qwen3.7-plus",
  ]);
  assert.equal(models["qwen3.7-plus"].tag, "Coding Plan");
  assert.equal(models["qwen3.7-plus"].name, "Qwen3.7-Plus");
  assert.equal(models["qwen3.7-plus"].api.url, CODING_BASE);
  assert.equal(fetchImpl.calls[0].auth, `Bearer ${TEST_PLAN_KEY}`);
});

test("阿里云百炼过滤 OCR 与决策模型等非对话模型", () => {
  for (const id of ["decision-model", "qwen3.5-ocr", "qwen-vl-ocr", "qwen-vl-ocr-2025-11-20"]) {
    const model = normalizeBailianModel(
      { model: id, name: id, capabilities: ["VU"], features: [], provider: "qwen-domain-model" },
      { baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", options: {} },
    );
    assert.equal(model, null, `${id} should be filtered`);
  }
  const chat = normalizeBailianModel(
    { model: "qwen4-max", name: "Qwen4-Max", capabilities: ["TG", "VU"], features: ["function-calling"] },
    { baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", options: {} },
  );
  assert.ok(chat);
  assert.equal(chat.tool_call, true);
});
