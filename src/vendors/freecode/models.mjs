// Model catalogue for freecode.sh: built-in known models and normalization of
// the account's funded-models catalogue.

import { FREE_TAG, KNOWN_MODELS, NPM } from "./constants.mjs";
import { isObject } from "../../shared/util.mjs";

export function buildModel({ id, name, context = 200_000, output = 32_000, toolCall = true, vision = false, free = true, baseURL }) {
  const input = vision ? ["text", "image"] : ["text"];
  const model = {
    id,
    name,
    limit: { context, output },
    reasoning: false,
    tool_call: toolCall,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: false,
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

export function knownModelCatalog(baseURL) {
  const models = {};
  for (const [id, spec] of Object.entries(KNOWN_MODELS)) {
    models[id] = buildModel({
      id,
      name: spec.name,
      context: spec.limit?.context,
      output: spec.limit?.output,
      toolCall: spec.tool_call !== false,
      free: spec.free !== false,
      baseURL,
    });
  }
  return models;
}

export function normalizeFundedModel(item, { baseURL } = {}) {
  if (!isObject(item)) return null;
  const id = String(item.id ?? item.model ?? item.name ?? "").trim();
  if (!id) return null;
  const context = Number(item.contextWindow ?? item.context_window ?? item.limit?.context) || 200_000;
  const output = Number(item.maxOutputTokens ?? item.max_output_tokens ?? item.limit?.output) || 32_000;
  return buildModel({
    id,
    name: String(item.label ?? item.displayName ?? item.name ?? id).trim() || id,
    context,
    output,
    toolCall: item.toolCall !== false && item.tool_call !== false,
    vision: Boolean(item.vision ?? item.attachment ?? item.modalities?.includes?.("image")),
    free: item.free !== false,
    baseURL,
  });
}

export function modelsFromCatalog(payload, { baseURL } = {}) {
  const list = Array.isArray(payload?.models) ? payload.models : [];
  const out = {};
  for (const item of list) {
    const model = normalizeFundedModel(item, { baseURL });
    if (model) out[model.id] = model;
  }
  return out;
}
