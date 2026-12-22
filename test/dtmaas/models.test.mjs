import test from "node:test";
import assert from "node:assert/strict";
import { DtmaasPlugin } from "../../src/vendors/dtmaas/index.mjs";
import { DtmaasError } from "../../src/vendors/dtmaas/http.mjs";
import { normalizeOptions } from "../../src/vendors/dtmaas/config.mjs";
import {
  buildProviderModels,
  fetchAnthropicModels,
  fetchFreeModelNames,
  fetchOpenAIModels,
  fetchPublicCatalog,
  inputModalities,
  isKnownNonChat,
  listAccessibleModels,
  listModelsForAccount,
  normalizeModel,
} from "../../src/vendors/dtmaas/models.mjs";
import {
  API_BASE,
  CONSOLE_BASE,
  TEST_KEY,
  catalogItem,
  jsonResponse,
  modelItem,
  textResponse,
} from "./helpers.mjs";

const AUTH = { type: "api", key: TEST_KEY };

function options(overrides = {}) {
  return normalizeOptions(overrides);
}

function urlOf(input) {
  return new URL(String(input));
}

function catalogPage(items, total = items.length) {
  return jsonResponse({ success: true, data: { items, total } });
}

test("fetchAnthropicModels follows cursor pagination with limit=100 and after_id", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = urlOf(url);
    const headers = new Headers(init.headers);
    calls.push({
      path: target.pathname,
      limit: target.searchParams.get("limit"),
      after: target.searchParams.get("after_id"),
      auth: headers.get("authorization"),
      accept: headers.get("accept"),
    });
    const after = target.searchParams.get("after_id");
    if (!after) {
      return jsonResponse({
        data: [modelItem("m1"), modelItem("m2")],
        first_id: "m1",
        last_id: "m2",
        has_more: true,
      });
    }
    if (after === "m2") {
      return jsonResponse({
        data: [modelItem("m3", { display_name: "Model Three" })],
        first_id: "m3",
        last_id: "m3",
        has_more: false,
      });
    }
    throw new Error(`unexpected after_id ${after}`);
  };

  const models = await fetchAnthropicModels(TEST_KEY, `${API_BASE}/models`, { fetchImpl });
  assert.deepEqual(models.map((model) => model.id), ["m1", "m2", "m3"]);
  assert.equal(models[2].display_name, "Model Three");
  assert.deepEqual(calls, [
    { path: "/v1/models", limit: "100", after: null, auth: `Bearer ${TEST_KEY}`, accept: "application/json" },
    { path: "/v1/models", limit: "100", after: "m2", auth: `Bearer ${TEST_KEY}`, accept: "application/json" },
  ]);
});

test("fetchAnthropicModels stops on repeated cursors, missing has_more or malformed data", async () => {
  let calls = 0;
  const repeated = async (url) => {
    calls++;
    urlOf(url);
    return jsonResponse({ data: [modelItem("loop")], has_more: true, last_id: "same-cursor" });
  };
  const looped = await fetchAnthropicModels(TEST_KEY, `${API_BASE}/models`, { fetchImpl: repeated });
  assert.equal(looped.length, 2);
  assert.equal(calls, 2);

  calls = 0;
  const noMore = async () => {
    calls++;
    return jsonResponse({ data: [modelItem("once")], has_more: 1, last_id: "once" });
  };
  const once = await fetchAnthropicModels(TEST_KEY, `${API_BASE}/models`, { fetchImpl: noMore });
  assert.equal(once.length, 1);
  assert.equal(calls, 1);

  await assert.rejects(
    () => fetchAnthropicModels(TEST_KEY, `${API_BASE}/models`, { fetchImpl: async () => jsonResponse({ data: "nope" }) }),
    /返回格式异常/,
  );
});

