// InkStone model catalogue: live /v1/models (API key) intersected with the
// console's public model metadata (prices, capabilities, context).

import { BASE, BOOT_MODELS, CONSOLE, DECISION_MODEL_ID, FREE_TAG, NPM, PUBLIC_MODELS_PATH, USER_AGENT } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

const DEFAULT_CONTEXT = 262_144;
const DEFAULT_OUTPUT = 32_768;

export function normalizePublic(row) {
  if (!isObject(row)) return null;
  const id = String(row.id ?? "").trim();
  if (!id) return null;
  const caps = Array.isArray(row.capabilities) ? row.capabilities : [];
  const capsEn = Array.isArray(row.capabilities_en) ? row.capabilities_en : [];
  const has = (zh, en) => caps.includes(zh) || capsEn.includes(en);
  const priceOf = (v) => {
    if (v === null || v === undefined) return undefined;
    if (typeof v === "string" && !v.trim()) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const inputPrice = priceOf(row.input_uncached_price);
  const outputPrice = priceOf(row.output_price);
  const hasPrice = inputPrice !== undefined && outputPrice !== undefined;
  const inputs = Array.isArray(row.input_types) ? row.input_types.filter((x) => typeof x === "string") : ["text"];
  const type = String(row.model_type ?? "chat").toLowerCase();
  return {
    id,
    name: String(row.display_name ?? row.display_name_en ?? id),
    type,
    // 公共目录把带图/推理的对话模型标为 multimodal 或 Agent，都要当聊天模型处理。
    chat: !["decision", "embedding", "image", "video", "audio"].includes(type),
    inputs,
    context: toNumber(row.context_length) || DEFAULT_CONTEXT,
    reasoning: has("深度思考", "Reasoning"),
    tool: has("工具调用", "Tool calling"),
    ...(hasPrice ? { free: inputPrice === 0 && outputPrice === 0 } : {}),
    ...(inputPrice > 0 ? { rate: Number((inputPrice / 1000).toPrecision(3)) } : {}),
    protocols: Array.isArray(row.supported_protocols) ? row.supported_protocols : [],
  };
}

export function publicRowsOf(payload) {
  const rows = payload?.data?.models ?? (Array.isArray(payload?.data) ? payload.data : undefined) ?? payload?.models ?? [];
  return (Array.isArray(rows) ? rows : []).map(normalizePublic).filter(Boolean);
}

export function buildModel(spec, baseURL) {
  const context = spec.context || DEFAULT_CONTEXT;
  const output = spec.output || Math.min(context, DEFAULT_OUTPUT);
  const vision = Boolean(spec.image);
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning: Boolean(spec.reasoning),
    tool_call: spec.tool !== false,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: Boolean(spec.reasoning),
      attachment: vision,
      toolcall: spec.tool !== false,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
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
  if (spec.rate) model.rate = spec.rate;
  if (spec.free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

export function fallbackCatalog(baseURL) {
  const models = {};
  for (const [id, spec] of Object.entries(BOOT_MODELS)) {
    models[id] = buildModel({ id, name: id, ...spec }, baseURL);
  }
  return models;
}

export async function fetchPublicModels({ consoleOrigin = CONSOLE, fetchImpl, timeoutMs = 20_000, signal } = {}) {
  const res = await fetchImpl(`${consoleOrigin}${PUBLIC_MODELS_PATH}?page=1&page_size=50`, {
    headers: { accept: "application/json", "accept-language": "zh-CN", "user-agent": USER_AGENT },
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`端砚公共模型目录 HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  return publicRowsOf(body);
}

export async function listModels({ apiKey, baseURL, consoleOrigin, fetchImpl, timeoutMs = 20_000, signal }) {
  const timer = signal ?? AbortSignal.timeout(timeoutMs);
  const liveRes = await fetchImpl(`${baseURL.replace(/\/+$/, "")}/models`, {
    headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    signal: timer,
    redirect: "error",
  });
  if (liveRes.status === 401 || liveRes.status === 403) {
    throw Object.assign(new Error(`端砚 API Key 无效（HTTP ${liveRes.status}）`), { signIn: "expired" });
  }
  if (!liveRes.ok) throw new Error(`端砚 /models HTTP ${liveRes.status}`);
  const liveBody = await liveRes.json().catch(() => null);
  const rows = Array.isArray(liveBody?.data) ? liveBody.data : Array.isArray(liveBody) ? liveBody : [];
  let publicRows = [];
  try {
    publicRows = await fetchPublicModels({ consoleOrigin, fetchImpl, timeoutMs, signal });
  } catch {
    publicRows = [];
  }
  const byId = new Map(publicRows.map((row) => [row.id, row]));
  const models = {};
  for (const row of rows) {
    const id = String(typeof row === "string" ? row : row?.id ?? row?.model_id ?? "").trim();
    if (!id || id === DECISION_MODEL_ID || models[id]) continue;
    const status = String(row?.status ?? "").toLowerCase();
    const meta = byId.get(id);
    const boot = BOOT_MODELS[id];
    const image = meta ? meta.inputs.includes("image") : Boolean(boot?.image);
    // 公共目录没有的模型一律丢弃（如已下线的 Agents-A1/Atria-Dawn/intern-s2），
    // 状态为 deprecated 的模型保留但交给 Magpie 显示为弃用。
    if (!meta) continue;
    if (!meta.chat) continue;
    models[id] = buildModel(
      { id, name: meta.name, context: meta.context, reasoning: meta.reasoning, tool: meta.tool, image, free: meta.free, rate: meta.rate },
      baseURL,
    );
    if (status === "deprecated") models[id].status = "deprecated";
  }
  if (!Object.keys(models).length) throw new Error("端砚 /models 未返回可用聊天模型");
  return models;
}
