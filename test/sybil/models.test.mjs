import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_CONTEXT_TOKENS,
  DEFAULT_OUTPUT_TOKENS,
} from "../../src/vendors/sybil/constants.mjs";
import {
  FEATURED_MODEL_IDS,
  MODEL_SPECS,
  displayNameOf,
  inferCapabilities,
  isKnownNonChat,
  lookupModelSpec,
} from "../../src/vendors/sybil/catalog.mjs";
import {
  buildProviderModels,
  builtinModelCatalog,
  fetchSybilModels,
  listModelsForAccount,
  modelListFromPayload,
  modelsUrl,
  normalizeSybilModel,
} from "../../src/vendors/sybil/models.mjs";
import { SybilError } from "../../src/vendors/sybil/http.mjs";
import { API_BASE, TEST_KEY, jsonResponse } from "./helpers.mjs";

test("normalizeSybilModel maps a featured model with limits, capabilities and free tag", () => {
  const model = normalizeSybilModel(
    {
      id: "zai-org/GLM-5.3-Flash",
      object: "model",
      created: 0,
      owned_by: "Z.ai",
      context_length: 262_144,
      native_preview: true,
      unbilled: true,
    },
    { baseURL: API_BASE },
  );
  assert.equal(model.id, "zai-org/GLM-5.3-Flash");
  assert.equal(model.name, "GLM 5.3 Flash");
  assert.deepEqual(model.limit, { context: 262_144, output: 32_768 });
  assert.equal(model.reasoning, true);
  assert.equal(model.tool_call, true);
  assert.equal(model.attachment, false);
  assert.equal(model.free, true);
  assert.equal(model.tag, "免费");
  assert.deepEqual(model.modalities, { input: ["text"], output: ["text"] });
  assert.deepEqual(model.capabilities.input, { text: true, image: false, audio: false, video: false, pdf: false });
  assert.deepEqual(model.cost, {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    cache: { read: 0, write: 0 },
  });
  assert.deepEqual(model.api, { id: "zai-org/GLM-5.3-Flash", url: API_BASE, npm: "@ai-sdk/openai-compatible" });
  assert.equal(model.status, "active");

  const vision = normalizeSybilModel(
    { id: "nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16", context_length: 1_048_576 },
    { baseURL: API_BASE },
  );
  assert.equal(vision.attachment, true);
  assert.equal(vision.reasoning, false);
  assert.deepEqual(vision.modalities.input, ["text", "image"]);
  assert.equal(vision.limit.context, 1_048_576);
  assert.equal("free" in vision, false);
});

test("unknown ids are kept with heuristic capabilities and live context limits", () => {
  const vision = normalizeSybilModel(
    { id: "acme/Vision-VL-9B", context_length: 8192 },
    { baseURL: API_BASE },
  );
  assert.equal(vision.id, "acme/Vision-VL-9B");
  assert.equal(vision.name, "Vision VL 9B");
  assert.equal(vision.attachment, true);
  assert.deepEqual(vision.modalities.input, ["text", "image"]);
  assert.equal(vision.reasoning, false);
  assert.equal(vision.tool_call, true);
  assert.equal(vision.limit.context, 8192);
  assert.equal(vision.limit.output, 8192);

  const reasoning = normalizeSybilModel({ id: "acme/Qwen3-Thinking-7B" }, { baseURL: API_BASE });
  assert.equal(reasoning.reasoning, true);
  assert.equal(reasoning.limit.context, DEFAULT_CONTEXT_TOKENS);
  assert.equal(reasoning.limit.output, DEFAULT_OUTPUT_TOKENS);

  assert.equal(normalizeSybilModel({}, { baseURL: API_BASE }), null);
  assert.equal(normalizeSybilModel(null, { baseURL: API_BASE }), null);
  assert.equal(displayNameOf("deepseek-ai/DeepSeek-V4.1-Flash-1214"), "DeepSeek V4.1 Flash 1214");
  assert.equal(lookupModelSpec("ZAI-ORG/GLM-5.3-FLASH").name, "GLM 5.3 Flash");
  assert.equal(inferCapabilities("acme/dots.ocr").tool, false);
});

