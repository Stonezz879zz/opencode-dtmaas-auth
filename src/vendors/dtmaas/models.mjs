// Model discovery, public catalog enrichment and OpenCode/Magpie model shaping.

import {
  ANTHROPIC_MODEL_PATH,
  CATALOG_PAGE_SIZE,
  DEFAULT_MODEL_LIMIT,
  FREE_TAG,
  MAX_CATALOG_PAGES,
  MAX_MODEL_PAGES,
  MODEL_PAGE_LIMIT,
  MODALITY_KEYS,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import { modelEndpoints } from "./config.mjs";
import { DtmaasError, fetchJson, isObject, toNumber } from "./http.mjs";

export function apiHeaders(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
}

function endpointName(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return String(url);
  }
}

/**
 * Anthropic-compatible model list (GET /v1/models): cursor paginated and
 * richer than the OpenAI-compatible list (display_name, limits, created_at).
 */
export async function fetchAnthropicModels(
  apiKey,
  endpointUrl,
  { fetchImpl, timeoutMs, signal } = {},
) {
  const models = [];
  let afterId = "";

  for (let page = 0; page < MAX_MODEL_PAGES; page++) {
    const url = new URL(endpointUrl);
    url.searchParams.set("limit", String(MODEL_PAGE_LIMIT));
    if (afterId) url.searchParams.set("after_id", afterId);

    const { json } = await fetchJson(fetchImpl, url.href, {
      headers: apiHeaders(apiKey),
      timeoutMs,
      signal,
      secrets: [apiKey],
    });

    if (!isObject(json) || !Array.isArray(json.data)) {
      throw new DtmaasError("DTMaaS /v1/models 返回格式异常（缺少 data 数组）", { kind: "format" });
    }
    models.push(...json.data);

    const hasMore = json.has_more === true;
    const lastId = typeof json.last_id === "string" ? json.last_id.trim() : "";
    if (!hasMore || !lastId || lastId === afterId) break;
    afterId = lastId;
  }

  return models;
}

/**
 * OpenAI-compatible model list (GET /compatible-mode/v1/models): one request
 * returns the complete list accessible to the API key.
 */
