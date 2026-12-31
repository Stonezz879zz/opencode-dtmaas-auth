import test from "node:test";
import assert from "node:assert/strict";

import {
  buildProviderModels,
  cloudModelMap,
  fetchApiModels,
  listModelsForAccount,
  modelsUrl,
  normalizeModel,
} from "../../src/vendors/tokenhub/models.mjs";
import { normalizeOptions } from "../../src/vendors/tokenhub/config.mjs";
import {
  API_BASE,
  PLAN_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  cloudEnvelope,
  jsonResponse,
  makeAuth,
  makePlugin,
  tokenhubError,
} from "./helpers.mjs";

const FUTURE = 4_102_444_800;

function apiModel(id, extra = {}) {
  return { id, object: "model", name: id, created: 1_798_000_000, status: "online", ...extra };
}

function cloudModel(id, extra = {}) {
  return {
    ModelId: id,
    DisplayName: id,
    ModelName: id,
    ModelSpec: {},
    Tags: [],
    Status: "online",
    ...extra,
  };
}

test("fetchApiModels sends Bearer auth and classifies auth vs format errors", async () => {
  let captured;
  const ok = async (url, init) => {
    captured = { url, init };
    return jsonResponse({ object: "list", data: [apiModel("hy4-flash")] });
  };
  const models = await fetchApiModels(TEST_KEY, `${API_BASE}/`, { fetchImpl: ok, timeoutMs: 1000 });
  assert.equal(models[0].id, "hy4-flash");
  assert.equal(captured.url, `${API_BASE}/models`);
  assert.equal(new Headers(captured.init.headers).get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(new Headers(captured.init.headers).get("accept"), "application/json");
  assert.match(new Headers(captured.init.headers).get("user-agent"), /^magpie-tokenhub\//);

  assert.equal(modelsUrl("https://example.com/v1/"), "https://example.com/v1/models");

  const unauthorized = async () =>
    tokenhubError(401, "401002", "The API Key does not exist or signature verification failed.", {
      message_zh: "API Key 不存在或签名校验失败",
    });
  await assert.rejects(
    () => fetchApiModels(TEST_KEY, API_BASE, { fetchImpl: unauthorized }),
    (error) => {
      assert.equal(error.kind, "auth");
      assert.equal(error.code, "401002");
      assert.equal(error.message.includes(TEST_KEY), false);
      assert.match(error.message, /API Key 不存在或签名校验失败/);
      return true;
    },
  );

  const format = async () => jsonResponse({ object: "list" });
  await assert.rejects(
    () => fetchApiModels(TEST_KEY, API_BASE, { fetchImpl: format }),
    (error) => error.kind === "format" && /data 数组/.test(error.message),
  );
});

test("normalizeModel enriches known models from the static catalog", () => {
  const hy4 = normalizeModel(apiModel("hy4-flash", { name: "hy4-flash" }), {
    baseURL: API_BASE,
    options: { includePreOffline: true, includeNonChat: false },
  });
  assert.equal(hy4.id, "hy4-flash");
  assert.equal(hy4.name, "Hy4 flash");
  assert.deepEqual(hy4.limit, { context: 1_000_000, output: 64_000 });
  assert.equal(hy4.reasoning, true);
  assert.equal(hy4.tool_call, true);
  assert.equal(hy4.attachment, true);
  assert.equal(hy4.temperature, true);
  assert.equal(hy4.structured_output, true);
  assert.deepEqual(hy4.modalities, { input: ["text", "image"], output: ["text"] });
  assert.deepEqual(hy4.capabilities.input, { text: true, image: true, audio: false, video: false, pdf: false });
  assert.deepEqual(hy4.api, { id: "hy4-flash", url: API_BASE, npm: "@ai-sdk/openai-compatible" });
  assert.equal(hy4.release_date, "2026-12-23");
  assert.equal("tag" in hy4, false);
  assert.deepEqual(hy4.cost, {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    cache: { read: 0, write: 0 },
  });

  const mt = normalizeModel(apiModel("hy-mt3-pro", { name: "Hy-MT3-Pro" }), { baseURL: API_BASE });
  assert.equal(mt.name, "Hy-MT3-Pro");
  assert.deepEqual(mt.limit, { context: 8_000, output: 4_000 });
  assert.equal(mt.reasoning, false);
  assert.equal(mt.attachment, false);
  assert.deepEqual(mt.modalities.input, ["text"]);

  const alias = normalizeModel(apiModel("glm-5-3", { name: "GLM-5.3" }), { baseURL: API_BASE });
  assert.equal(alias.name, "GLM-5.3");
  assert.equal(alias.limit.context, 1_000_000);
  assert.equal(alias.reasoning, true);

  const direct = normalizeModel(apiModel("deepseek/deepseek-v4-pro"), { baseURL: API_BASE });
  assert.equal(direct.tag, "原厂直供");
  assert.equal(direct.reasoning, true);
  assert.equal(direct.attachment, false);

  const unknown = normalizeModel(apiModel("future-chat-model", { name: "Future Chat" }), { baseURL: API_BASE });
  assert.equal(unknown.name, "Future Chat");
  assert.deepEqual(unknown.limit, { context: 128_000, output: 8_192 });
  assert.equal(unknown.reasoning, false);
  assert.equal(unknown.attachment, false);
  assert.equal(unknown.tool_call, true);
});

test("normalizeModel merges control-plane DescribeModelList metadata and tags", () => {
  const cloud = cloudModel("hy3", {
    DisplayName: "Hy3 (Cloud)",
    ModelSpec: { ContextLength: "256k", MaxOutputToken: "128000", TPM: "1000000" },
    Tags: ["深度思考", "Function Calling"],
    ReleaseAt: "2026-09-01",
  });
  const model = normalizeModel(apiModel("hy3"), {
    cloudInfo: cloud,
    baseURL: API_BASE,
    options: { includePreOffline: true, includeNonChat: false },
  });
  assert.equal(model.name, "Hy3 (Cloud)");
  assert.deepEqual(model.limit, { context: 256_000, output: 128_000 });
  assert.equal(model.reasoning, true);
  assert.equal(model.release_date, "2026-09-01");

  const multimodal = normalizeModel(apiModel("mystery-model", { name: "Mystery" }), {
    cloudInfo: cloudModel("mystery-model", {
      DisplayName: "Mystery VL",
      ModelSpec: { ContextLength: "2000000", MaxOutputToken: "128000" },
      Tags: ["图片理解"],
    }),
    baseURL: API_BASE,
    options: { includePreOffline: true, includeNonChat: false },
  });
  assert.equal(multimodal.name, "Mystery VL");
  assert.deepEqual(multimodal.limit, { context: 2_000_000, output: 128_000 });
  assert.equal(multimodal.reasoning, false);
  assert.equal(multimodal.attachment, true);
});

test("normalizeModel filters non-chat and unavailable models according to options", () => {
  const opts = { includePreOffline: true, includeNonChat: false };
  assert.equal(normalizeModel(apiModel("hy-image-v3.5"), { baseURL: API_BASE, options: opts }), null);
  assert.equal(normalizeModel(apiModel("kling-video-v4"), { baseURL: API_BASE, options: opts }), null);
  assert.equal(normalizeModel(apiModel("kinfra-text-embedding-0.6b"), { baseURL: API_BASE, options: opts }), null);
  assert.equal(
    normalizeModel(apiModel("some-embedding-model"), { baseURL: API_BASE, options: opts }),
    null,
  );
  assert.equal(
    normalizeModel(apiModel("kinfra-text-embedding-0.6b"), {
      baseURL: API_BASE,
      options: { ...opts, includeNonChat: true },
    }).id,
    "kinfra-text-embedding-0.6b",
  );
  assert.equal(
    normalizeModel(apiModel("cloud-embed", { name: "Cloud Embed" }), {
      cloudInfo: cloudModel("cloud-embed", { ModelType: "Embedding" }),
      baseURL: API_BASE,
      options: opts,
    }),
    null,
  );

  const pre = normalizeModel(apiModel("hy4-preview", { status: "pre-offline" }), {
    baseURL: API_BASE,
    options: opts,
  });
  assert.equal(pre.tag, "即将下线");
  assert.equal(pre.status, "active");
  assert.equal(
    normalizeModel(apiModel("hy4-preview", { status: "pre-offline" }), {
      baseURL: API_BASE,
      options: { ...opts, includePreOffline: false },
    }),
    null,
  );
  for (const status of ["offline", "maintenance", "discontinued", "disabled"]) {
    assert.equal(normalizeModel(apiModel("hy4", { status }), { baseURL: API_BASE, options: opts }), null);
  }
  assert.equal(normalizeModel({}, { baseURL: API_BASE, options: opts }), null);
  assert.equal(normalizeModel(apiModel(""), { baseURL: API_BASE, options: opts }), null);
});

test("normalizeModel applies Token Plan tag unless the model is pre-offline", () => {
  const plan = normalizeModel(apiModel("glm-5.3"), {
    baseURL: PLAN_BASE,
    baseTag: "Token Plan",
    options: { includePreOffline: true, includeNonChat: false },
  });
  assert.equal(plan.tag, "Token Plan");
  assert.equal(plan.api.url, PLAN_BASE);
  const pre = normalizeModel(apiModel("glm-5.3", { status: "pre-offline" }), {
    baseURL: PLAN_BASE,
    baseTag: "Token Plan",
    options: { includePreOffline: true, includeNonChat: false },
  });
  assert.equal(pre.tag, "即将下线");
});

test("buildProviderModels and cloudModelMap normalize, dedupe and ignore invalid entries", () => {
  const cloudCatalog = cloudModelMap([
    cloudModel("hy4-flash", { DisplayName: "Hy4 flash (cloud)" }),
    cloudModel("glm-5.3", { DisplayName: "GLM-5.3 (cloud)" }),
  ]);
  assert.equal(cloudCatalog.get("hy4-flash").DisplayName, "Hy4 flash (cloud)");
  assert.equal(cloudModelMap(null).size, 0);

  const models = buildProviderModels(
    [
      apiModel("hy4-flash"),
      apiModel("HY4-FLASH"),
      apiModel("glm-5.3"),
      apiModel("hy-image-v3.5"),
      null,
      {},
    ],
    {
      cloudCatalog,
      baseURL: API_BASE,
      options: { includePreOffline: true, includeNonChat: false },
    },
  );
  assert.deepEqual(Object.keys(models), ["hy4-flash", "glm-5.3"]);
  assert.equal(models["hy4-flash"].name, "Hy4 flash (cloud)");
  assert.equal(models["glm-5.3"].name, "GLM-5.3 (cloud)");
});

test("listModelsForAccount combines the live list with a lazily loaded cloud catalog", async () => {
  const cloudCatalog = cloudModelMap([cloudModel("hy4-flash", { DisplayName: "Hy4 flash cloud" })]);
  const fetchImpl = async (url) => {
    assert.equal(url, `${API_BASE}/models`);
    return jsonResponse({ object: "list", data: [apiModel("hy4-flash"), apiModel("offline-model", { status: "offline" })] });
  };
  const result = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    apiKeyType: "api_key",
    options: normalizeOptions({}),
    fetchImpl,
    loadCloudCatalog: async () => cloudCatalog,
  });
  assert.equal(result.accessibleCount, 2);
  assert.equal(result.enrichedCount, 1);
  assert.deepEqual(Object.keys(result.models), ["hy4-flash"]);
  assert.equal(result.models["hy4-flash"].name, "Hy4 flash cloud");
});

