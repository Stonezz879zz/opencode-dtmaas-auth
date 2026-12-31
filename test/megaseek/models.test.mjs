import test from "node:test";
import assert from "node:assert/strict";

import { CHAT_MODEL } from "../../src/vendors/megaseek/constants.mjs";
import {
  builtinModelCatalog,
  buildProviderModels,
  fetchMegaseekModels,
  listModelsForAccount,
  modelListFromPayload,
  modelsUrl,
  normalizeOpenAIModel,
} from "../../src/vendors/megaseek/models.mjs";
import { API_BASE, TEST_KEY, jsonResponse, openAIError } from "./helpers.mjs";

test("normalizeOpenAIModel maps the known chat model with limits and capabilities", () => {
  const model = normalizeOpenAIModel({ id: CHAT_MODEL, object: "model", owned_by: "megaseek" }, { baseURL: API_BASE });
  assert.equal(model.id, "deepseek-v4.1-flash");
  assert.equal(model.name, "DeepSeek V4.1 Flash");
  assert.deepEqual(model.limit, { context: 200_000, output: 65_536 });
  assert.equal(model.reasoning, false);
  assert.equal(model.tool_call, true);
  assert.equal(model.attachment, false);
  assert.equal(model.structured_output, false);
  assert.deepEqual(model.modalities, { input: ["text"], output: ["text"] });
  assert.deepEqual(model.capabilities.input, { text: true, image: false, audio: false, video: false, pdf: false });
  assert.equal(model.capabilities.toolcall, true);
  assert.deepEqual(model.cost, {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    cache: { read: 0, write: 0 },
  });
  assert.deepEqual(model.api, { id: CHAT_MODEL, url: API_BASE, npm: "@ai-sdk/openai-compatible" });
  assert.equal(model.status, "active");
});

test("an unknown model id borrows the chat shape instead of disappearing", () => {
  const model = normalizeOpenAIModel({ id: "deepseek-v4.2-flash", object: "model" }, { baseURL: API_BASE });
  assert.equal(model.id, "deepseek-v4.2-flash");
  assert.equal(model.name, "deepseek-v4.2-flash");
  assert.deepEqual(model.limit, { context: 200_000, output: 65_536 });
  assert.equal(model.tool_call, true);
  assert.deepEqual(model.modalities, { input: ["text"], output: ["text"] });
  assert.equal(model.api.url, API_BASE);

  assert.equal(normalizeOpenAIModel({}, { baseURL: API_BASE }), null);
  assert.equal(normalizeOpenAIModel(null, { baseURL: API_BASE }), null);
});

test("non-chat ids are filtered unless explicitly included, and duplicates collapse", () => {
  const built = buildProviderModels(
    [
      { id: CHAT_MODEL },
      { id: "DeepSeek-V4.1-Flash" },
      { id: "megaseek-embedding-v1" },
      { id: "deepseek-rerank" },
      { id: "" },
    ],
    { baseURL: API_BASE },
  );
  assert.deepEqual(Object.keys(built), ["deepseek-v4.1-flash"]);

  const all = buildProviderModels(
    [
      { id: CHAT_MODEL },
      { id: "megaseek-embedding-v1" },
    ],
    { baseURL: API_BASE, includeNonChat: true },
  );
  assert.deepEqual(Object.keys(all).sort(), ["deepseek-v4.1-flash", "megaseek-embedding-v1"]);
});

test("builtinModelCatalog holds the single built-in chat model", () => {
  const catalog = builtinModelCatalog(API_BASE);
  assert.deepEqual(Object.keys(catalog), ["deepseek-v4.1-flash"]);
  assert.equal(catalog[CHAT_MODEL].limit.context, 200_000);
  assert.equal(catalog[CHAT_MODEL].api.url, API_BASE);
});

test("modelListFromPayload accepts the OpenAI shape and tolerates odd payloads", () => {
  assert.deepEqual(modelListFromPayload({ data: [{ id: "a" }] }), [{ id: "a" }]);
  assert.deepEqual(modelListFromPayload({ models: [{ id: "b" }] }), [{ id: "b" }]);
  assert.deepEqual(modelListFromPayload([{ id: "c" }]), [{ id: "c" }]);
  assert.equal(modelListFromPayload({ ok: true }), null);
  assert.equal(modelsUrl("https://api.megaseek.dev/v1/"), "https://api.megaseek.dev/v1/models");
});

test("fetchMegaseekModels sends Bearer auth and User-Agent, and maps errors", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    return jsonResponse({ data: [{ id: CHAT_MODEL, object: "model", created: 1, owned_by: "megaseek" }] });
  };
  const items = await fetchMegaseekModels(TEST_KEY, API_BASE, { fetchImpl, timeoutMs: 2000 });
  assert.equal(items.length, 1);
  assert.equal(calls[0].url, `${API_BASE}/models`);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${TEST_KEY}`);
  assert.equal(calls[0].headers.get("accept"), "application/json");
  assert.match(calls[0].headers.get("user-agent"), /^magpie-megaseek\//);

  await assert.rejects(
    () => fetchMegaseekModels(TEST_KEY, API_BASE, { fetchImpl: async () => openAIError(401, "invalid_api_key", "bad key"), timeoutMs: 2000 }),
    (error) => {
      assert.equal(error.kind, "auth");
      assert.equal(String(error.message).includes(TEST_KEY), false);
      return true;
    },
  );
  await assert.rejects(
    () => fetchMegaseekModels(TEST_KEY, API_BASE, { fetchImpl: async () => jsonResponse({ error: { message: "boom" } }, 500), timeoutMs: 2000 }),
    (error) => {
      assert.equal(error.kind, "upstream");
      return true;
    },
  );
  await assert.rejects(
    () => fetchMegaseekModels(TEST_KEY, API_BASE, { fetchImpl: async () => jsonResponse({ ok: true }), timeoutMs: 2000 }),
    (error) => {
      assert.equal(error.kind, "format");
      return true;
    },
  );
});

test("listModelsForAccount falls back to the built-in chat model when the list is empty", async () => {
  const listed = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    fetchImpl: async () => jsonResponse({ data: [{ id: CHAT_MODEL }] }),
    timeoutMs: 2000,
  });
  assert.deepEqual(Object.keys(listed.models), ["deepseek-v4.1-flash"]);
  assert.equal(listed.accessibleCount, 1);

  const empty = await listModelsForAccount(TEST_KEY, {
    baseURL: API_BASE,
    fetchImpl: async () => jsonResponse({ data: [] }),
    timeoutMs: 2000,
  });
  assert.deepEqual(Object.keys(empty.models), ["deepseek-v4.1-flash"]);
  assert.equal(empty.accessibleCount, 0);
});
