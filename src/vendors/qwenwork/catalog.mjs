// Live model catalogue and Magpie model descriptors for QwenWork.
//
// The desktop client reads two catalogues from the gateway:
//   - `GET /api/desktop/chat-modes` (schema_version 2) with a Bearer device
//     token; this is the list behind the client's "All models" picker and
//     carries the real model keys (`qwen3.8-max`, `qwen4-max`, ...).
//   - `GET /algo/api/v2/model/list?Encode=1` with a COSY signature; the legacy
//     shape only exposes the tier aliases (`pro`/`flash`, `qwork-*`).
// Chat modes v2 is preferred, while the legacy list is merged in as fallback
// so previously selected tier models keep working.

import { isObject } from "../../shared/util.mjs";
import { buildCosyHeaders, decodeBody, looksEncoded } from "./cosy.mjs";
import { fallbackModels, MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS, NPM, SITE_CN, SITES } from "./sites.mjs";

export const CATALOG_PATH = "/algo/api/v2/model/list?Encode=1";
export const CHAT_MODES_PATH = "/api/desktop/chat-modes";
const SCENES = ["qwork", "app", "chat"];

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function maxContextConfig(config) {
  if (!isObject(config)) return undefined;
  let best;
  for (const value of Object.values(config)) {
    const n = positiveNumber(value?.token_count ?? value?.tokenCount);
    if (n !== undefined && (best === undefined || n > best)) best = n;
  }
  return best;
}

function contextOf(item) {
  const fromConfig = maxContextConfig(item.context_config ?? item.contextConfig);
  const fromField = positiveNumber(item.max_input_tokens ?? item.maxInputTokens);
  return fromConfig !== undefined && fromField !== undefined
    ? Math.max(fromConfig, fromField)
    : (fromConfig ?? fromField ?? MAX_INPUT_TOKENS);
}

function localizedText(value, language) {
  if (!isObject(value)) return "";
  const text = value[language] ?? value.en ?? value.zh;
  return typeof text === "string" ? text.trim() : "";
}

function languageOf(site) {
  return site?.id === SITE_CN ? "zh" : "en";
}

/** Parses upstream `/algo/api/v2/model/list` JSON into normalized entries. */
export function parseCatalog(payload) {
  for (const scene of SCENES) {
    const list = payload?.[scene];
    if (!Array.isArray(list)) continue;
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (!isObject(item) || item.enable === false) continue;
      const key = typeof item.key === "string" ? item.key.trim() : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        name: typeof item.display_name === "string" && item.display_name.trim() ? item.display_name.trim() : key,
        rate: typeof item.price_factor === "number" && Number.isFinite(item.price_factor) ? item.price_factor : null,
        vision: item.is_vl === true,
        reasoning: item.is_reasoning === true,
        tools: true,
        context: contextOf(item),
        output: MAX_OUTPUT_TOKENS,
        isDefault: item.is_default === true,
      });
    }
    if (out.length) return out;
  }
  return [];
}

/**
 * Parses the desktop `chat-modes` schema (schema_version 2).
 *
 * Only system models using QwenWork's own agent harness (`oc`) are exposed:
 * entries for Codex/other harnesses cannot be driven through the
 * `agent_chat_generation` gateway, and BYOK entries lack the custom endpoint
 * payload this plugin does not implement. Duplicate keys are resolved in
 * favour of the physical "frontier" entry, which is what the desktop client's
 * model picker displays next to the tier aliases.
 */
export function parseChatModes(payload, site = SITES[SITE_CN]) {
  const list = payload?.catalog;
  if (!Array.isArray(list)) return [];
  const language = languageOf(site);
  const picked = new Map();
  for (const [index, item] of list.entries()) {
    if (!isObject(item) || item.enable === false) continue;
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!key) continue;
    const harness = typeof item.harness === "string" ? item.harness.trim() : "";
    if (harness && harness !== "oc") continue;
    const source = typeof item.source === "string" ? item.source.trim() : "";
    if (source && source !== "system") continue;

    const name =
      localizedText(item.i18n?.display_name, language) ||
      (typeof item.display_name === "string" && item.display_name.trim()) ||
      key;
    const rate =
      typeof item.price_factor === "number" && Number.isFinite(item.price_factor) ? item.price_factor : null;
    const entry = {
      key,
      name,
      rate,
      vision: item.is_vl === true,
      reasoning: item.is_reasoning === true,
      tools: true,
      context: contextOf(item),
      output: MAX_OUTPUT_TOKENS,
      isDefault: item.is_default === true,
      frontier: item.frontier === true,
      format: typeof item.format === "string" ? item.format : "",
      harness,
    };
    const score = (entry.frontier ? 8 : 0) + (entry.isDefault ? 4 : 0) + (entry.vision ? 1 : 0);
    const previous = picked.get(key);
    if (!previous || score >= previous.score) picked.set(key, { entry, score, order: index });
  }
  return [...picked.values()]
    .sort((a, b) => Number(b.entry.frontier === true) - Number(a.entry.frontier === true) || a.order - b.order)
    .map(({ entry }) => entry);
}