test("listModelsForAccount propagates auth errors, ignores enrichment failures and can fall back to the plan model list", async () => {
  const options = normalizeOptions({});
  const authFail = async () => tokenhubError(401, "401003", "The API Key has expired.");
  await assert.rejects(
    () =>
      listModelsForAccount(TEST_KEY, {
        baseURL: API_BASE,
        options,
        fetchImpl: authFail,
        loadCloudCatalog: async () => {
          throw new Error("cloud down");
        },
      }),
    (error) => error.kind === "auth" && error.code === "401003",
  );

  const outage = async () => tokenhubError(503, "503001", "The service is temporarily unavailable.");
  await assert.rejects(
    () => listModelsForAccount(TEST_KEY, { baseURL: API_BASE, options, fetchImpl: outage }),
    (error) => error.status === 503,
  );

  // Personal plan key: /plan/v3/models outage falls back to the personal model list.
  const planModels = [
    { ModelId: "tc-code-latest", DisplayName: "Auto" },
    { ModelId: "glm-5.3", DisplayName: "GLM-5.3" },
  ];
  const fallback = await listModelsForAccount(TEST_PLAN_KEY, {
    baseURL: PLAN_BASE,
    apiKeyType: "personal_plan",
    options,
    fetchImpl: outage,
    loadPlanModels: async () => planModels,
  });
  assert.deepEqual(Object.keys(fallback.models).sort(), ["glm-5.3", "tc-code-latest"]);
  assert.equal(fallback.models["glm-5.3"].tag, "Token Plan");
  assert.equal(fallback.models["glm-5.3"].api.url, PLAN_BASE);

  await assert.rejects(
    () =>
      listModelsForAccount(TEST_PLAN_KEY, {
        baseURL: PLAN_BASE,
        apiKeyType: "personal_plan",
        options,
        fetchImpl: outage,
        loadPlanModels: async () => null,
      }),
    (error) => error.status === 503,
  );

  const empty = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    options,
    fetchImpl: async () => jsonResponse({ object: "list", data: [] }),
    loadCloudCatalog: async () => {
      throw new Error("cloud down");
    },
  });
  assert.deepEqual(empty.models, {});
});

