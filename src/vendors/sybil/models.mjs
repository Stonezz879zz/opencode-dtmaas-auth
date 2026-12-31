// Sybil model discovery (GET {baseURL}/models), normalization and Magpie
// model shaping.

import {
  DEFAULT_CONTEXT_TOKENS,
  DEFAULT_OUTPUT_TOKENS,
  FREE_TAG,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import { MODEL_SPECS, displayNameOf, inferCapabilities, isKnownNonChat, lookupModelSpec } from "./catalog.mjs";
import {
  SybilError,
  fetchJson,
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

export function modelsUrl(baseURL) {
  return `${String(baseURL).replace(/\/+$/, "")}/models`;
}

function positiveLimit(...values) {
  for (const value of values) {
    const number = toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

function buildModel({
  id,
  name,
  context,
  output,
  reasoning = false,
  toolCall = true,
  structured = false,
  vision = false,
  free = false,
  baseURL,
}) {
  const input = vision ? ["text", "image"] : ["text"];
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
        text: true,
        image: vision,
        audio: false,
        video: false,
        pdf: false,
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
    release_date: "",
    variants: {},
    reasoning_options: [],
    status: "active",
    api: { id, url: baseURL, npm: NPM },
  };
  if (free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

/**
 * Normalizes one Sybil /v1/models item:
 *   { id, object, created, owned_by, context_length, native_preview, unbilled,
 *     modality?, endpoints?, availability?, pricing? }
 */
export function normalizeSybilModel(item, { baseURL, includeNonChat = false } = {}) {
  if (!isObject(item)) return null;
  const id = String(item.id ?? "").trim();
  if (!id) return null;
  if (!includeNonChat && isKnownNonChat(item)) return null;

  const spec = lookupModelSpec(id);
  const inferred = inferCapabilities(id);
  const context = positiveLimit(item.context_length, item.contextLength, spec?.context) ?? DEFAULT_CONTEXT_TOKENS;
  const output = positiveLimit(spec?.output) ?? Math.min(context, DEFAULT_OUTPUT_TOKENS);
  const reasoning = spec?.reasoning !== undefined ? spec.reasoning : inferred.reasoning;
  const toolCall = spec?.tool !== undefined ? spec.tool : inferred.tool;
  const vision = spec?.vision !== undefined ? spec.vision : inferred.vision;
  const structured = Boolean(spec?.structured);
  const free = item.unbilled === true;

  return buildModel({
    id,
    name: displayNameOf(id),
    context,
    output,
    reasoning,
    toolCall,
    structured,
    vision,
    free,
    baseURL,
  });
}

/** The featured built-in catalog as full Magpie models. */
export function builtinModelCatalog(baseURL) {
  const models = {};
  for (const spec of MODEL_SPECS.values()) {
    const model = buildModel({
      id: spec.id,
      name: spec.name,
      context: spec.context || DEFAULT_CONTEXT_TOKENS,
      output: spec.output || Math.min(spec.context || DEFAULT_CONTEXT_TOKENS, DEFAULT_OUTPUT_TOKENS),
      reasoning: spec.reasoning,
      toolCall: spec.tool,
      structured: spec.structured,
      vision: spec.vision,
      free: true,
      baseURL,
    });
    models[model.id] = model;
  }
  return models;
}

export function modelListFromPayload(json) {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.models)) return json.models;
  return null;
}

export function buildProviderModels(items, { baseURL, includeNonChat = false } = {}) {
  const result = {};
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!isObject(item)) continue;
    const id = String(item.id ?? "").trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const model = normalizeSybilModel(item, { baseURL, includeNonChat });
    if (model) result[model.id] = model;
  }
  return result;
}

function envelopeError(json, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, "");
  const code = sanitizeMessage(parsed.code, secrets);
  const detail = sanitizeMessage(parsed.message, secrets);
  const suffix = detail ? `：${detail}` : "";
  if (parsed.code === "401" || parsed.code === "403" || parsed.errorType === "authentication") {
    return new SybilError(`Sybil 拒绝了请求${code ? ` [${code}]` : ""}${suffix}`, {
      kind: "auth",
      code,
      detail,
    });
  }
  return new SybilError(`Sybil 返回错误${code ? ` [${code}]` : ""}${suffix}`, {
    kind: "http",
    code,
    detail,
  });
}

/** GET {baseURL}/models — public on Sybil, but the account's key is sent when present. */
export async function fetchSybilModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal } = {}) {
  const { json } = await fetchJson(fetchImpl, modelsUrl(baseURL), {
    headers: apiHeaders(apiKey),
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (json?.error) throw envelopeError(json, { secrets: [apiKey] });
  const items = modelListFromPayload(json);
  if (!items) {
    throw new SybilError("Sybil /models 返回格式异常（缺少 data 数组）", { kind: "format" });
  }
  return items.filter(isObject);
}

/** Lists models for one Sybil account; falls back to the built-in featured catalog. */
export async function listModelsForAccount(
  apiKey,
  { baseURL, options = {}, fetchImpl, timeoutMs, signal } = {},
) {
  const items = await fetchSybilModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal });
  const models = buildProviderModels(items, { baseURL, includeNonChat: options.includeNonChat === true });
  return {
    models: Object.keys(models).length ? models : builtinModelCatalog(baseURL),
    accessibleCount: items.length,
  };
}