export function buildModel(entry, { gateway, providerId }) {
  const id = String(entry.key ?? "").trim();
  const vision = entry.vision !== false;
  const reasoning = entry.reasoning === true;
  const toolCall = entry.tools !== false;
  const input = vision ? ["text", "image"] : ["text"];
  return {
    id,
    name: entry.name || id,
    limit: {
      context: positiveNumber(entry.context) ?? MAX_INPUT_TOKENS,
      output: positiveNumber(entry.output) ?? MAX_OUTPUT_TOKENS,
    },
    reasoning,
    tool_call: toolCall,
    attachment: vision,
    // Kept for the infer-body mapping, which needs the raw capability flags
    // and the upstream protocol (`openai/chat-completions` / `anthropic/messages`).
    vision,
    apiFormat: typeof entry.format === "string" ? entry.format : "",
    temperature: true,
    structured_output: false,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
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
    api: { id, url: `${gateway.replace(/\/+$/, "")}/v1`, npm: NPM },
  };
}

export function buildProviderModels(entries, { gateway, providerId }) {
  const models = {};
  for (const entry of entries) {
    if (!isObject(entry) || !entry.key) continue;
    models[entry.key] = buildModel(entry, { gateway, providerId });
  }
  return models;
}

export function builtinModelCatalog(site, gateway) {
  const seed = fallbackModels(site.id).map((model) => ({
    ...model,
    context: MAX_INPUT_TOKENS,
    output: MAX_OUTPUT_TOKENS,
  }));
  return buildProviderModels(seed, { gateway, providerId: site.provider });
}

/** Headers used by the desktop chat-modes endpoint (Bearer device token). */
export function chatModesHeaders(credential, site = SITES[SITE_CN], { platform = process.platform, arch = process.arch } = {}) {
  const token = typeof credential?.token === "string" ? credential.token.trim() : "";
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "X-QwenWork-Version": site.appVersion,
    "X-QwenWork-Release-Version": site.appReleaseVersion,
    "X-QwenWork-Build": site.appBuild,
    "X-QwenWork-Platform": platform,
    "X-QwenWork-Arch": arch,
    "X-QwenWork-Channel": site.channel || "stable",
  };
}

function abortContext(signal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener?.("abort", onAbort, { once: true });
  const combined = signal ? AbortSignal.any?.([signal, controller.signal]) ?? controller.signal : controller.signal;
  return {
    signal: combined,
    done() {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
    },
  };
}

async function readCatalogJson(response, label) {
  const text = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) {
    const error = new Error(`QwenWork ${label}鉴权失败（HTTP ${response.status}）：${text.slice(0, 200)}`);
    error.kind = "auth";
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`QwenWork ${label}请求失败（HTTP ${response.status}）：${text.slice(0, 200)}`);
    error.kind = "upstream";
    throw error;
  }
  let raw = text;
  try {
    if (looksEncoded(text)) raw = decodeBody(text);
  } catch {
    /* keep the original text so the JSON error below is more useful */
  }
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error(`QwenWork ${label}响应不是合法 JSON`);
    error.kind = "upstream";
    throw error;
  }
}

/** Fetches the desktop `chat-modes` catalogue (real model keys). */
export async function fetchChatModes({
  credential,
  gateway,
  site = SITES[SITE_CN],
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
  signal,
}) {
  const url = `${String(gateway).replace(/\/+$/, "")}${CHAT_MODES_PATH}`;
  const context = abortContext(signal, timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: chatModesHeaders(credential, site),
      signal: context.signal,
      redirect: "error",
    });
    return parseChatModes(await readCatalogJson(response, "模型列表"), site);
  } catch (error) {
    if (error?.name === "AbortError" && !signal?.aborted) {
      const timeout = new Error("QwenWork 模型列表请求超时");
      timeout.kind = "upstream";
      throw timeout;
    }
    throw error;
  } finally {
    context.done();
  }
}

/** Fetches the signed legacy catalogue; rejects with `.kind === "auth"` on 401/403. */
export async function fetchCatalog({
  credential,
  gateway,
  cosyVersion,
  machineId,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
  signal,
}) {
  const url = `${String(gateway).replace(/\/+$/, "")}${CATALOG_PATH}`;
  const { headers } = buildCosyHeaders({
    url,
    credential,
    machineId,
    cosyVersion,
    mode: "json",
  });
  const context = abortContext(signal, timeoutMs);
  try {
    const response = await fetchImpl(url, { headers, signal: context.signal, redirect: "error" });
    return parseCatalog(await readCatalogJson(response, "模型列表"));
  } catch (error) {
    if (error?.name === "AbortError" && !signal?.aborted) {
      const timeout = new Error("QwenWork 模型列表请求超时");
      timeout.kind = "upstream";
      throw timeout;
    }
    throw error;
  } finally {
    context.done();
  }
}

export async function listModelsForAccount({
  credential,
  gateway,
  site,
  cosyVersion,
  machineId,
  fetchImpl,
  timeoutMs,
  signal,
}) {
  const results = await Promise.allSettled([
    fetchChatModes({ credential, gateway, site, fetchImpl, timeoutMs, signal }),
    fetchCatalog({ credential, gateway, cosyVersion, machineId, fetchImpl, timeoutMs, signal }),
  ]);
  const entries = [];
  const seen = new Set();
  const errors = [];
  for (const result of results) {
    if (result.status === "rejected") {
      errors.push(result.reason);
      continue;
    }
    for (const entry of result.value) {
      if (!isObject(entry) || !entry.key || seen.has(entry.key)) continue;
      seen.add(entry.key);
      entries.push(entry);
    }
  }
  if (entries.length) return buildProviderModels(entries, { gateway, providerId: site.provider });
  const authError = errors.find((error) => error?.kind === "auth");
  if (authError) throw authError;
  if (errors.length) throw errors[0];
  return builtinModelCatalog(site, gateway);
}