test("provider.models uses the live list, enriches via control plane once and caches the catalog", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    calls.push({ url: target.href, method: init.method || "GET", action: new Headers(init.headers).get("x-tc-action") });
    if (target.pathname === "/v1/models") {
      return jsonResponse({
        object: "list",
        data: [
          apiModel("hy4-flash", { name: "Hy4 flash" }),
          apiModel("deepseek/deepseek-v4-pro", { name: "DeepSeek-V4-Pro" }),
          apiModel("glm-5.3", { status: "pre-offline" }),
        ],
      });
    }
    if (target.pathname === "/") {
      return jsonResponse(
        cloudEnvelope({
          ModelSet: [
            cloudModel("hy4-flash", {
              DisplayName: "Hy4 Flash Cloud",
              ModelSpec: { ContextLength: "1M", MaxOutputToken: "64k" },
              Tags: ["深度思考", "图片理解"],
            }),
          ],
          TotalCount: 1,
        }),
      );
    }
    throw new Error(`unexpected request ${target.href}`);
  };

  const plugin = await makePlugin(fetchImpl);
  const auth = makeAuth();
  const first = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(first).sort(), ["deepseek/deepseek-v4-pro", "glm-5.3", "hy4-flash"]);
  assert.equal(first["hy4-flash"].name, "Hy4 Flash Cloud");
  assert.equal(first["hy4-flash"].reasoning, true);
  assert.equal(first["hy4-flash"].attachment, true);
  assert.equal(first["deepseek/deepseek-v4-pro"].tag, "原厂直供");
  assert.equal(first["glm-5.3"].tag, "即将下线");
  assert.equal(calls.filter((call) => call.action === "DescribeModelList").length, 1);

  // A second call within the TTL reuses the cloud catalog (only the live list is fetched again).
  const second = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(second).sort(), ["deepseek/deepseek-v4-pro", "glm-5.3", "hy4-flash"]);
  assert.equal(calls.filter((call) => call.action === "DescribeModelList").length, 1);
  assert.equal(calls.filter((call) => call.url.endsWith("/v1/models")).length, 2);
});

