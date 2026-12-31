// Model catalogue for Trae realms: fallback snapshot and the live
// batch_get_detail_param / get_detail_param model lists.

import { NPM, FREE_TAG } from "./constants.mjs";
import { ideHeaders } from "./auth.mjs";
import { hostOf } from "./config.mjs";

export function buildModel(spec, site) {
  const context = spec.context || 128_000;
  const output = spec.output || 32_000;
  const reasoning = spec.reasoning !== false;
  const vision = Boolean(spec.vision);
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
    variants: reasoning ? { low: {}, high: {}, max: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: site.hosts.api, npm: NPM },
  };
  return model;
}

export function fallbackCatalog(site) {
  const models = {};
  for (const spec of site.models) models[spec.id] = buildModel(spec, site);
  return models;
}

/** Normalizes config_info_list entries into `{id, name}` specs. */
export function specsFromConfigInfo(list) {
  const specs = [];
  const seen = new Set();
  for (const entry of Array.isArray(list) ? list : []) {
    const id = String(entry?.config_name ?? "").trim();
    if (!id || seen.has(id)) continue;
    if (entry?.config_switch === false) continue;
    if (entry?.usage && entry.usage !== "chat_completion") continue;
    if (entry?.is_custom_model === true || entry?.display_config?.is_custom_model === true) continue;
    // config_source: 1 = Trae preset, 2 = enterprise builtin, 3 = personal custom/relay model (not Trae's own).
    if (Number(entry?.config_source) === 3) continue;
    if (entry?.is_invisible_to_user === true) continue;
    if (/^custom_model/i.test(id)) continue;
    seen.add(id);
    const display = entry?.display_config?.display_name || entry?.display_name || entry?.display_model_name || id;
    const context =
      Number(entry?.context_window_tokens?.max) > 0
        ? Number(entry.context_window_tokens.max)
        : Number(entry?.context_window_tokens?.dev) > 0
          ? Number(entry.context_window_tokens.dev)
          : undefined;
    const detail = Array.isArray(entry?.model_detail_list) ? entry.model_detail_list[0] : undefined;
    const output = Number(detail?.max_tokens) > 0 ? Number(detail.max_tokens) : undefined;
    const capability = String(entry?.display_config?.model_capability ?? "").toLowerCase();
    const reasoning = /reasoning|thinking/.test(capability) ? true : capability ? false : undefined;
    const vision = entry?.display_config?.multimodal === true || entry?.multimodal === true;
    specs.push({
      id,
      name: String(display) || id,
      ...(context ? { context } : {}),
      ...(output ? { output } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      vision,
    });
  }
  return specs;
}

export async function fetchLiveModels(auth, site, options = {}, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const base = hostOf(auth, site, options);
  const headers = ideHeaders(auth, site, { Accept: "application/json" });
  const res = await fetchImpl(`${base}/api/ide/v1/batch_get_detail_param`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      functions: site.functions,
      agent_type: "",
      current_config_info: { config_name: "", is_custom_model: false },
      mode_type: 0,
      access_type: 0,
      ab_force_vids: "",
      ab_autotest_advanced_mode: 0,
      show_custom_model: true,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401) throw Object.assign(new Error(`${site.realm} 登录已失效`), { signIn: "expired" });
  if (!res.ok) throw new Error(`${site.realm} 模型列表 HTTP ${res.status}`);
  const json = await res.json().catch(() => null);
  const groups = json?.function_configs ?? json?.data?.function_configs;
  const specs = [];
  const seen = new Set();
  if (Array.isArray(groups)) {
    for (const group of groups) {
      if (!group || !Array.isArray(group.config_info_list)) continue;
      for (const spec of specsFromConfigInfo(group.config_info_list)) {
        if (seen.has(spec.id)) continue;
        seen.add(spec.id);
        specs.push(spec);
      }
    }
  }
  if (!specs.length) throw new Error(`${site.realm} 模型列表为空`);
  return specs;
}

export function catalogFromSpecs(specs, site, previous = {}) {
  const models = {};
  for (const spec of specs) {
    const prior = previous[spec.id];
    models[spec.id] = buildModel(
      {
        ...spec,
        context: spec.context || prior?.limit?.context,
        output: spec.output || prior?.limit?.output,
        vision: spec.vision ?? Boolean(prior?.attachment),
        ...(spec.reasoning === undefined && prior?.reasoning !== undefined ? { reasoning: prior.reasoning } : {}),
      },
      site,
    );
  }
  return models;
}

export { FREE_TAG };
