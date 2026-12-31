// PhanthyCode model catalogue from /api/phanthy_code/models.

import { CATALOG_PATH, DEFAULT_MODELS, FREE_TAG, NPM } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export function buildModel(spec, base) {
  const context = spec.context || 200_000;
  const output = spec.output || Math.min(context, 32_000);
  const vision = Boolean(spec.vision);
  const efforts = Array.isArray(spec.efforts)
    ? spec.efforts.filter((e) => ["low", "medium", "high", "xhigh", "max"].includes(String(e).toLowerCase()))
    : [];
  const reasoning = spec.reasoning !== false && (efforts.length > 0 || spec.reasoning === true || spec.reasoning === undefined);
  const variants = efforts.length
    ? Object.fromEntries([...new Set(efforts.map((e) => String(e).toLowerCase()))].map((e) => [e, {}]))
    : reasoning
      ? { low: {}, high: {}, max: {} }
      : {};
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning,
    tool_call: spec.tool !== false,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: vision,
      toolcall: spec.tool !== false,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants,
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: base, npm: NPM },
  };
  if (spec.free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

export function fallbackCatalog(base) {
  const models = {};
  for (const spec of DEFAULT_MODELS) models[spec.id] = buildModel(spec, base);
  return models;
}

function rowsOf(payload) {
  const d = payload?.data ?? payload;
  if (Array.isArray(d)) return d;
  if (Array.isArray(d?.models)) return d.models;
  if (Array.isArray(d?.list)) return d.list;
  return [];
}

export async function listModels({ base, access, fetchImpl, timeoutMs = 15_000, signal }) {
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}${CATALOG_PATH}`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (res.status === 401) throw Object.assign(new Error("PhanthyCode 登录已失效"), { signIn: "expired" });
  if (!res.ok) throw new Error(`PhanthyCode 模型目录 HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  const models = {};
  for (const row of rowsOf(payload)) {
    if (!isObject(row)) continue;
    const id = String(row.id ?? row.model ?? row.slug ?? "").trim();
    if (!id) continue;
    const caps = isObject(row.capabilities) ? row.capabilities : {};
    const effortsRaw = Array.isArray(caps.reasoning_efforts)
      ? caps.reasoning_efforts
      : Array.isArray(row.reasoning_efforts)
        ? row.reasoning_efforts
        : Array.isArray(row.reasoning?.efforts)
          ? row.reasoning.efforts
          : [];
    const efforts = effortsRaw.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    const reasoning =
      typeof row.reasoning === "boolean"
        ? row.reasoning
        : efforts.some((e) => e !== "none") || caps.reasoning === true || caps.glm_reasoning_effort === true || caps.gpt_reasoning_effort === true || caps.effort === true;
    const context = toNumber(row.context_window ?? row.context_length ?? row.context_window_tokens?.max ?? row.max_input_tokens);
    const output = toNumber(
      row.limits?.max_output_tokens ?? row.max_output_tokens ?? row.max_tokens ?? row.limits?.max_tokens,
    );
    models[id] = buildModel(
      {
        id,
        name: String(row.label ?? row.name ?? row.display_name ?? id),
        context: context || 200_000,
        output: output || Math.min(context || 200_000, 32_000),
        reasoning,
        efforts,
        free: Boolean(row.free ?? row.is_free),
      },
      base,
    );
  }
  if (!Object.keys(models).length) throw new Error("PhanthyCode 模型目录为空");
  return models;
}