test("provider.models marks invalid keys expired and falls back to previous models on upstream errors", async () => {
  let state = { fail: 401 };
  const fetchImpl = async () => {
    if (state.fail === 401) {
      return tokenhubError(401, "401004", "The API Key has been disabled.", {
        message_zh: "API Key 已被禁用",
      });
    }
    if (state.fail === 503) return tokenhubError(503, "503001", "The service is temporarily unavailable.");
    return jsonResponse({ object: "list", data: [apiModel("hy4")] });
  };
  const plugin = await makePlugin(fetchImpl);
  const keyOnly = makeAuth({ key: TEST_KEY, metadata: { oauth: undefined, cloud: undefined, loginMethod: "api" } });

  await assert.rejects(
    () => plugin.provider.models({ models: {} }, { auth: keyOnly }),
    (error) => {
      assert.equal(error.signIn, "expired");
      assert.match(error.message, /TokenHub API Key 无效、被禁用或已失效/);
      assert.equal(error.message.includes(TEST_KEY), false);
      return true;
    },
  );

  state = { fail: 503 };
  const previous = { "old-model": { id: "old-model", name: "Old" } };
  const fallback = await plugin.provider.models({ models: previous }, { auth: keyOnly });
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /TokenHub 模型列表获取失败/);
  assert.deepEqual(fallback["old-model"], previous["old-model"]);
  assert.equal(fallback["old-model"], previous["old-model"]);
});

