// Qiniu model catalogue: market metadata (public) merged with gateway /models
// service status and account availability.

import { BASE, FALLBACK_MODELS, FREE_TAG, NPM, USER_AGENT } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export function buildModel(spec, baseURL = BASE) {
  const context = spec.context || 128_000;
  const output = spec.output || Math.min(context, 32_000);
  const vision = Boolean(spec.vision);
  const free = Boolean(spec.free);
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning: Boolean(spec.reasoning),
    tool_call: spec.toolCall !== false,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: Boolean(spec.reasoning),
      attachment: vision,
      toolcall: spec.toolCall !== false,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: spec.reasoning ? { low: {}, high: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: baseURL, npm: NPM },
  };
  if (free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

export function fallbackCatalog(baseURL = BASE) {
  const models = {};
  for (const spec of FALLBACK_MODELS) models[spec.id] = buildModel(spec, baseURL);
  return models;
}

export function isChatModel(item) {
  const id = typeof item?.id === "string" ? item.id.trim() : "";
  if (!id) return false;
  const architecture = isObject(item.architecture) ? item.architecture : {};
  const outputs = architecture.output_modalities;
  if (!Array.isArray(outputs) || outputs.length !== 1 || String(outputs[0]).toLowerCase() !== "text") return false;
  const protocols = item.support_api_protocols;
  return Array.isArray(protocols) && protocols.some((p) => String(p).toLowerCase() === "openai");
}

export function normalizeMarketModel(item) {
  if (!isObject(item)) return null;
  const id = String(item.id ?? "").trim();
  if (!id) return null;
  const architecture = isObject(item.architecture) ? item.architecture : {};
  const inputs = new Set((Array.isArray(architecture.input_modalities) ? architecture.input_modalities : []).map((v) => String(v).toLowerCase()));
  const constraints = isObject(item.model_constraints) ? item.model_constraints : {};
  const context = toNumber(constraints.context_length);
  let output = toNumber(constraints.max_completion_tokens) ?? toNumber(constraints.max_tokens);
  if (context && output && output > context) output = context;
  const price = isObject(item.pricing) ? item.pricing : {};
  const free = /free/i.test(id) || (Number(price.input) === 0 && Number(price.output) === 0 && item.pricing !== undefined);
  const features = Array.isArray(item.features) ? item.features.map((f) => String(f)) : [];
  const archTool =
    isObject(architecture.function_calling) && typeof architecture.function_calling.supported === "boolean"
      ? architecture.function_calling.supported
      : undefined;
  const archReason =
    isObject(architecture.reasoning) && typeof architecture.reasoning.supported === "boolean"
      ? architecture.reasoning.supported
      : undefined;
  const featureTool = features.some((f) => /工具调用|function[\s-]?calling|tool/i.test(f));
  const featureReason = features.some((f) => /深度思考|reasoning|thinking/i.test(f));
  return buildModel(
    {
      id,
      name: String(item.name ?? item.display_name ?? id),
      context: context && context > 0 ? Math.trunc(context) : undefined,
      output: output && output > 0 ? Math.trunc(output) : undefined,
      reasoning: archReason === true || featureReason,
      toolCall: archTool === true || featureTool || archTool === undefined,
      vision: inputs.has("image"),
      free,
    },
    BASE,
  );
}

export async function listModels({ apiKey, baseURL, marketURL, fetchImpl, timeoutMs = 15_000, signal }) {
  const headers = { accept: "application/json", "user-agent": USER_AGENT };
  const timer = AbortSignal.timeout(timeoutMs);
  const composed = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timer]) : timer;
  const [marketRes, listRes] = await Promise.allSettled([
    fetchImpl(marketURL, { headers, signal: composed, redirect: "error" }),
    fetchImpl(`${baseURL.replace(/\/+$/, "")}/models`, {
      headers: { ...headers, authorization: `Bearer ${apiKey}` },
      signal: composed,
      redirect: "error",
    }),
  ]);
  if (listRes.status === "fulfilled" && listRes.value.status === 401) {
    throw Object.assign(new Error("七牛云 API Key 无效或已失效"), { signIn: "expired" });
  }
  if (listRes.status === "fulfilled" && listRes.value.status === 403) return {};
  if (marketRes.status !== "fulfilled" || !marketRes.value.ok) throw new Error("七牛云模型市场不可用");
  const market = await marketRes.value.json().catch(() => null);
  const entries = isObject(market) && Array.isArray(market.data) ? market.data : [];
  const unavailable = new Set();
  if (listRes.status === "fulfilled" && listRes.value.ok) {
    const list = await listRes.value.json().catch(() => null);
    for (const item of Array.isArray(list?.data) ? list.data : []) {
      if (item?.service_status === "unavailable") unavailable.add(item.id);
    }
  }
  const models = {};
  for (const item of entries) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (!id || item.private || unavailable.has(id) || !isChatModel(item)) continue;
    if (typeof item.retirement_at === "string" && Date.parse(item.retirement_at) <= Date.now()) continue;
    const model = normalizeMarketModel(item);
    if (model) models[id] = { ...model, api: { ...model.api, url: baseURL } };
  }
  if (!Object.keys(models).length) throw new Error("七牛云模型列表为空");
  return models;
}
