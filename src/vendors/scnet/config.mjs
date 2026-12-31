// Plugin options for the SCNet provider.

import { DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import {
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";
import { BASE } from "./constants.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  serial: ["serial", "biosSerial", "bios_serial"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
});

export function normalizeBaseURL(value, label = "SCNet API 地址", fallback = BASE) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE);
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "SCNet API 地址", BASE);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const serialRaw = firstDefined(raw, OPTION_ALIASES.serial);
  const browserPathRaw = firstDefined(raw, OPTION_ALIASES.browserPath);
  const poll = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const browserPollMs = Math.min(10_000, Math.max(50, Math.round(poll ?? 1_000)));
  const loginTimeout = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  const browserLoginTimeoutMs = Math.min(900_000, Math.max(100, Math.round(loginTimeout ?? 300_000)));
  return {
    baseURL,
    timeoutMs,
    serial: typeof serialRaw === "string" ? serialRaw.trim() : "",
    browserPath: typeof browserPathRaw === "string" ? browserPathRaw.trim() : "",
    browserPollMs,
    browserLoginTimeoutMs,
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
  return normalizeBaseURL(stored || fallback, "SCNet API 地址", BASE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
