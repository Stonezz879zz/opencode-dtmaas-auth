// Plugin options for the Qiniu provider.

import { BASE, COST_URL, DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID, MARKET_URL } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  marketURL: ["marketURL", "market_url", "marketUrl"],
  costURL: ["costURL", "cost_url", "costUrl"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
});

export function normalizeBaseURL(value, label = "七牛云 API 地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "七牛云 API 地址", BASE);
  const marketURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.marketURL), "七牛云模型市场地址", MARKET_URL);
  const costURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.costURL), "七牛云账单地址", COST_URL);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  return { baseURL, marketURL, costURL, timeoutMs };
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
  return normalizeBaseURL(stored || fallback, "七牛云 API 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
