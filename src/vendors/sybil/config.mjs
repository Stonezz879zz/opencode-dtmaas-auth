// Plugin options, endpoint derivation and gateway URL mapping for Sybil.

import {
  BASE,
  BROWSER_LOGIN_URL,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  OPTION_KEYS,
  ORIGIN,
} from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import {
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  consoleOrigin: ["consoleOrigin", "console_origin", "consoleBaseURL", "console_base_url"],
  browserLoginUrl: ["browserLoginUrl", "browser_login_url"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  includeNonChat: ["includeNonChat", "include_non_chat"],
  validateKeyOnLogin: ["validateKeyOnLogin", "validate_key_on_login"],
});

export function normalizeBaseURL(value, label = "Sybil API 地址", fallback = BASE) {
  const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE;
  return normalizeSharedBaseURL(value, label, fallbackURL);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "Sybil API 地址", BASE);
  const consoleOrigin = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.consoleOrigin),
    "Sybil 控制台地址",
    ORIGIN,
  );
  const browserLoginUrl = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.browserLoginUrl),
    "Sybil 浏览器登录页",
    `${consoleOrigin}/keys`,
  );

  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs));
  if (timeoutMs === undefined) timeoutMs = DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));

  const rawBrowserPath = firstDefined(raw, OPTION_ALIASES.browserPath);
  const browserPath = typeof rawBrowserPath === "string" ? rawBrowserPath.trim() : "";
  const browserPollNumber = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const browserPollMs = Math.min(10_000, Math.max(50, Math.round(browserPollNumber ?? DEFAULT_OPTIONS.browserPollMs)));
  const browserLoginTimeoutNumber = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  const browserLoginTimeoutMs = Math.min(
    900_000,
    Math.max(100, Math.round(browserLoginTimeoutNumber ?? DEFAULT_OPTIONS.browserLoginTimeoutMs)),
  );

  const bool = (key, fallback) => {
    const value = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof value === "boolean" ? value : fallback;
  };

  return {
    baseURL,
    consoleOrigin,
    browserLoginUrl: browserLoginUrl || BROWSER_LOGIN_URL,
    browserPath,
    browserPollMs,
    browserLoginTimeoutMs,
    timeoutMs,
    includeNonChat: bool("includeNonChat", DEFAULT_OPTIONS.includeNonChat),
    validateKeyOnLogin: bool("validateKeyOnLogin", DEFAULT_OPTIONS.validateKeyOnLogin),
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: OPTION_KEYS });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

/** Inference base URL for one account: metadata.baseURL wins, then the plugin option. */
export function baseURLOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.baseURL === "string" ? metadata.baseURL.trim() : "";
  const fallback = typeof options.baseURL === "string" && options.baseURL.trim() ? options.baseURL : BASE;
  return normalizeBaseURL(stored || fallback, "Sybil API 地址", BASE);
}

/** Hub/console origin for account and quota calls: metadata wins, then option, then sybil.com. */
export function consoleOriginOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.consoleOrigin === "string" ? metadata.consoleOrigin.trim() : "";
  const fallback =
    typeof options.consoleOrigin === "string" && options.consoleOrigin.trim() ? options.consoleOrigin : ORIGIN;
  return normalizeBaseURL(stored || fallback, "Sybil 控制台地址", ORIGIN);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
