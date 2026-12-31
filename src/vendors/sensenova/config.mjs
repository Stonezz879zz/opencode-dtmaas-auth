// Plugin options and endpoint resolution for SenseNova.

import {
  BASE,
  BROWSER_LOGIN_TIMEOUT_MS,
  BROWSER_POLL_MS,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  ORIGIN,
  QUOTA_TTL_MS,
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
  timeoutMs: ["timeoutMs", "timeout_ms"],
  quotaTtlMs: ["quotaTtlMs", "quota_ttl_ms"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
  validateKeyOnLogin: ["validateKeyOnLogin", "validate_key_on_login"],
});

export function normalizeBaseURL(value, label = "SenseNova API 地址", fallback = BASE) {
  const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE;
  return normalizeSharedBaseURL(value, label, fallbackURL);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "SenseNova API 地址", BASE);
  const consoleOrigin = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.consoleOrigin),
    "SenseNova 控制台地址",
    ORIGIN,
  );
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const quotaNumber = toNumber(firstDefined(raw, OPTION_ALIASES.quotaTtlMs));
  const quotaTtlMs = Math.max(0, Math.round(quotaNumber ?? QUOTA_TTL_MS));
  const rawBrowserPath = firstDefined(raw, OPTION_ALIASES.browserPath);
  const browserPath = typeof rawBrowserPath === "string" ? rawBrowserPath.trim() : "";
  const poll = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const browserPollMs = Math.min(10_000, Math.max(50, Math.round(poll ?? BROWSER_POLL_MS)));
  const timeout = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  const browserLoginTimeoutMs = Math.min(
    900_000,
    Math.max(100, Math.round(timeout ?? BROWSER_LOGIN_TIMEOUT_MS)),
  );
  const validateRaw = firstDefined(raw, OPTION_ALIASES.validateKeyOnLogin);
  return {
    baseURL,
    consoleOrigin,
    timeoutMs,
    quotaTtlMs,
    browserPath,
    browserPollMs,
    browserLoginTimeoutMs,
    validateKeyOnLogin: typeof validateRaw === "boolean" ? validateRaw : true,
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function baseURLOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.baseURL === "string" ? metadata.baseURL.trim() : "";
  const fallback = typeof options.baseURL === "string" && options.baseURL.trim() ? options.baseURL : BASE;
  return normalizeBaseURL(stored || fallback, "SenseNova API 地址", BASE);
}

export function consoleOriginOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.consoleOrigin === "string" ? metadata.consoleOrigin.trim() : "";
  const fallback =
    typeof options.consoleOrigin === "string" && options.consoleOrigin.trim() ? options.consoleOrigin : ORIGIN;
  return normalizeBaseURL(stored || fallback, "SenseNova 控制台地址", ORIGIN);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
