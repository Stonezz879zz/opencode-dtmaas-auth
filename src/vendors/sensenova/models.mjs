// SenseNova model discovery (GET {baseURL}/models) and Magpie model shaping.

import {
  DEFAULT_CONTEXT,
  DEFAULT_OUTPUT,
  FALLBACK_MODELS,
  FREE_TAG,
  MEASURED_OUTPUT_LIMITS,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import { isObject, sanitizeMessage, toNumber } from "../../shared/util.mjs";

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

function positive(...values) {
  for (const value of values) {
    const number = toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;
}

export function buildModel({ id, name, context, output, reasoning = false, toolCall = true, vision = false, structured = false, free = false, baseURL }) {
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
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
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

/** Normalizes one GET /v1/models entry; returns null for non-chat models. */
export function normalizeModel(raw, { baseURL } = {}) {
  if (!isObject(raw)) return null;
  const id = String(raw.id ?? raw.model_id ?? raw.model ?? "").trim();
  if (!id) return null;
  const outputs = stringList(raw.output_modalities ?? raw.outputModalities);
  // SenseNova also lists image-generation models; chat/completions rejects them.
  if (outputs && outputs.length && !outputs.includes("text")) return null;
  const inputs = stringList(raw.input_modalities ?? raw.inputModalities) ?? [];
  const features = stringList(raw.supported_features ?? raw.supportedFeatures ?? raw.features);
  const has = (name) => (features ? features.includes(name) : undefined);
  const context = positive(raw.context_length, raw.contextLength, raw.context_window) ?? DEFAULT_CONTEXT;
  const measured = MEASURED_OUTPUT_LIMITS[id];
  const output =
    positive(measured) ??
    positive(raw.max_output_length, raw.maxOutputLength, raw.max_completion_tokens, raw.max_output_tokens) ??
    Math.min(context, DEFAULT_OUTPUT);
  const vision = inputs.includes("image") || inputs.includes("vision");
  return buildModel({
    id,
    name: String(raw.name ?? raw.display_name ?? id).trim() || id,
    context,
    output,
    reasoning: has("reasoning") ?? true,
    toolCall: has("tools") ?? true,
    structured: has("json_mode") ?? false,
    vision,
    baseURL,
  });
}

export function builtinModelCatalog(baseURL) {
  const models = {};
  for (const spec of FALLBACK_MODELS) {
    const model = buildModel({
      id: spec.id,
      name: spec.name,
      context: spec.contextLength,
      output: spec.maxOutput,
      reasoning: spec.reasoning,
      toolCall: spec.tools,
      vision: spec.input.includes("image"),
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

export async function fetchSenseNovaModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal } = {}) {
  const res = await fetchImpl(modelsUrl(baseURL), {
    method: "GET",
    headers: apiHeaders(apiKey),
    signal: signal ?? AbortSignal.timeout(timeoutMs || 20_000),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.status === 401 || res.status === 403) {
    const message = sanitizeMessage(json?.error?.message ?? json?.message ?? text, [apiKey], 200);
    throw Object.assign(new Error(`SenseNova 拒绝了 API Key：${message || `HTTP ${res.status}`}`), { kind: "auth" });
  }
  if (!res.ok) {
    const message = sanitizeMessage(json?.error?.message ?? json?.message ?? text, [apiKey], 200);
    throw new Error(`SenseNova /models HTTP ${res.status}：${message}`);
  }
  const items = modelListFromPayload(json);
  if (!items) throw new Error("SenseNova /models 返回格式异常（缺少 data 数组）");
  return items;
}

export async function listModelsForAccount(apiKey, { baseURL, fetchImpl, timeoutMs, signal } = {}) {
  const items = await fetchSenseNovaModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal });
  const models = {};
  for (const item of items) {
    const model = normalizeModel(item, { baseURL });
    if (model) models[model.id] = model;
  }
  return {
    models: Object.keys(models).length ? models : builtinModelCatalog(baseURL),
    accessibleCount: items.length,
  };
}
