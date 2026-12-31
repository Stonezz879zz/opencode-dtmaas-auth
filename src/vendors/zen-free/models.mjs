// OpenCode Zen Free model discovery and shaping.

import { USER_AGENT, FALLBACK_MODELS, FREE_TAG, NPM } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export function buildModel({ id, name, context = 200_000, output = 32_000, reasoning = true, free = true, baseURL }) {
  const model = {
    id,
    name: name || id,
    limit: { context, output },
    reasoning,
    tool_call: true,
    attachment: false,
    temperature: true,
    structured_output: false,
    modalities: { input: ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: false,
      toolcall: true,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: reasoning ? { low: {}, medium: {}, high: {} } : {},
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

export function fallbackCatalog(baseURL) {
  const models = {};
  for (const spec of FALLBACK_MODELS) {
    models[spec.id] = buildModel({ ...spec, baseURL });
  }
  return models;
}

export function isFreeModel(item) {
  const id = String(item?.id ?? "");
  if (/free/i.test(id)) return true;
  const cost = item?.cost;
  if (isObject(cost) && Number(cost.input) === 0 && Number(cost.output) === 0) return true;
  return false;
}

export function modelsHeaders(version = "2.2.5") {
  return {
    "user-agent": `opencode/latest/${version}/cli`,
    "x-opencode-client": "cli",
    accept: "application/json",
  };
}

/** GET https://opencode.ai/inference/v1/models — keeps free models only. */
export async function discoverModels({ fetchImpl, modelsURL, timeoutMs = 20_000, clientVersion = "2.2.5", baseURL, signal } = {}) {
  const res = await fetchImpl(modelsURL, {
    headers: modelsHeaders(clientVersion),
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Zen /models HTTP ${res.status}`);
  const json = await res.json();
  const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : Array.isArray(json?.models) ? json.models : [];
  const out = {};
  for (const item of rows) {
    if (!isObject(item)) continue;
    const id = String(item.id ?? item.model ?? "").trim();
    if (!id || !isFreeModel(item)) continue;
    const context = toNumber(item.context_length ?? item.contextLength ?? item.limit?.context) || 200_000;
    const output = toNumber(item.max_output_tokens ?? item.limit?.output) || 32_000;
    out[id] = buildModel({ id, name: String(item.name ?? id), context, output, reasoning: item.reasoning !== false, baseURL });
  }
  if (!Object.keys(out).length) throw new Error("Zen 没有返回免费模型");
  return out;
}

export { USER_AGENT };