test("non-chat models are filtered unless includeNonChat is set, and duplicates collapse", () => {
  const items = [
    { id: "Qwen/Qwen3-8B", context_length: 40_960 },
    { id: "qwen/qwen3-8b", context_length: 40_960 },
    {
      id: "Tongyi-MAI/Z-Image-Turbo",
      modality: "image",
      availability: "coming_soon",
      endpoints: ["/v1/images/generations"],
      pricing: { unit: "image", creditsPerUnit: 410000 },
    },
    {
      id: "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
      modality: "video",
      availability: "coming_soon",
      endpoints: ["/v1/videos"],
    },
    { id: "acme/next-chat", availability: "coming_soon" },
    { id: "acme/text-embedding-3" },
  ];
  assert.equal(isKnownNonChat(items[0]), false);
  assert.equal(isKnownNonChat(items[2]), true);
  assert.equal(isKnownNonChat(items[3]), true);
  assert.equal(isKnownNonChat(items[4]), true);
  assert.equal(isKnownNonChat(items[5]), true);

  const built = buildProviderModels(items, { baseURL: API_BASE });
  assert.deepEqual(Object.keys(built), ["Qwen/Qwen3-8B"]);

  const all = buildProviderModels(items, { baseURL: API_BASE, includeNonChat: true });
  assert.deepEqual(Object.keys(all).sort(), [
    "Qwen/Qwen3-8B",
    "Tongyi-MAI/Z-Image-Turbo",
    "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
    "acme/next-chat",
    "acme/text-embedding-3",
  ]);
});

test("builtinModelCatalog holds the featured models and modelListFromPayload reads data arrays", () => {
  const catalog = builtinModelCatalog(API_BASE);
  assert.deepEqual(Object.keys(catalog), [...FEATURED_MODEL_IDS]);
  assert.equal(Object.keys(catalog).length, 8);
  assert.equal(MODEL_SPECS.size, 8);
  assert.equal(catalog["Qwen/Qwen3-8B"].limit.context, 40_960);
  assert.equal(catalog["Qwen/Qwen3-8B"].api.url, API_BASE);
  assert.equal(catalog["MiniMaxAI/MiniMax-M3.1-Flash"].limit.context, 524_288);

  assert.deepEqual(modelListFromPayload({ data: [{ id: "a" }] }), [{ id: "a" }]);
  assert.deepEqual(modelListFromPayload({ models: [{ id: "b" }] }), [{ id: "b" }]);
  assert.deepEqual(modelListFromPayload([{ id: "c" }]), [{ id: "c" }]);
  assert.equal(modelListFromPayload({}), null);
});

test("fetchSybilModels sends Bearer + user-agent and surfaces auth errors", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), auth: headers.get("authorization"), ua: headers.get("user-agent") });
    return jsonResponse({
      object: "list",
      data: [
        { id: "Qwen/Qwen3-8B", object: "model", owned_by: "Qwen", context_length: 40_960 },
        { id: "Tongyi-MAI/Z-Image-Turbo", modality: "image", availability: "coming_soon" },
      ],
    });
  };
  const items = await fetchSybilModels(TEST_KEY, API_BASE, { fetchImpl, timeoutMs: 3000 });
  assert.equal(items.length, 2);
  assert.equal(modelsUrl(`${API_BASE}/`), `${API_BASE}/models`);
  assert.equal(calls[0].url, `${API_BASE}/models`);
  assert.equal(calls[0].auth, `Bearer ${TEST_KEY}`);
  assert.match(calls[0].ua, /^magpie-sybil\//);

  const listed = await listModelsForAccount(TEST_KEY, { baseURL: API_BASE, fetchImpl, timeoutMs: 3000 });
  assert.deepEqual(Object.keys(listed.models), ["Qwen/Qwen3-8B"]);
  assert.equal(listed.accessibleCount, 2);

  const empty = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    fetchImpl: async () => jsonResponse({ object: "list", data: [] }),
  });
  assert.deepEqual(Object.keys(empty.models), [...FEATURED_MODEL_IDS]);

  const bad = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    fetchImpl: async () =>
      jsonResponse(
        {
          error: {
            code: 401,
            message: "Provide a valid Sybil API key or sign in to Hub.",
            metadata: { error_type: "authentication", reason: "invalid_api_key" },
          },
        },
        401,
      ),
  }).catch((error) => error);
  assert.ok(bad instanceof SybilError);
  assert.equal(bad.kind, "auth");
  assert.equal(bad.message.includes(TEST_KEY), false);

  const malformed = await fetchSybilModels(TEST_KEY, API_BASE, {
    fetchImpl: async () => jsonResponse({ object: "list" }),
  }).catch((error) => error);
  assert.ok(malformed instanceof SybilError);
  assert.equal(malformed.kind, "format");
});
