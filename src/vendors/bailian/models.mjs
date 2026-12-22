// Bailian model discovery (GET {apiRoot}/api/v1/models and OpenAI-style
// GET {baseURL}/models), metadata normalization and Magpie model shaping.

import {
  CODING_PLAN_TAG,
  DEFAULT_MODEL_LIMIT,
  MAX_MODEL_PAGES,
  MODEL_PAGE_SIZE,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import { isKnownNonChat, lookupModelSpec } from "./catalog.mjs";
import {
  BailianError,
  fetchJson,
  isAuthCode,
  isObject,
  parseErrorPayload,
  sanitizeMessage,
  toNumber,
} from "./http.mjs";

export function apiHeaders(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
}

export function openAIModelsUrl(baseURL) {
  return `${String(baseURL).replace(/\/+$/, "")}/models`;
}

export function bailianModelsUrl(apiRoot, pageNo = 1, pageSize = MODEL_PAGE_SIZE) {
  const url = new URL(`${String(apiRoot).replace(/\/+$/, "")}/api/v1/models`);
  url.searchParams.set("page_no", String(pageNo));
  url.searchParams.set("page_size", String(pageSize));
  url.searchParams.set("language", "zh-CN");
  return url.href;
}

function envelopeError(json, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, "");
  const code = sanitizeMessage(parsed.code, secrets);
  const detail = sanitizeMessage(parsed.message, secrets);
  if (isAuthCode(parsed.code)) {
    return new BailianError(`阿里云百炼拒绝了请求${code ? ` [${code}]` : ""}${detail ? `：${detail}` : ""}`, {
      kind: "auth",
      code,
      detail,
    });
  }
  return new BailianError(`阿里云百炼返回错误${code ? ` [${code}]` : ""}${detail ? `：${detail}` : ""}`, {
    kind: "http",
    code,
    detail,
  });
}

/**
 * Fetches the official Bailian model list:
 *   GET {apiRoot}/api/v1/models?page_no=N&page_size=50&language=zh-CN
 *   -> { success: true, output: { total, page_no, page_size, models: [...] } }
 */
export async function fetchBailianModels(apiKey, apiRoot, { fetchImpl, timeoutMs, signal, pageSize = MODEL_PAGE_SIZE } = {}) {
  const models = [];
  for (let pageNo = 1; pageNo <= MAX_MODEL_PAGES; pageNo++) {
    const { json } = await fetchJson(fetchImpl, bailianModelsUrl(apiRoot, pageNo, pageSize), {
      headers: apiHeaders(apiKey),
      timeoutMs,
      signal,
      secrets: [apiKey],
    });
    if (json.success === false || (json.code && !json.output)) {
      throw envelopeError(json, { secrets: [apiKey] });
    }
    const output = isObject(json.output) ? json.output : json;
    const page = Array.isArray(output.models) ? output.models : Array.isArray(json.models) ? json.models : null;
    if (!page) {
      throw new BailianError("阿里云百炼模型列表返回格式异常（缺少 output.models 数组）", { kind: "format" });
    }
    models.push(...page.filter(isObject));
    const total = toNumber(output.total);
    if (!page.length || page.length < pageSize) break;
    if (total !== undefined && models.length >= total) break;
  }
  return models;
}

