// Plugin options for PhanthyCode.

import { BASE, DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

export function normalizeBaseURL(value, label = "PhanthyCode 地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const base = normalizeBaseURL(firstDefined(raw, ["baseURL", "baseUrl", "base_url", "base"]), "PhanthyCode 地址", BASE);
  let timeoutMs = toNumber(firstDefined(raw, ["timeoutMs", "timeout_ms"])) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  return { base, timeoutMs };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions({ ...collectRawOptions(input, explicitOptions), ...(explicitOptions && typeof explicitOptions === "object" ? explicitOptions : {}) });
}

export function baseOf(auth, options = {}) {
  const stored = auth?.metadata?.base;
  return normalizeBaseURL(typeof stored === "string" && stored.trim() ? stored : options.base || BASE, "PhanthyCode 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}

export { DEFAULT_OPTIONS };
