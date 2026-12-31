// MiniMax Code model catalogue: live /mavis/api/v1/models config plus the
// built-in snapshot.

import { FREE_TAG, NPM } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export function buildModel(spec, site) {
  const context = spec.context || 200_000;
  const output = spec.output || 128_000;
  const vision = Boolean(spec.vision);
  const reasoning = spec.reasoning !== false;
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning,
    tool_call: true,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: vision,
      toolcall: true,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: reasoning ? { low: {}, medium: {}, high: {}, xhigh: {}, max: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: site.llm, npm: NPM },
  };
  return model;
}

export function fallbackCatalog(site) {
  const models = {};
  for (const spec of site.models || []) models[spec.id] = buildModel(spec, site);
  return models;
}

/** Parses MiniMax Code's {providers:[{providerId:"minimax", config:{models}}]}. */
export function parseModels(body, site) {
  const provider = (Array.isArray(body?.providers) ? body.providers : []).find((p) => p?.providerId === "minimax");
  const map = isObject(provider?.config?.models) ? provider.config.models : null;
  if (!map) return null;
  const order = Array.isArray(provider.config.model_order) ? provider.config.model_order.filter((id) => map[id]) : [];
  const ids = [...order, ...Object.keys(map).filter((id) => !order.includes(id))];
  const models = {};
  for (const id of ids) {
    const entry = map[id];
    if (!isObject(entry) || !String(id).trim()) continue;
    const inputs = (Array.isArray(entry.modalities?.input) ? entry.modalities.input : [])
      .filter((k) => typeof k === "string")
      .map((k) => k.toLowerCase());
    if (entry.attachment === true && !inputs.includes("image")) inputs.push("image");
    const mode = entry.thinking_config?.mode;
    const reasoning = mode === "forced_off" ? false : entry.reasoning === false && !mode ? false : true;
    const context = toNumber(entry.limit?.context) ?? toNumber(entry.context) ?? 200_000;
    const output = toNumber(entry.limit?.output) ?? toNumber(entry.max_output_tokens) ?? 128_000;
    const model = buildModel({ id, name: entry.name || id, context, output, vision: inputs.includes("image"), reasoning }, site);
    const efforts = (entry.thinking?.effortOptions ?? entry.thinking?.effort_options ?? entry.effort_options ?? [])
      .filter((e) => typeof e === "string" && e && e !== "default" && e !== "none")
      .map((e) => String(e).toLowerCase());
    if (efforts.length) model.variants = Object.fromEntries(efforts.map((e) => [e, {}]));
    models[id] = model;
  }
  return Object.keys(models).length ? models : null;
}

export async function fetchLiveModels(site, access, { fetchImpl, timeoutMs = 10_000, signal } = {}) {
  const url = new URL("/mavis/api/v1/models", site.llm);
  url.searchParams.set("region", site.region);
  url.searchParams.set("buildEnv", "prod");
  const ask = (auth) =>
    fetchImpl(url.href, {
      headers: { Accept: "application/json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
      signal: signal ?? AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
  let res = await ask(access);
  if (res.status === 401 || res.status === 403) res = await ask("");
  if (!res.ok) throw Object.assign(new Error(`${site.name} 模型列表 HTTP ${res.status}`), { status: res.status });
  const body = await res.json().catch(() => null);
  return parseModels(body, site);
}

export async function discoverFromPublic(site, { fetchImpl, timeoutMs = 10_000, signal } = {}) {
  return fetchLiveModels(site, "", { fetchImpl, timeoutMs, signal });
}