test("provider.models uses /plan/v3/models for personal plan keys and honours hot options", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).endsWith("/plan/v3/models")) {
      return jsonResponse({
        object: "list",
        data: [apiModel("glm-5.3"), apiModel("hy4", { status: "pre-offline" })],
      });
    }
    return tokenhubError(404, "404", "not found");
  };
  const toggles = { include_pre_offline: true };
  const input = { magpie: { option: (id, key) => (id === "tokenhub" && key in toggles ? toggles[key] : undefined) } };
  const plugin = await makePlugin(fetchImpl, {}, input);
  const planAuth = makeAuth({ key: TEST_PLAN_KEY, metadata: { oauth: undefined, cloud: undefined } });
  const before = await plugin.provider.models({ models: {} }, { auth: planAuth });
  assert.deepEqual(Object.keys(before).sort(), ["glm-5.3", "hy4"]);
  assert.equal(before["glm-5.3"].tag, "Token Plan");
  assert.equal(before["glm-5.3"].api.url, PLAN_BASE);
  assert.equal(before.hy4.tag, "即将下线");
  assert.equal(urls.includes(`${PLAN_BASE}/models`), true);
  assert.equal(urls.some((url) => url.endsWith("/v1/models")), false);

  toggles.include_pre_offline = false;
  const after = await plugin.provider.models({ models: {} }, { auth: planAuth });
  assert.deepEqual(Object.keys(after), ["glm-5.3"]);
});

test("TokenHub 过滤视频生成与决策模型等非对话模型", () => {
  for (const id of ["hunyuan-turbos-vision-video-20250728", "hy-decision-v0.1-flash", "qwen-ocr"]) {
    const model = normalizeModel(
      { id, object: "model", status: "online" },
      { baseURL: "https://thcli-cn.tencentmaas.com/v1", options: {} },
    );
    assert.equal(model, null, `${id} should be filtered`);
  }
  const chat = normalizeModel(
    { id: "deepseek-v4.1-flash-1214", object: "model", status: "online" },
    { baseURL: "https://thcli-cn.tencentmaas.com/v1", options: {} },
  );
  assert.ok(chat);
});