export async function fetchOpenAIModels(apiKey, endpointUrl, { fetchImpl, timeoutMs, signal } = {}) {
  const { json } = await fetchJson(fetchImpl, endpointUrl, {
    headers: apiHeaders(apiKey),
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (!isObject(json) || !Array.isArray(json.data)) {
    throw new DtmaasError("DTMaaS 兼容模式模型列表返回格式异常（缺少 data 数组）", { kind: "format" });
  }
  return json.data;
}

/**
 * Lists the models accessible to an API key. The richer Anthropic-compatible
 * list is tried first and the OpenAI-compatible list is the fallback. An auth
 * failure (401 / disabled key) aborts immediately so the host can mark the
 * account as expired; transport/5xx failures try the next endpoint.
 */
export async function listAccessibleModels(
  apiKey,
  apiBaseURL,
  { fetchImpl, timeoutMs, signal } = {},
) {
  const endpoints = modelEndpoints(apiBaseURL);
  const errors = [];
  let emptyResult = null;

  for (const endpoint of endpoints) {
    try {
      const models =
        endpoint.kind === "anthropic"
          ? await fetchAnthropicModels(apiKey, endpoint.url, { fetchImpl, timeoutMs, signal })
          : await fetchOpenAIModels(apiKey, endpoint.url, { fetchImpl, timeoutMs, signal });

      if (models.length) {
        return { models, source: endpoint.kind, endpoint: endpoint.url };
      }
      emptyResult ??= { models: [], source: endpoint.kind, endpoint: endpoint.url };
    } catch (error) {
      if (error instanceof DtmaasError && error.kind === "auth") throw error;
      if (error?.name === "AbortError" && signal?.aborted) throw error;
      errors.push(`${endpointName(endpoint.url)}：${error?.message ?? error}`);
    }
  }

  if (emptyResult) return emptyResult;

  const message = errors.length ? errors.join("；") : "没有可用的模型列表端点";
  const kind = errors.length && errors.every((item) => /无法连接 DTMaaS|超时/.test(item)) ? "network" : "upstream";
  throw new DtmaasError(`DTMaaS 模型列表获取失败：${message}`, { kind });
}

function publicCatalogUrl(consoleBaseURL, page, extraParams = {}) {
  const url = new URL(`${consoleBaseURL.replace(/\/+$/, "")}/api/v1/model-service/public/page-list`);
  url.searchParams.set("page", String(page));
  url.searchParams.set("pageSize", String(CATALOG_PAGE_SIZE));
  for (const [key, value] of Object.entries(extraParams)) url.searchParams.set(key, String(value));
  return url.href;
}

function publicHeaders() {
  return { Accept: "application/json", "User-Agent": USER_AGENT };
}

/**
 * Reads the public DTMaaS model marketplace (no auth required). The catalog
 * carries display names, context/output limits, input/output modalities and
 * model types used to enrich and filter the account's API list.
 */
export async function fetchPublicCatalog({ fetchImpl, consoleBaseURL, timeoutMs, signal } = {}) {
  const byName = new Map();
  const byLowerName = new Map();
  let total;

  for (let page = 1; page <= MAX_CATALOG_PAGES; page++) {
    const { json } = await fetchJson(fetchImpl, publicCatalogUrl(consoleBaseURL, page), {
      headers: publicHeaders(),
      timeoutMs,
      signal,
    });
    const data = json?.data ?? json;
    const items = data?.items;
    if (!Array.isArray(items)) {
      throw new DtmaasError("DTMaaS 模型市场公开目录返回格式异常", { kind: "format" });
    }
    total ??= toNumber(data.total);

    let added = 0;
    for (const item of items) {
      if (!isObject(item) || typeof item.name !== "string" || !item.name.trim()) continue;
      const name = item.name.trim();
      const lower = name.toLowerCase();
      if (byName.has(name) || byLowerName.has(lower)) continue;
      byName.set(name, item);
      byLowerName.set(lower, item);
      added++;
    }

    if (items.length < CATALOG_PAGE_SIZE) break;
    if (total !== undefined && byLowerName.size >= total) break;
    if (page > 1 && added === 0) break;
  }

  return { byName, byLowerName, items: [...byName.values()], total };
}

/**
 * Reads the marketplace's current free-model filter. Failures are handled by
 * the caller so a free-tag refresh never breaks the model list.
 */
export async function fetchFreeModelNames({ fetchImpl, consoleBaseURL, timeoutMs, signal } = {}) {
  const names = new Set();
  let total;

  for (let page = 1; page <= MAX_CATALOG_PAGES; page++) {
    const { json } = await fetchJson(
      fetchImpl,
      publicCatalogUrl(consoleBaseURL, page, { free: "true" }),
      { headers: publicHeaders(), timeoutMs, signal },
    );
    const data = json?.data ?? json;
    const items = data?.items;
    if (!Array.isArray(items)) {
      throw new DtmaasError("DTMaaS 免费模型目录返回格式异常", { kind: "format" });
    }
    total ??= toNumber(data.total);

    let added = 0;
    for (const item of items) {
      if (!isObject(item) || typeof item.name !== "string" || !item.name.trim()) continue;
      const lower = item.name.trim().toLowerCase();
      if (names.has(lower)) continue;
      names.add(lower);
      added++;
    }

    if (items.length < CATALOG_PAGE_SIZE) break;
    if (total !== undefined && page * CATALOG_PAGE_SIZE >= total) break;
    if (page > 1 && added === 0) break;
  }

  return names;
}

export function catalogLookup(catalog, id) {
  if (!catalog) return undefined;
  return catalog.byName?.get(id) ?? catalog.byLowerName?.get(String(id).toLowerCase());
}

/**
 * Uses the public marketplace metadata to decide whether a model is clearly a
 * non-chat model (image/video/audio generation, embeddings, reranking or
 * decision models). Unknown models are kept: /v1/models already scopes the
 * list to the API key.
 */
export function isKnownNonChat(info) {
  if (!isObject(info)) return false;

  const tags = Array.isArray(info.tagList) ? info.tagList : [];
  const tagKeys = (type) =>
    tags
      .filter((tag) => isObject(tag) && tag.type === type)
      .map((tag) => String(tag.key ?? "").toUpperCase());

  const outputs = tagKeys("OUTPUT_TYPE");
  if (outputs.length && !(outputs.includes("TEXT") && outputs.every((key) => key === "TEXT"))) return true;

  const inputs = tagKeys("INPUT_TYPE");
  if (inputs.length && !inputs.includes("TEXT")) return true;

  const types = [info.type, ...(Array.isArray(info.typeList) ? info.typeList : [])]
    .filter(Boolean)
    .map((type) => String(type).toUpperCase());
  if (
    types.some((type) =>
      /(IMAGE_GENERATE|VIDEO_GENERATE|AUDIO_GENERATE|SPEECH|TTS|ASR|EMBED|RERANK|DECISION|MODERATION)/.test(type),
    )
  ) {
    return true;
  }

  return false;
}

const INPUT_MODALITY_MAP = Object.freeze({
  TEXT: "text",
  IMAGE: "image",
  AUDIO: "audio",
  VIDEO: "video",
  FILE: "pdf",
  PDF: "pdf",
  DOCUMENT: "pdf",
});

export function inputModalities(catalogInfo) {
  const found = new Set();
  if (isObject(catalogInfo) && Array.isArray(catalogInfo.tagList)) {
    for (const tag of catalogInfo.tagList) {
      if (!isObject(tag) || tag.type !== "INPUT_TYPE") continue;
      const mapped = INPUT_MODALITY_MAP[String(tag.key ?? "").toUpperCase()];
      if (mapped) found.add(mapped);
    }
  }
  const list = MODALITY_KEYS.filter((key) => found.has(key));
  return list.length ? list : ["text"];
}

function dateFromValue(value) {
  if (typeof value === "string") {
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    if (/^\d{10,13}$/.test(text)) return dateFromValue(Number(text));
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
    return "";
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const date = new Date(value > 1e12 ? value : value * 1000);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }
  return "";
}

function releaseDateOf(apiModel, catalogInfo) {
  for (const value of [
    apiModel.created_at,
    apiModel.created,
    apiModel.release_date,
    catalogInfo?.publishedTime,
    catalogInfo?.createdTime,
  ]) {
    const date = dateFromValue(value);
    if (date) return date;
  }
  return "";
}

function positiveLimit(...values) {
  for (const value of values) {
    const number = toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

/**
 * Turns one DTMaaS API model into an OpenCode/Magpie provider model.
 */
export function normalizeModel(
  apiModel,
  { catalogInfo, isFree = false, baseURL, includeFreeTag = true } = {},
) {
  if (!isObject(apiModel)) return null;
  const id = String(apiModel.id ?? "").trim();
  if (!id) return null;

  const catalog = isObject(catalogInfo) ? catalogInfo : {};
  const name =
    String(apiModel.display_name || apiModel.name || catalog.displayName || id).trim() || id;

  const context = positiveLimit(
    apiModel.max_input_tokens,
    apiModel.context_length,
    apiModel.context_window,
    catalog.contextLength,
  ) ?? DEFAULT_MODEL_LIMIT.context;
  const output = positiveLimit(
    apiModel.max_tokens,
    apiModel.max_output_tokens,
    apiModel.max_output,
    catalog.maxTokens,
    catalog.maxCompletionTokens,
  ) ?? DEFAULT_MODEL_LIMIT.output;

  const apiModalities = Array.isArray(apiModel.modalities?.input)
    ? apiModel.modalities.input.map((item) => String(item).toLowerCase())
    : [];
  let input = ["text"];
  if (isObject(catalogInfo)) {
    input = inputModalities(catalogInfo);
  } else if (apiModalities.length) {
    input = MODALITY_KEYS.filter((key) => apiModalities.includes(key));
    if (!input.length) input = ["text"];
  }

  const attachment = input.some((kind) => kind !== "text");
  const params = isObject(catalog.supportedParametersDefaultValue)
    ? catalog.supportedParametersDefaultValue
    : null;
  const temperature = typeof params?.temperature?.enable === "boolean" ? params.temperature.enable : true;
  const reasoning = params?.enable_thinking?.enable === true;

  const model = {
    id,
    name,
    limit: { context, output },
    reasoning,
    tool_call: true,
    attachment,
    temperature,
    structured_output: false,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature,
      reasoning,
      attachment,
      toolcall: true,
      input: Object.fromEntries(MODALITY_KEYS.map((kind) => [kind, input.includes(kind)])),
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: {
      input: 0,
      output: 0,
      cache_read: 0,
      cache_write: 0,
      cache: { read: 0, write: 0 },
    },
    release_date: releaseDateOf(apiModel, catalog),
    variants: {},
    reasoning_options: [],
    status: "active",
    api: { id, url: baseURL, npm: NPM },
  };

  if (includeFreeTag && isFree) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

/**
 * Builds the provider.models map from the account's accessible models.
 * `freeNames === null` means the free-list refresh failed: keep the previous
 * free marker or derive it from the catalog's zero discount rate.
 */
export function buildProviderModels(
  apiModels,
  { catalog = null, freeNames = null, previous = {}, baseURL, options },
) {
  const result = {};
  for (const apiModel of Array.isArray(apiModels) ? apiModels : []) {
    if (!isObject(apiModel)) continue;
    const id = String(apiModel.id ?? "").trim();
    if (!id) continue;

    const catalogInfo = options.usePublicCatalog ? catalogLookup(catalog, id) : undefined;
    if (options.usePublicCatalog && !options.includeNonChat && catalogInfo && isKnownNonChat(catalogInfo)) {
      continue;
    }

    let isFree = false;
    if (options.includeFreeTag) {
      if (freeNames instanceof Set) isFree = freeNames.has(id.toLowerCase());
      else if (catalogInfo && toNumber(catalogInfo.minDiscountRate) === 0) isFree = true;
      else isFree = Boolean(previous?.[id]?.free);
    }

    const model = normalizeModel(apiModel, {
      catalogInfo,
      isFree,
      baseURL,
      includeFreeTag: options.includeFreeTag,
    });
    if (model) result[model.id] = model;
  }
  return result;
}

/**
 * Full model-list pipeline for one account: accessible models + public catalog
 * + free flags. Catalog/free lookup failures never discard the accessible list.
 */
export async function listModelsForAccount(
  apiKey,
  { fetchImpl, apiBaseURL, consoleBaseURL, options, previousModels = {}, signal },
) {
  const accessiblePromise = listAccessibleModels(apiKey, apiBaseURL, {
    fetchImpl,
    timeoutMs: options.timeoutMs,
    signal,
  });
  const catalogPromise = options.usePublicCatalog
    ? fetchPublicCatalog({
        fetchImpl,
        consoleBaseURL,
        timeoutMs: options.timeoutMs,
        signal,
      }).catch(() => null)
    : Promise.resolve(null);
  const freePromise = options.includeFreeTag
    ? fetchFreeModelNames({
        fetchImpl,
        consoleBaseURL,
        timeoutMs: options.timeoutMs,
        signal,
      }).catch(() => null)
    : Promise.resolve(null);

  const [accessible, catalog, freeNames] = await Promise.all([
    accessiblePromise,
    catalogPromise,
    freePromise,
  ]);

  const models = buildProviderModels(accessible.models, {
    catalog,
    freeNames,
    previous: previousModels,
    baseURL: apiBaseURL,
    options,
  });

  return { models, source: accessible.source, accessibleCount: accessible.models.length };
}

export { ANTHROPIC_MODEL_PATH, MODEL_PAGE_LIMIT };
