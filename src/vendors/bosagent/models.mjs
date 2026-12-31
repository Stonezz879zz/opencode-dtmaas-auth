// Model catalogue for BosAgent's official channel.
//
// GET https://bos-agent-api.bosagent.cn/official/v1/models returns the live
// catalogue. Each row carries at least { id, name, pointsMultiplier }. The
// local snapshot in constants.mjs (captured from desktop.json) is the
// fallback when the endpoint is unreachable or unauthenticated.

import { FALLBACK_MODELS, MODELS_URL } from "./constants.mjs";
import { signRequest } from "./auth.mjs";
import { isObject } from "../../shared/util.mjs";

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Normalise one catalogue row into a Magpie model object. */
export function normalizeModel(row, baseURL) {
  if (!isObject(row)) return null;
  const id = String(row.id ?? "").trim();
  if (!id) return null;
  const name = String(row.name ?? row.display_name ?? id).trim() || id;
  const model = { id, name, free: true, baseURL };
  const multiplier = toNumber(row.pointsMultiplier ?? row.multiplier);
  if (multiplier > 0) model.pointsMultiplier = multiplier;
  if (row.context_window) model.limit = { context: toNumber(row.context_window) };
  else if (row.max_input_tokens) model.limit = { context: toNumber(row.max_input_tokens) };
  else if (row.contextLength) model.limit = { context: toNumber(row.contextLength) };
  if (row.max_output_tokens ?? row.maxOutputTokens) {
    model.limit = { ...(model.limit || {}), output: toNumber(row.max_output_tokens ?? row.maxOutputTokens) };
  }
  if (row.reasoning ?? row.thinking) model.reasoning = Boolean(row.reasoning ?? row.thinking);
  if (Array.isArray(row.supported_reasoning_efforts) && row.supported_reasoning_efforts.length) {
    model.reasoningLevels = row.supported_reasoning_efforts;
  }
  if (row.default_reasoning_effort) model.defaultReasoning = row.default_reasoning_effort;
  if (row.capabilities) model.capabilities = row.capabilities;
  return model;
}

export function normalizeCatalog(payload, baseURL) {
  let rows;
  if (Array.isArray(payload)) {
    rows = payload;
  } else if (isObject(payload)) {
    rows = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
  } else {
    rows = [];
  }
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const model = normalizeModel(row, baseURL);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

export function catalogToObject(models) {
  const out = {};
  for (const model of models) {
    if (model && model.id) out[model.id] = model;
  }
  return out;
}

export function fallbackCatalog(baseURL = MODELS_URL) {
  return catalogToObject(normalizeCatalog(FALLBACK_MODELS, baseURL));
}

export async function discoverModels({ fetchImpl, modelsURL, timeoutMs, baseURL, signal, credential } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? 20_000);
  const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    let target = "/official/v1/models";
    try {
      const u = new URL(modelsURL);
      target = `${u.pathname}${u.search || ""}`;
    } catch {
      /* keep default */
    }
    const headers = credential
      ? signRequest(credential, { method: "GET", target, body: "" })
      : {};
    headers["accept"] = "application/json";
    const response = await fetchImpl(modelsURL, {
      method: "GET",
      headers,
      signal: runSignal,
      redirect: "error",
    });
    if (!response.ok) throw new Error(`BosAgent models upstream returned ${response.status}`);
    const payload = await response.json();
    const models = normalizeCatalog(payload, baseURL);
    if (!models.length) throw new Error("BosAgent models upstream returned an empty catalogue");
    return catalogToObject(models);
  } finally {
    clearTimeout(timer);
  }
}