// Plugin options for WPS 灵犀.

import { BASE, DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
  maxPromptKb: ["maxPromptKb", "max_prompt_kb"],
});

export function normalizeBaseURL(value, label = "WPS 灵犀地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "WPS 灵犀地址", BASE);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(600_000, Math.max(1_000, Math.round(timeoutMs)));
  const rawBrowserPath = firstDefined(raw, OPTION_ALIASES.browserPath);
  const poll = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const loginTimeout = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  const maxPromptKb = toNumber(firstDefined(raw, OPTION_ALIASES.maxPromptKb));
  return {
    baseURL,
    timeoutMs,
    browserPath: typeof rawBrowserPath === "string" ? rawBrowserPath.trim() : "",
    browserPollMs: Math.min(10_000, Math.max(50, Math.round(poll ?? DEFAULT_OPTIONS.browserPollMs))),
    browserLoginTimeoutMs: Math.min(900_000, Math.max(100, Math.round(loginTimeout ?? DEFAULT_OPTIONS.browserLoginTimeoutMs))),
    maxPromptKb: Number.isFinite(maxPromptKb) && maxPromptKb >= 32 ? Math.round(maxPromptKb) : 320,
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function baseOf(auth, options = {}) {
  const host = isObject(auth?.metadata) && typeof auth.metadata.host === "string" ? auth.metadata.host.trim() : "";
  return normalizeBaseURL(host || options.baseURL || BASE, "WPS 灵犀地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}

export { DEFAULT_TIMEOUT_MS };
