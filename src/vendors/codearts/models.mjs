// CodeArts models: snap builtinModels list (signed) + built-in fallback.

import { FALLBACK_MODELS, FREE_TAG, MODEL_LIST_URL, NPM } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export const SNAP_UNSIGNED_HEADERS = Object.freeze({ "Agent-Type": "PromptCenter", "X-Language": "zh-cn" });

export function buildModel(spec) {
  const context = spec.context || 200_000;
  const output = spec.output || Math.min(context, 32_000);
  const vision = Boolean(spec.vision);
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning: spec.reasoning !== false,
    tool_call: true,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: spec.reasoning !== false,
      attachment: vision,
      toolcall: true,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: spec.reasoning !== false ? { low: {}, high: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2", npm: NPM },
  };
  if (spec.free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  if (spec.rate) model.rate = spec.rate;
  return model;
}

export function fallbackCatalog() {
  const models = {};
  for (const spec of FALLBACK_MODELS) models[spec.id] = buildModel(spec);
  return models;
}

export function rowsOf(payload) {
  const data = payload?.data ?? payload;
  if (Array.isArray(payload?.builtinModels)) return payload.builtinModels;
  if (Array.isArray(data?.builtinModels)) return data.builtinModels;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.models)) return data.models;
  return [];
}

export function normalizeBuiltinModel(row) {
  if (!isObject(row)) return null;
  const id = String(row.model_id ?? row.id ?? row.model ?? row.model_name ?? "").trim();
  if (!id) return null;
  if (row.enable === false || row.display_enabled === false) return null;
  const category = String(row.model_category ?? "").toLowerCase();
  if (category && !/文本|text|chat|llm/.test(category)) return null;
  const credit = Array.isArray(row.credit) && row.credit.length ? row.credit[0] : null;
  const rateText = credit ? String(credit.ratio_display ?? credit.ratio ?? "") : "";
  const rateMatch = /([0-9]*\.?[0-9]+)x/i.exec(rateText);
  const rate = rateMatch ? Number(rateMatch[1]) : undefined;
  return buildModel({
    id,
    name: String(row.model_name ?? row.name ?? id),
    context: toNumber(row.context_window ?? row.context_length) || 200_000,
    output: toNumber(row.max_tokens ?? row.max_output_tokens) || 32_000,
    reasoning: /推理|reasoning/i.test(String(row.model_desc ?? "")) || /glm-5|deepseek-v4|kimi-k3|openpangu-2/i.test(id),
    vision: row.supports_images === true,
    ...(Number.isFinite(rate) && rate > 0 ? { rate } : {}),
  });
}

export async function listModels({ cred, signedFetch, fetchImpl, timeoutMs = 20_000, signal }) {
  const res = await signedFetch(cred, "GET", MODEL_LIST_URL, {
    fetchImpl,
    timeoutMs,
    unsignedHeaders: SNAP_UNSIGNED_HEADERS,
  });
  if (res.status === 401) throw Object.assign(new Error("CodeArts 凭据已失效"), { signIn: "expired" });
  if (!res.ok) throw new Error(`CodeArts 模型列表 HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  const models = {};
  for (const row of rowsOf(payload)) {
    const model = normalizeBuiltinModel(row);
    if (model) models[model.id] = model;
  }
  if (!Object.keys(models).length) throw new Error("CodeArts 模型列表为空");
  return models;
}
