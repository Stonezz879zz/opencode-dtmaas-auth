// SCNet model catalogue: built-in static metadata merged with the gateway's
// live GET /models list.

import { BASE, DEFAULT_MODEL_ID, FREE_TAG, NPM } from "./constants.mjs";

const model = (id, context, output, image, reasoning, free = false) => ({
  id,
  context,
  output,
  image,
  reasoning,
  free,
});

export const BUILTIN_MODELS = Object.freeze([
  model("SCNet-Max", 1048576, 131072, true, true, true),
  model("GLM-5.4", 1048576, 131072, true, false),
  model("DeepSeek-V4.1-Flash-1017", 1048576, 131072, true, true),
  model("Qwen4-Max", 1048576, 131072, true, true),
  model("MiniMax-M4", 1048576, 131072, true, false),
  model("Kimi-K3.1-Pro", 1048576, 131072, true, true),
  model("Kimi-K3.1-Pro-Highspeed", 1048576, 131072, true, true),
  model("GLM-5.3-Flash", 1048576, 131072, true, true),
  model("MiniMax-M3.1-Flash", 1048576, 131072, true, true),
  model("Qwen3.8-Flash", 1048576, 131072, true, true),
  model("GLM-5.3", 1048576, 131072, false, true),
  model("MiniMax-M3", 1048576, 131072, true, true),
  model("DeepSeek-V4.1-Flash", 1048576, 131072, true, true),
  model("Kimi-K3", 1024000, 131072, true, true),
  model("DeepSeek-V4-Pro-0813", 1048576, 131072, false, true),
  model("Qwen3.8-Max", 1048576, 131072, true, true),
  model("DeepSeek-V4-Flash-0731", 1048576, 131072, false, true),
  model("GLM-5.2", 1048576, 131072, false, true),
  model("Spark-X2.5", 262144, 131072, true, false),
  model("GLM-5.1", 206848, 131072, false, true),
  model("Qwen3.7-Max", 1014784, 131072, false, true),
  model("Kimi-K2.7-Code", 262144, 131072, true, true),
  model("Kimi-K2.6", 262144, 131072, true, true),
  model("Kimi-K2.5", 262144, 131072, true, true),
  model("GLM-5", 204800, 131072, false, true),
  model("MiniMax-M2.7", 204800, 131072, false, true),
  model("MiniMax-M2.5", 204800, 131072, false, true),
  model("Qwen3.7-Plus", 1014784, 131072, true, true),
  model("Qwen3.6-27B", 262144, 131072, false, false),
  model("Qwen3.5-122B-A10B", 102400, 131072, true, false),
]);

export function buildModel(spec, { baseURL = BASE, free = Boolean(spec.free) } = {}) {
  const input = spec.image ? ["text", "image"] : ["text"];
  const output = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context: spec.context || 131072, output: spec.output || 131072 },
    reasoning: Boolean(spec.reasoning),
    tool_call: spec.toolCalling !== false,
    attachment: Boolean(spec.image),
    temperature: true,
    structured_output: false,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: Boolean(spec.reasoning),
      attachment: Boolean(spec.image),
      toolcall: spec.toolCalling !== false,
      input: { text: true, image: Boolean(spec.image), audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: baseURL, npm: NPM },
  };
  if (free) {
    output.free = true;
    output.tag = FREE_TAG;
  }
  return output;
}

const NON_CHAT_ID = /(?:^|[-_/])(embedding|embed|rerank|ocr|tts|asr|whisper|image|video)(?:[-_/]|$)|^(?:wanx|qwen-image|qwen-tts|qwen3-tts|qwen3-asr|cosyvoice|paraformer|sensevoice)/i;

/** 过滤模型网关里混入的向量/图像/视频/语音等非对话模型。 */
export function isChatModelId(id) {
  return typeof id === "string" && id.trim().length > 0 && !NON_CHAT_ID.test(id.trim());
}

export function builtinCatalog({ baseURL = BASE, freeIds = new Set() } = {}) {
  const models = {};
  for (const spec of BUILTIN_MODELS) {
    const free = spec.free || freeIds.has(spec.id.toLowerCase());
    models[spec.id] = buildModel(spec, { baseURL, free });
  }
  return models;
}

function minimalSpec(id) {
  return { id, name: id, context: 131072, output: 131072, image: false, reasoning: false };
}

/** Merges gateway ids (when available) with the built-in metadata. */
export function catalogFromIds(ids, { baseURL = BASE, freeIds = new Set() } = {}) {
  const models = {};
  if (!Array.isArray(ids) || !ids.length) {
    // Default model first when offline.
    const ordered = [
      ...BUILTIN_MODELS.filter((m) => m.id === DEFAULT_MODEL_ID),
      ...BUILTIN_MODELS.filter((m) => m.id !== DEFAULT_MODEL_ID),
    ];
    for (const spec of ordered) {
      models[spec.id] = buildModel(spec, { baseURL, free: spec.free || freeIds.has(spec.id.toLowerCase()) });
    }
    return models;
  }
  const known = new Map(BUILTIN_MODELS.map((spec) => [spec.id.toLowerCase(), spec]));
  for (const raw of ids) {
    const id = String(raw ?? "").trim();
    if (!id || models[id] || !isChatModelId(id)) continue;
    const spec = known.get(id.toLowerCase()) ?? minimalSpec(id);
    models[id] = buildModel({ ...spec, id }, { baseURL, free: spec.free || freeIds.has(id.toLowerCase()) });
  }
  return models;
}

export async function fetchGatewayModelIds({ apiKey, baseURL, fetchImpl, timeoutMs = 15_000, signal } = {}) {
  const key = String(apiKey ?? "").trim();
  if (!key) return { ok: false, error: "缺少 API Key" };
  const timer = AbortSignal.timeout(timeoutMs);
  const composed = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timer]) : timer;
  try {
    const res = await fetchImpl(`${String(baseURL || BASE).replace(/\/+$/, "")}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      signal: composed,
    });
    if (!res?.ok) return { ok: false, error: `HTTP ${res?.status ?? 0}` };
    const body = await res.json().catch(() => null);
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
    const ids = [];
    const seen = new Set();
    for (const row of rows) {
      const id = typeof row === "string" ? row : row?.id;
      if (typeof id !== "string" || !id.trim()) continue;
      if (!isChatModelId(id)) continue;
      const lower = id.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      ids.push(id.trim());
    }
    if (!ids.length) return { ok: false, error: "网关返回的模型列表为空" };
    return { ok: true, ids };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

export function freeIdsFromCredits(credits) {
  const ids = new Set();
  for (const row of Array.isArray(credits?.activeList) ? credits.activeList : []) {
    if (row.balance > 0) ids.add(String(row.model ?? "").trim().toLowerCase());
  }
  return ids;
}