test("fetchOpenAIModels returns the OpenAI-compatible list and rejects malformed data", async () => {
  const fetchImpl = async (url, init) => {
    assert.equal(String(url), "https://maas-api.antdigital.com/compatible-mode/v1/models");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TEST_KEY}`);
    return jsonResponse({ object: "list", data: [modelItem("a"), modelItem("b", { created: 0 })] });
  };
  const models = await fetchOpenAIModels(TEST_KEY, "https://maas-api.antdigital.com/compatible-mode/v1/models", {
    fetchImpl,
  });
  assert.deepEqual(models.map((model) => model.id), ["a", "b"]);

  await assert.rejects(
    () =>
      fetchOpenAIModels(TEST_KEY, "https://maas-api.antdigital.com/compatible-mode/v1/models", {
        fetchImpl: async () => jsonResponse({ object: "list" }),
      }),
    /返回格式异常/,
  );
});

test("listAccessibleModels falls back to compatible-mode when /v1/models fails", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    calls.push(target.pathname);
    if (target.pathname === "/v1/models") return jsonResponse({ error: { message: "busy" } }, 503);
    if (target.pathname === "/compatible-mode/v1/models") {
      return jsonResponse({ object: "list", data: [modelItem("fallback-model")] });
    }
    throw new Error(`unexpected ${target.pathname}`);
  };
  const result = await listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl });
  assert.equal(result.source, "openai");
  assert.equal(result.endpoint, "https://maas-api.antdigital.com/compatible-mode/v1/models");
  assert.deepEqual(result.models.map((model) => model.id), ["fallback-model"]);
  assert.deepEqual(calls, ["/v1/models", "/compatible-mode/v1/models"]);
});

test("listAccessibleModels returns an empty fallback list when the rich endpoint is empty", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    calls.push(target.pathname);
    if (target.pathname === "/v1/models") return jsonResponse({ data: [], has_more: false });
    if (target.pathname === "/compatible-mode/v1/models") {
      return jsonResponse({ object: "list", data: [modelItem("from-fallback")] });
    }
    throw new Error("unexpected");
  };
  const result = await listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl });
  assert.equal(result.source, "openai");
  assert.deepEqual(result.models.map((model) => model.id), ["from-fallback"]);
  assert.equal(calls.length, 2);

  const emptyBoth = async () => jsonResponse({ data: [] });
  const empty = await listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl: emptyBoth });
  assert.deepEqual(empty.models, []);
  assert.equal(empty.source, "anthropic");
});

test("listAccessibleModels stops on auth errors and aggregates non-auth failures", async () => {
  const calls = [];
  const unauthorized = async (url) => {
    calls.push(urlOf(url).pathname);
    if (urlOf(url).pathname === "/v1/models") {
      return jsonResponse({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401);
    }
    throw new Error("fallback must not be called after a 401");
  };
  await assert.rejects(
    () => listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl: unauthorized }),
    (error) => error instanceof DtmaasError && error.kind === "auth" && error.status === 401,
  );
  assert.deepEqual(calls, ["/v1/models"]);

  calls.length = 0;
  const fallbackAuth = async (url) => {
    const target = urlOf(url);
    calls.push(target.pathname);
    if (target.pathname === "/v1/models") return textResponse("bad gateway", 502);
    return jsonResponse({ error: { message: "API key disabled", code: "api_key_not_available" } }, 403);
  };
  await assert.rejects(
    () => listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl: fallbackAuth }),
    (error) => error.kind === "auth" && error.status === 403,
  );
  assert.deepEqual(calls, ["/v1/models", "/compatible-mode/v1/models"]);

  const bothFail = async (url) => {
    const target = urlOf(url);
    if (target.pathname === "/v1/models") {
      return jsonResponse({ error: { message: "forbidden for this key", code: "forbidden" } }, 403);
    }
    return jsonResponse({ error: { message: "internal error" } }, 500);
  };
  await assert.rejects(
    () => listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl: bothFail }),
    (error) =>
      error instanceof DtmaasError &&
      error.kind === "upstream" &&
      /\/v1\/models/.test(error.message) &&
      /compatible-mode\/v1\/models/.test(error.message) &&
      !error.message.includes(TEST_KEY),
  );
});

test("listAccessibleModels reports network failure after trying both endpoints", async () => {
  const calls = [];
  const offline = async (url) => {
    calls.push(urlOf(url).pathname);
    throw new TypeError("connect ECONNREFUSED");
  };
  await assert.rejects(
    () => listAccessibleModels(TEST_KEY, API_BASE, { fetchImpl: offline }),
    (error) => error.kind === "network" && /无法连接 DTMaaS/.test(error.message) && !error.message.includes(TEST_KEY),
  );
  assert.deepEqual(calls, ["/v1/models", "/compatible-mode/v1/models"]);
});

test("fetchPublicCatalog paginates and deduplicates the public marketplace list", async () => {
  const pageOne = Array.from({ length: 100 }, (_, index) => catalogItem(`model-${index}`));
  const pageTwo = [catalogItem("model-100")];
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = urlOf(url);
    calls.push({
      path: target.pathname,
      page: target.searchParams.get("page"),
      pageSize: target.searchParams.get("pageSize"),
      free: target.searchParams.get("free"),
      auth: new Headers(init.headers).get("authorization"),
    });
    if (target.searchParams.get("page") === "1") return catalogPage(pageOne, 101);
    if (target.searchParams.get("page") === "2") return catalogPage(pageTwo, 101);
    throw new Error("unexpected page");
  };

  const catalog = await fetchPublicCatalog({ fetchImpl, consoleBaseURL: CONSOLE_BASE });
  assert.equal(catalog.items.length, 101);
  assert.equal(catalog.byName.get("model-0").name, "model-0");
  assert.equal(catalog.byLowerName.get("model-100").name, "model-100");
  assert.deepEqual(calls, [
    { path: "/api/v1/model-service/public/page-list", page: "1", pageSize: "100", free: null, auth: null },
    { path: "/api/v1/model-service/public/page-list", page: "2", pageSize: "100", free: null, auth: null },
  ]);

  let duplicateCalls = 0;
  const samePage = Array.from({ length: 100 }, (_, index) => catalogItem(`same-${index}`));
  const ignoresPage = async () => {
    duplicateCalls++;
    return catalogPage(samePage, 150);
  };
  const deduped = await fetchPublicCatalog({ fetchImpl: ignoresPage, consoleBaseURL: CONSOLE_BASE });
  assert.equal(deduped.items.length, 100);
  assert.equal(duplicateCalls, 2);

  let prefixedUrl = "";
  const prefixed = await fetchPublicCatalog({
    fetchImpl: async (url) => {
      prefixedUrl = String(url);
      return catalogPage([], 0);
    },
    consoleBaseURL: "https://console.example.com/prefix",
  });
  assert.equal(prefixed.items.length, 0);
  assert.equal(new URL(prefixedUrl).pathname, "/prefix/api/v1/model-service/public/page-list");
  assert.equal(new URL(prefixedUrl).searchParams.get("page"), "1");
});

test("fetchFreeModelNames reads the free filter and lowercases model ids", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    calls.push(target.href);
    assert.equal(target.searchParams.get("free"), "true");
    return catalogPage([catalogItem("Free-Model-A"), catalogItem("free-model-b")], 2);
  };
  const names = await fetchFreeModelNames({ fetchImpl, consoleBaseURL: CONSOLE_BASE });
  assert.deepEqual([...names].sort(), ["free-model-a", "free-model-b"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], `${CONSOLE_BASE}/api/v1/model-service/public/page-list?page=1&pageSize=100&free=true`);
});

test("normalizeModel maps API metadata, catalog enrichment and capabilities", () => {
  const info = catalogItem("demo-chat", {
    displayName: "Demo Chat",
    contextLength: "1000000",
    maxTokens: 384000,
    publishedTime: "2026-12-15 11:47:13",
    tagList: [
      { type: "MODEL_TYPE", key: "VISUAL_UNDERSTANDING", value: "视觉理解" },
      { type: "INPUT_TYPE", key: "TEXT", value: "文本" },
      { type: "INPUT_TYPE", key: "IMAGE", value: "图像" },
      { type: "INPUT_TYPE", key: "FILE", value: "文件" },
      { type: "OUTPUT_TYPE", key: "TEXT", value: "文本" },
    ],
    supportedParametersDefaultValue: {
      temperature: { enable: false },
      enable_thinking: { enable: true },
    },
  });

  const model = normalizeModel(
    {
      id: "demo-chat",
      display_name: "API Display Name",
      created_at: "2026-11-20T08:30:00Z",
      max_input_tokens: 900000,
      max_tokens: 9000,
    },
    { catalogInfo: info, isFree: true, baseURL: API_BASE, includeFreeTag: true },
  );

  assert.equal(model.id, "demo-chat");
  assert.equal(model.name, "API Display Name");
  assert.deepEqual(model.limit, { context: 900000, output: 9000 });
  assert.deepEqual(model.modalities, { input: ["text", "image", "pdf"], output: ["text"] });
  assert.equal(model.attachment, true);
  assert.equal(model.temperature, false);
  assert.equal(model.reasoning, true);
  assert.equal(model.tool_call, true);
  assert.equal(model.structured_output, false);
  assert.equal(model.release_date, "2026-11-20");
  assert.equal(model.free, true);
  assert.equal(model.tag, "限时免费");
  assert.deepEqual(model.api, { id: "demo-chat", url: API_BASE, npm: "@ai-sdk/openai-compatible" });
  assert.deepEqual(model.cost, {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    cache: { read: 0, write: 0 },
  });
  assert.deepEqual(model.capabilities, {
    temperature: false,
    reasoning: true,
    attachment: true,
    toolcall: true,
    input: { text: true, image: true, audio: false, video: false, pdf: true },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    interleaved: false,
  });
  assert.deepEqual(model.variants, {});
  assert.deepEqual(model.reasoning_options, []);
  assert.equal(model.status, "active");

  const catalogOnly = normalizeModel(
    { id: "demo-chat" },
    { catalogInfo: info, isFree: false, baseURL: API_BASE, includeFreeTag: true },
  );
  assert.equal(catalogOnly.name, "Demo Chat");
  assert.deepEqual(catalogOnly.limit, { context: 1000000, output: 384000 });
  assert.equal(catalogOnly.release_date, "2026-12-15");
  assert.equal("free" in catalogOnly, false);
  assert.equal("tag" in catalogOnly, false);

  const freeDisabled = normalizeModel(
    { id: "demo-chat" },
    { catalogInfo: info, isFree: true, baseURL: API_BASE, includeFreeTag: false },
  );
  assert.equal("free" in freeDisabled, false);
  assert.equal("tag" in freeDisabled, false);
});

test("normalizeModel applies safe defaults and API-only fallbacks", () => {
  const bare = normalizeModel({ id: "bare-model" }, { baseURL: API_BASE });
  assert.equal(bare.name, "bare-model");
  assert.deepEqual(bare.limit, { context: 128000, output: 8192 });
  assert.deepEqual(bare.modalities.input, ["text"]);
  assert.equal(bare.temperature, true);
  assert.equal(bare.reasoning, false);
  assert.equal(bare.attachment, false);
  assert.equal(bare.release_date, "");
  assert.equal("free" in bare, false);

  const withModalities = normalizeModel(
    {
      id: "vision",
      name: "Vision",
      modalities: { input: ["text", "image", "audio"] },
      created: 1_765_000_000,
      max_output_tokens: 4096,
    },
    { baseURL: API_BASE },
  );
  assert.deepEqual(withModalities.modalities.input, ["text", "image", "audio"]);
  assert.equal(withModalities.attachment, true);
  assert.equal(withModalities.limit.output, 4096);
  assert.match(withModalities.release_date, /^\d{4}-\d{2}-\d{2}$/);

  assert.equal(normalizeModel(null, { baseURL: API_BASE }), null);
  assert.equal(normalizeModel({ id: "" }, { baseURL: API_BASE }), null);
});

test("isKnownNonChat classifies catalog metadata conservatively", () => {
  const cases = [
    [catalogItem("chat-text"), false],
    [
      catalogItem("chat-vision", {
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "INPUT_TYPE", key: "IMAGE" },
          { type: "OUTPUT_TYPE", key: "TEXT" },
        ],
      }),
      false,
    ],
    [
      catalogItem("image-gen", {
        type: "IMAGE_GENERATE",
        typeList: ["IMAGE_GENERATE"],
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "OUTPUT_TYPE", key: "IMAGE" },
        ],
      }),
      true,
    ],
    [
      catalogItem("image-edit-chat-plus-image", {
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "INPUT_TYPE", key: "IMAGE" },
          { type: "OUTPUT_TYPE", key: "TEXT" },
          { type: "OUTPUT_TYPE", key: "IMAGE" },
        ],
      }),
      true,
    ],
    [
      catalogItem("decision-model", {
        tagList: [
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "OUTPUT_TYPE", key: "DECISION" },
        ],
      }),
      true,
    ],
    [catalogItem("video-model", { type: null, typeList: ["VIDEO_GENERATE"] }), true],
    [catalogItem("embedding-model", { type: "TEXT_EMBEDDING", typeList: ["TEXT_EMBEDDING"] }), true],
    [
      catalogItem("image-only-input", {
        tagList: [
          { type: "INPUT_TYPE", key: "IMAGE" },
          { type: "OUTPUT_TYPE", key: "TEXT" },
        ],
      }),
      true,
    ],
    [catalogItem("no-tags-no-type", { tagList: [], type: null, typeList: [] }), false],
    [null, false],
  ];
  for (const [info, expected] of cases) {
    assert.equal(isKnownNonChat(info), expected, `${info?.name ?? "null"} should be ${expected ? "non-chat" : "chat"}`);
  }
});

test("inputModalities maps marketplace input tags and falls back to text", () => {
  assert.deepEqual(
    inputModalities(
      catalogItem("x", {
        tagList: [
          { type: "INPUT_TYPE", key: "VIDEO" },
          { type: "INPUT_TYPE", key: "TEXT" },
          { type: "INPUT_TYPE", key: "FILE" },
          { type: "INPUT_TYPE", key: "AUDIO" },
        ],
      }),
    ),
    ["text", "audio", "video", "pdf"],
  );
  assert.deepEqual(inputModalities({ tagList: [] }), ["text"]);
  assert.deepEqual(inputModalities(null), ["text"]);
});

test("buildProviderModels filters non-chat models, marks free models and respects switches", () => {
  const catalog = {
    byName: new Map(),
    byLowerName: new Map(),
  };
  const add = (item) => {
    catalog.byName.set(item.name, item);
    catalog.byLowerName.set(item.name.toLowerCase(), item);
  };
  add(catalogItem("chat-model", { displayName: "Chat Model" }));
  add(
    catalogItem("image-model", {
      type: "IMAGE_GENERATE",
      typeList: ["IMAGE_GENERATE"],
      tagList: [
        { type: "INPUT_TYPE", key: "TEXT" },
        { type: "OUTPUT_TYPE", key: "IMAGE" },
      ],
    }),
  );
  add(
    catalogItem("video-model", {
      type: null,
      typeList: ["VIDEO_GENERATE"],
      tagList: [
        { type: "INPUT_TYPE", key: "TEXT" },
        { type: "OUTPUT_TYPE", key: "TEXT" },
      ],
    }),
  );

  const apiModels = [
    modelItem("chat-model"),
    modelItem("image-model"),
    modelItem("video-model"),
    modelItem("not-in-catalog"),
  ];

  const defaults = options();
  const result = buildProviderModels(apiModels, {
    catalog,
    freeNames: new Set(["chat-model"]),
    baseURL: API_BASE,
    options: defaults,
  });
  assert.deepEqual(Object.keys(result).sort(), ["chat-model", "not-in-catalog"]);
  assert.equal(result["chat-model"].free, true);
  assert.equal(result["chat-model"].tag, "限时免费");
  assert.equal("free" in result["not-in-catalog"], false);
  assert.equal(result["chat-model"].api.url, API_BASE);

  const all = buildProviderModels(apiModels, {
    catalog,
    freeNames: new Set(),
    baseURL: API_BASE,
    options: options({ includeNonChat: true }),
  });
  assert.deepEqual(Object.keys(all).sort(), ["chat-model", "image-model", "not-in-catalog", "video-model"]);
  assert.equal("free" in all["chat-model"], false);

  const noCatalog = buildProviderModels(apiModels, {
    catalog: null,
    freeNames: null,
    previous: { "chat-model": { free: true } },
    baseURL: API_BASE,
    options: defaults,
  });
  assert.equal(noCatalog["image-model"].id, "image-model");
  assert.equal(noCatalog["chat-model"].free, true, "previous free marker is kept when free lookup fails");

  const noCatalogSwitch = buildProviderModels(apiModels, {
    catalog,
    freeNames: new Set(["chat-model"]),
    baseURL: API_BASE,
    options: options({ usePublicCatalog: false, includeNonChat: true }),
  });
  assert.equal(Object.keys(noCatalogSwitch).length, 4);
  assert.equal(noCatalogSwitch["chat-model"].free, true);

  const freeOff = buildProviderModels(apiModels, {
    catalog,
    freeNames: new Set(["chat-model"]),
    baseURL: API_BASE,
    options: options({ includeFreeTag: false }),
  });
  assert.equal("free" in freeOff["chat-model"], false);
  assert.equal("tag" in freeOff["chat-model"], false);

  const zeroDiscountCatalog = {
    byName: new Map([["zero-model", catalogItem("zero-model", { minDiscountRate: "0.000000" })]]),
    byLowerName: new Map([["zero-model", catalogItem("zero-model", { minDiscountRate: "0.000000" })]]),
  };
  const zero = buildProviderModels([modelItem("zero-model")], {
    catalog: zeroDiscountCatalog,
    freeNames: null,
    baseURL: API_BASE,
    options: defaults,
  });
  assert.equal(zero["zero-model"].free, true, "catalog zero discount marks the model free when free lookup failed");

  const previousFree = buildProviderModels([modelItem("plain-model")], {
    catalog: { byName: new Map(), byLowerName: new Map() },
    freeNames: null,
    previous: { "plain-model": { free: true, tag: "限时免费" } },
    baseURL: API_BASE,
    options: defaults,
  });
  assert.equal(previousFree["plain-model"].free, true);

  const cleared = buildProviderModels([modelItem("plain-model")], {
    catalog: { byName: new Map(), byLowerName: new Map() },
    freeNames: new Set(),
    previous: { "plain-model": { free: true, tag: "限时免费" } },
    baseURL: API_BASE,
    options: defaults,
  });
  assert.equal("free" in cleared["plain-model"], false);
  assert.equal("tag" in cleared["plain-model"], false);
});

test("listModelsForAccount combines accessible models, catalog metadata and free flags", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    calls.push(target.pathname + target.search);
    if (target.pathname === "/v1/models") {
      return jsonResponse({
        data: [
          modelItem("chat-model", { display_name: "Chat From API", max_input_tokens: 200000, max_tokens: 32000 }),
          modelItem("image-model"),
        ],
        has_more: false,
      });
    }
    if (target.pathname === "/api/v1/model-service/public/page-list") {
      if (target.searchParams.get("free") === "true") {
        return catalogPage([catalogItem("Chat-Model")], 1);
      }
      return catalogPage(
        [
          catalogItem("chat-model", {
            displayName: "Chat Catalog",
            tagList: [
              { type: "INPUT_TYPE", key: "TEXT" },
              { type: "INPUT_TYPE", key: "IMAGE" },
              { type: "OUTPUT_TYPE", key: "TEXT" },
            ],
          }),
          catalogItem("image-model", {
            type: "IMAGE_GENERATE",
            typeList: ["IMAGE_GENERATE"],
            tagList: [
              { type: "INPUT_TYPE", key: "TEXT" },
              { type: "OUTPUT_TYPE", key: "IMAGE" },
            ],
          }),
        ],
        2,
      );
    }
    throw new Error(`unexpected ${target.pathname}`);
  };

  const result = await listModelsForAccount(TEST_KEY, {
    fetchImpl,
    apiBaseURL: API_BASE,
    consoleBaseURL: CONSOLE_BASE,
    options: options(),
    previousModels: {},
  });

  assert.deepEqual(Object.keys(result.models), ["chat-model"]);
  assert.equal(result.source, "anthropic");
  assert.equal(result.accessibleCount, 2);
  const chat = result.models["chat-model"];
  assert.equal(chat.name, "Chat From API");
  assert.deepEqual(chat.limit, { context: 200000, output: 32000 });
  assert.deepEqual(chat.modalities.input, ["text", "image"]);
  assert.equal(chat.free, true);
  assert.equal(chat.tag, "限时免费");
  assert.equal(calls.filter((call) => call.startsWith("/api/v1/model-service/public/page-list")).length, 2);
});

test("listModelsForAccount keeps the API list when catalog or free lookups fail", async () => {
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    if (target.pathname === "/v1/models") {
      return jsonResponse({ data: [modelItem("chat-model"), modelItem("image-model")], has_more: false });
    }
    return jsonResponse({ error: { message: "unavailable" } }, 503);
  };

  const result = await listModelsForAccount(TEST_KEY, {
    fetchImpl,
    apiBaseURL: API_BASE,
    consoleBaseURL: CONSOLE_BASE,
    options: options(),
    previousModels: {},
  });
  assert.deepEqual(Object.keys(result.models).sort(), ["chat-model", "image-model"]);
  assert.equal("free" in result.models["chat-model"], false);
});

test("provider.models hook lists live models, filters chat models and marks free ones", async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const target = urlOf(url);
    requests.push({ path: target.pathname, auth: new Headers(init.headers).get("authorization") });
    if (target.pathname === "/v1/models") {
      return jsonResponse({
        data: [
          modelItem("chat-model", { display_name: "Chat Model", max_input_tokens: 100000, max_tokens: 10000 }),
          modelItem("image-model"),
        ],
        has_more: false,
      });
    }
    if (target.pathname === "/api/v1/model-service/public/page-list") {
      if (target.searchParams.get("free") === "true") return catalogPage([catalogItem("chat-model")], 1);
      return catalogPage(
        [
          catalogItem("chat-model"),
          catalogItem("image-model", {
            type: "IMAGE_GENERATE",
            typeList: ["IMAGE_GENERATE"],
            tagList: [
              { type: "INPUT_TYPE", key: "TEXT" },
              { type: "OUTPUT_TYPE", key: "IMAGE" },
            ],
          }),
        ],
        2,
      );
    }
    throw new Error(`unexpected ${target.pathname}`);
  };

  const plugin = await DtmaasPlugin({}, { fetchImpl });
  const models = await plugin.provider.models(
    { id: "dtmaas", models: {} },
    { auth: AUTH, signal: undefined },
  );
  assert.deepEqual(Object.keys(models), ["chat-model"]);
  assert.equal(models["chat-model"].name, "Chat Model");
  assert.equal(models["chat-model"].free, true);
  assert.equal(models["chat-model"].tag, "限时免费");
  assert.equal(
    requests.filter((request) => request.path === "/v1/models").every((request) => request.auth === `Bearer ${TEST_KEY}`),
    true,
  );
  assert.equal(
    requests
      .filter((request) => request.path.startsWith("/api/v1/model-service"))
      .every((request) => request.auth === null),
    true,
    "public catalog requests must not carry the API key",
  );
});

test("provider.models hook preserves the previous list with fellBack markers on transient failures", async () => {
  const fetchImpl = async () =>
    jsonResponse({ error: { message: "upstream unavailable" } }, 503);
  const plugin = await DtmaasPlugin({}, { fetchImpl });
  const previous = { "old-model": { id: "old-model", name: "Old Model" } };
  const fallback = await plugin.provider.models({ id: "dtmaas", models: previous }, { auth: AUTH });

  assert.notEqual(fallback, previous);
  assert.deepEqual(Object.keys(fallback), ["old-model"]);
  assert.equal(fallback["old-model"], previous["old-model"]);
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /DTMaaS 模型列表获取失败/);
  assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /HTTP 503/);
  assert.equal(fallback[Symbol.for("magpie.fellBackWhy")].includes(TEST_KEY), false);
  assert.equal(Symbol.for("magpie.fellBack") in previous, false, "previous list must not be mutated");

  const empty = await plugin.provider.models({ id: "dtmaas", models: {} }, { auth: AUTH });
  assert.deepEqual(Object.keys(empty), []);
  assert.equal(empty[Symbol.for("magpie.fellBack")], true);
});

test("provider.models hook marks invalid or disabled API keys as signIn expired", async () => {
  const cases = [
    async () => jsonResponse({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401),
    async () => jsonResponse({ error: { message: "API Key is disabled", code: "api_key_not_available" } }, 403),
  ];
  for (const fetchImpl of cases) {
    const plugin = await DtmaasPlugin({}, { fetchImpl });
    await assert.rejects(
      () => plugin.provider.models({ id: "dtmaas", models: {} }, { auth: AUTH }),
      (error) => {
        assert.equal(error.signIn, "expired");
        assert.match(error.message, /API Key 无效、被禁用或已失效/);
        assert.equal(error.message.includes(TEST_KEY), false);
        return true;
      },
    );
  }
});

test("provider.models hook keeps non-auth 403 responses as fallback instead of expiring the account", async () => {
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    if (target.pathname === "/v1/models") {
      return jsonResponse({ error: { message: "Forbidden", code: "forbidden" } }, 403);
    }
    return jsonResponse({ error: { message: "Forbidden", code: "forbidden" } }, 403);
  };
  const plugin = await DtmaasPlugin({}, { fetchImpl });
  const fallback = await plugin.provider.models(
    { id: "dtmaas", models: { old: { id: "old" } } },
    { auth: AUTH },
  );
  assert.deepEqual(Object.keys(fallback), ["old"]);
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  assert.match(fallback[Symbol.for("magpie.fellBackWhy")], /HTTP 403/);
});

test("provider.models hook returns previous models when no auth is available", async () => {
  const plugin = await DtmaasPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const previous = { old: { id: "old" } };
  assert.equal(await plugin.provider.models({ id: "dtmaas", models: previous }, {}), previous);
  assert.equal(await plugin.provider.models({ id: "dtmaas", models: previous }, { auth: { type: "api", key: "" } }), previous);
});

test("provider.models hook re-reads Magpie option switches and baseURL on each call", async () => {
  let live = { include_free_tag: false };
  const seen = [];
  const fetchImpl = async (url) => {
    const target = urlOf(url);
    seen.push(target.href);
    if (target.pathname.endsWith("/models") && target.pathname === "/v1/models") {
      return jsonResponse({ data: [modelItem("chat-model")], has_more: false });
    }
    if (target.pathname === "/api/v1/model-service/public/page-list") {
      if (target.searchParams.get("free") === "true") return catalogPage([catalogItem("chat-model")], 1);
      return catalogPage([catalogItem("chat-model")], 1);
    }
    throw new Error(`unexpected ${target.href}`);
  };
  const plugin = await DtmaasPlugin(
    { magpie: { options: (id) => (id === "dtmaas" ? live : {}) } },
    { fetchImpl },
  );

  const first = await plugin.provider.models({ id: "dtmaas", models: {} }, { auth: AUTH });
  assert.equal("free" in first["chat-model"], false);

  live = { include_free_tag: true, base_url: "https://proxy.example.com/v1" };
  const second = await plugin.provider.models({ id: "dtmaas", models: {} }, { auth: AUTH });
  assert.equal(second["chat-model"].free, true);
  assert.equal(second["chat-model"].api.url, "https://proxy.example.com/v1");
  assert.equal(seen.some((href) => href.startsWith("https://proxy.example.com/v1/")), true);
});
