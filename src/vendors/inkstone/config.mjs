// Plugin options for the InkStone provider.

import { BASE, CONSOLE, DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  consoleOrigin: ["consoleOrigin", "console_origin", "consoleBaseURL", "console_base_url"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
});

export function normalizeBaseURL(value, label = "端砚 API 地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "端砚 API 地址", BASE);
  const consoleOrigin = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.consoleOrigin), "端砚控制台地址", CONSOLE);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const browserPathRaw = firstDefined(raw, OPTION_ALIASES.browserPath);
  const poll = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const loginTimeout = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  return {
    baseURL,
    consoleOrigin,
    timeoutMs,
    browserPath: typeof browserPathRaw === "string" ? browserPathRaw.trim() : "",
    browserPollMs: Math.min(10_000, Math.max(50, Math.round(poll ?? DEFAULT_OPTIONS.browserPollMs))),
    browserLoginTimeoutMs: Math.min(900_000, Math.max(100, Math.round(loginTimeout ?? DEFAULT_OPTIONS.browserLoginTimeoutMs))),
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
  return normalizeBaseURL(stored || fallback, "端砚 API 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