/** Fetches an OpenAI-style model list (Coding Plan / Token Plan hosts). */
export async function fetchOpenAIModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal } = {}) {
  const { json } = await fetchJson(fetchImpl, openAIModelsUrl(baseURL), {
    headers: apiHeaders(apiKey),
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (json.error) throw envelopeError(json, { secrets: [apiKey] });
  if (!isObject(json) || !Array.isArray(json.data)) {
    throw new BailianError("阿里云百炼 /models 返回格式异常（缺少 data 数组）", { kind: "format" });
  }
  return json.data.filter(isObject);
}

function positiveLimit(...values) {
  for (const value of values) {
    const number = toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

function dateFromValue(value) {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "";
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

const MODALITY_ORDER = ["text", "image", "audio", "video", "pdf"];
const MODALITY_MAP = Object.freeze({
  text: "text",
  image: "image",
  audio: "audio",
  video: "video",
  pdf: "pdf",
  file: "pdf",
});

function inputModalitiesOf(item, spec) {
  const found = new Set();
  const meta = isObject(item.inference_metadata) ? item.inference_metadata : {};
  for (const value of Array.isArray(meta.request_modality) ? meta.request_modality : []) {
    const mapped = MODALITY_MAP[String(value).trim().toLowerCase()];
    if (mapped) found.add(mapped);
  }
  const caps = Array.isArray(item.capabilities) ? item.capabilities.map((cap) => String(cap)) : [];
  if (caps.includes("VU")) {
    found.add("image");
    found.add("video");
  }
  if (spec?.vision) found.add("image");
  if (!found.size || (caps.includes("TG") && !caps.includes("VU") && !meta.request_modality)) found.add("text");
  return MODALITY_ORDER.filter((key) => found.has(key));
}

function buildModel({
  id,
  name,
  context,
  output,
  input,
  reasoning,
  toolCall,
  structured,
  releaseDate,
  baseURL,
  tag,
}) {
  const vision = input.some((kind) => kind !== "text");
  const model = {
    id,
    name,
    limit: { context, output },
    reasoning,
    tool_call: toolCall,
    attachment: vision,
    temperature: true,
    structured_output: structured,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: vision,
      toolcall: toolCall,
      input: {
        text: input.includes("text"),
        image: input.includes("image"),
        audio: input.includes("audio"),
        video: input.includes("video"),
        pdf: input.includes("pdf"),
      },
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
    release_date: releaseDate || "",
    variants: {},
    reasoning_options: [],
    status: "active",
    api: { id, url: baseURL, npm: NPM },
  };
  if (tag) model.tag = tag;
  return model;
}

/**
 * Normalizes one official /api/v1/models item:
 *   { model, name, provider, capabilities[], features[], model_info{...},
 *     inference_metadata{request_modality[], response_modality[]},
 *     prices[], published_time }
 */
export function normalizeBailianModel(item, { baseURL, options = {}, tag = "" } = {}) {
  if (!isObject(item)) return null;
  const id = String(item.model ?? item.id ?? "").trim();
  if (!id) return null;
  if (!options.includeNonChat && isKnownNonChat(item)) return null;

  const spec = lookupModelSpec(id);
  const info = isObject(item.model_info) ? item.model_info : {};
  const context = positiveLimit(info.context_window, info.max_input_tokens, spec?.context) ?? DEFAULT_MODEL_LIMIT.context;
  const output = positiveLimit(info.max_output_tokens, spec?.output) ?? DEFAULT_MODEL_LIMIT.output;
  const input = inputModalitiesOf(item, spec);
  const caps = Array.isArray(item.capabilities) ? item.capabilities.map((cap) => String(cap)) : [];
  const features = Array.isArray(item.features) ? item.features.map((feature) => String(feature)) : [];
  const reasoning = caps.includes("Reasoning") || Boolean(spec?.reasoning);
  const toolCall = features.length ? features.includes("function-calling") : spec?.tool !== false;
  const structured = features.length ? features.includes("structured-outputs") : Boolean(spec?.structured);
  const name = String(item.name ?? "").trim() || spec?.name || id;

  return buildModel({
    id,
    name,
    context,
    output,
    input: input.length ? input : ["text"],
    reasoning,
    toolCall,
    structured,
    releaseDate: dateFromValue(item.published_time) || dateFromValue(item.created),
    baseURL,
    tag,
  });
}

/**
 * Normalizes one OpenAI-style /models item (Coding Plan / Token Plan host):
 *   { id, object, name, created, ownedBy }
 */
export function normalizeOpenAIModel(item, { baseURL, options = {}, tag = "" } = {}) {
  if (!isObject(item)) return null;
  const id = String(item.id ?? "").trim();
  if (!id) return null;
  if (!options.includeNonChat && isKnownNonChat(item)) return null;
  const spec = lookupModelSpec(id);
  const input = spec?.vision ? ["text", "image"] : ["text"];
  const name = String(item.name ?? "").trim() || spec?.name || id;
  return buildModel({
    id,
    name,
    context: positiveLimit(spec?.context) ?? DEFAULT_MODEL_LIMIT.context,
    output: positiveLimit(spec?.output) ?? DEFAULT_MODEL_LIMIT.output,
    input,
    reasoning: Boolean(spec?.reasoning),
    toolCall: spec?.tool !== false,
    structured: Boolean(spec?.structured),
    releaseDate: dateFromValue(item.created) || dateFromValue(item.created_at),
    baseURL,
    tag,
  });
}

export function buildProviderModels(items, { mode = "bailian", baseURL, options = {}, tag = "" } = {}) {
  const normalize = mode === "openai" ? normalizeOpenAIModel : normalizeBailianModel;
  const result = {};
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!isObject(item)) continue;
    const id = String(mode === "openai" ? item.id ?? "" : item.model ?? item.id ?? "").trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const model = normalize(item, { baseURL, options, tag });
    if (model) result[model.id] = model;
  }
  return result;
}

/**
 * Lists models for one Bailian account.
 *  - /compatible-mode/v1 bases: official /api/v1/models first, then /models;
 *  - /v1 (Coding Plan / Token Plan) bases: /models first, then /api/v1/models.
 * Auth failures abort immediately; other failures try the next strategy.
 */
export async function listModelsForAccount(apiKey, { baseURL, options, fetchImpl, timeoutMs, signal, isCodingPlan = false } = {}) {
  const parsed = new URL(baseURL);
  const path = parsed.pathname.replace(/\/+$/, "");
  const apiRoot = parsed.origin;
  const compatibleMode = path.endsWith("/compatible-mode/v1");
  const tag = isCodingPlan || /^coding(\.|-)/i.test(parsed.hostname) ? CODING_PLAN_TAG : "";

  const strategies = compatibleMode
    ? [
        { mode: "bailian", run: () => fetchBailianModels(apiKey, apiRoot, { fetchImpl, timeoutMs, signal }) },
        { mode: "openai", run: () => fetchOpenAIModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal }) },
      ]
    : [
        { mode: "openai", run: () => fetchOpenAIModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal }) },
        { mode: "bailian", run: () => fetchBailianModels(apiKey, apiRoot, { fetchImpl, timeoutMs, signal }) },
      ];

  const errors = [];
  for (const strategy of strategies) {
    try {
      const items = await strategy.run();
      return {
        models: buildProviderModels(items, { mode: strategy.mode, baseURL, options, tag }),
        source: strategy.mode,
        accessibleCount: items.length,
      };
    } catch (error) {
      if (error?.kind === "auth") throw error;
      if (error?.name === "AbortError" && signal?.aborted) throw error;
      errors.push(`${strategy.mode}: ${sanitizeMessage(error?.message ?? error, [apiKey])}`);
    }
  }
  throw new BailianError(`阿里云百炼模型列表获取失败：${errors.join("；")}`, {
    kind: errors.every((message) => /timeout|无法连接|超时/.test(message)) ? "network" : "upstream",
  });
}
