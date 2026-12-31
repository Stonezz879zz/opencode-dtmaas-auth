// Plugin options, endpoint derivation and gateway URL mapping for MegaSeek.

import {
  BASE,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  OPTION_KEYS,
} from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import {
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  seedUsage: ["seedUsage", "seed_usage"],
  validateKeyOnLogin: ["validateKeyOnLogin", "validate_key_on_login"],
});

export function normalizeBaseURL(value, label = "MegaSeek API 地址", fallback = BASE) {
  const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE;
  return normalizeSharedBaseURL(value, label, fallbackURL);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "MegaSeek API 地址", BASE);

  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs));
  if (timeoutMs === undefined) timeoutMs = DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));

  const bool = (key, fallback) => {
    const value = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof value === "boolean" ? value : fallback;
  };

  return {
    baseURL,
    timeoutMs,
    seedUsage: bool("seedUsage", DEFAULT_OPTIONS.seedUsage),
    validateKeyOnLogin: bool("validateKeyOnLogin", DEFAULT_OPTIONS.validateKeyOnLogin),
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: OPTION_KEYS });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

/** Base URL for one account: metadata.baseURL wins, then the plugin option. */
export function baseURLOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.baseURL === "string" ? metadata.baseURL.trim() : "";
  const fallback = typeof options.baseURL === "string" && options.baseURL.trim() ? options.baseURL : BASE;
  return normalizeBaseURL(stored || fallback, "MegaSeek API 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
