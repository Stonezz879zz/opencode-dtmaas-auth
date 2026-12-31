// MegaSeek model discovery (GET {baseURL}/models), normalization and Magpie
// model shaping.

import {
  CHAT_CONTEXT,
  CHAT_MODEL,
  CHAT_MODEL_NAME,
  CHAT_OUTPUT,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import { isKnownNonChat, lookupModelSpec } from "./catalog.mjs";
import {
  MegaseekError,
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

function buildModel({
  id,
  name,
  context,
  output,
  reasoning = false,
  toolCall = true,
  structured = false,
  vision = false,
  baseURL,
}) {
  const input = vision ? ["text", "image"] : ["text"];
  return {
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
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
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
}

function positiveLimit(...values) {
  for (const value of values) {
    const number = toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

/**
 * Normalizes one OpenAI-style /models item: { id, object, created, owned_by }.
 * The live list carries no limits or capabilities, so metadata comes from the
 * built-in catalog; an unknown id borrows the chat model's shape.
 */
export function normalizeOpenAIModel(item, { baseURL, includeNonChat = false } = {}) {
  if (!isObject(item)) return null;
  const id = String(item.id ?? "").trim();
  if (!id) return null;
  if (!includeNonChat && isKnownNonChat(item)) return null;
  const spec = lookupModelSpec(id);
  const chat = lookupModelSpec(CHAT_MODEL);
  const name = String(item.name ?? "").trim() || spec?.name || id;
  return buildModel({
    id,
    name,
    context: positiveLimit(spec?.context, chat?.context, CHAT_CONTEXT),
    output: positiveLimit(spec?.output, chat?.output, CHAT_OUTPUT),
    reasoning: Boolean(spec?.reasoning),
    toolCall: spec?.tool !== false,
    structured: Boolean(spec?.structured),
    vision: Boolean(spec?.vision),
    baseURL,
  });
}

/** The built-in catalog as full Magpie models. */
export function builtinModelCatalog(baseURL) {
  const spec = lookupModelSpec(CHAT_MODEL);
  const model = buildModel({
    id: CHAT_MODEL,
    name: spec?.name ?? CHAT_MODEL_NAME,
    context: positiveLimit(spec?.context, CHAT_CONTEXT),
    output: positiveLimit(spec?.output, CHAT_OUTPUT),
    reasoning: Boolean(spec?.reasoning),
    toolCall: spec?.tool !== false,
    structured: Boolean(spec?.structured),
    vision: Boolean(spec?.vision),
    baseURL,
  });
  return { [CHAT_MODEL]: model };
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
    const model = normalizeOpenAIModel(item, { baseURL, includeNonChat });
    if (model) result[model.id] = model;
  }
  return result;
}

function envelopeError(json, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, "");
  const code = sanitizeMessage(parsed.code, secrets);
  const detail = sanitizeMessage(parsed.message, secrets);
  return new MegaseekError(
    `MegaSeek 返回错误${code ? ` [${code}]` : ""}${detail ? `：${detail}` : ""}`,
    { kind: "http", code, detail },
  );
}

export async function fetchMegaseekModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal } = {}) {
  const { json } = await fetchJson(fetchImpl, modelsUrl(baseURL), {
    headers: apiHeaders(apiKey),
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (json.error) throw envelopeError(json, { secrets: [apiKey] });
  const items = modelListFromPayload(json);
  if (!items) {
    throw new MegaseekError("MegaSeek /models 返回格式异常（缺少 data 数组）", { kind: "format" });
  }
  return items.filter(isObject);
}

/** Lists models for one MegaSeek account; falls back to the built-in chat model. */
export async function listModelsForAccount(
  apiKey,
  { baseURL, options = {}, fetchImpl, timeoutMs, signal } = {},
) {
  const items = await fetchMegaseekModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal });
  const models = buildProviderModels(items, { baseURL, includeNonChat: options.includeNonChat === true });
  return {
    models: Object.keys(models).length ? models : builtinModelCatalog(baseURL),
    accessibleCount: items.length,
  };
}
