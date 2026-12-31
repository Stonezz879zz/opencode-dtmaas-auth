// Plugin options for OpenCode Zen Free.

import { BASE, DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID, MODELS_URL } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  modelsURL: ["modelsURL", "models_url", "modelsUrl"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  clientVersion: ["clientVersion", "client_version"],
  projectId: ["projectId", "project_id"],
});

export function normalizeBaseURL(value, label = "Zen API 地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "Zen API 地址", BASE);
  const modelsURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.modelsURL), "Zen 模型列表地址", MODELS_URL);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const versionRaw = firstDefined(raw, OPTION_ALIASES.clientVersion);
  const projectRaw = firstDefined(raw, OPTION_ALIASES.projectId);
  return {
    baseURL,
    modelsURL,
    timeoutMs,
    clientVersion: typeof versionRaw === "string" && versionRaw.trim() ? versionRaw.trim() : DEFAULT_OPTIONS.clientVersion,
    projectId: typeof projectRaw === "string" ? projectRaw.trim() : "",
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function baseURLOf(auth, options = {}) {
  const metadata = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const stored = typeof metadata.baseURL === "string" ? metadata.baseURL.trim() : "";
  const fallback = typeof options.baseURL === "string" && options.baseURL.trim() ? options.baseURL : BASE;
  return normalizeBaseURL(stored || fallback, "Zen API 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
