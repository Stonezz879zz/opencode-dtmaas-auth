// Plugin options and base URL derivation for freecode.sh.

import {
  API_ORIGIN,
  AUTH_ORIGIN,
  CLIENT_VERSION,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ENGINE_VERSION,
  ID,
} from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import {
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  apiOrigin: ["apiOrigin", "api_origin", "baseURL", "baseUrl", "base_url"],
  authOrigin: ["authOrigin", "auth_origin"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  clientVersion: ["clientVersion", "client_version"],
  engineVersion: ["engineVersion", "engine_version"],
});

export function normalizeBaseURL(value, label = "FreeCode API 地址", fallback = API_ORIGIN) {
  return normalizeSharedBaseURL(value, label, typeof fallback === "string" && fallback.trim() ? fallback.trim() : API_ORIGIN);
}

export function normalizeOptions(raw = {}) {
  const apiOrigin = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.apiOrigin), "FreeCode API 地址", API_ORIGIN);
  const authOrigin = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.authOrigin), "FreeCode 认证地址", AUTH_ORIGIN);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const clientRaw = firstDefined(raw, OPTION_ALIASES.clientVersion);
  const engineRaw = firstDefined(raw, OPTION_ALIASES.engineVersion);
  return {
    apiOrigin,
    authOrigin,
    timeoutMs,
    clientVersion: typeof clientRaw === "string" && clientRaw.trim() ? clientRaw.trim() : DEFAULT_OPTIONS.clientVersion,
    engineVersion: typeof engineRaw === "string" && engineRaw.trim() ? engineRaw.trim() : ENGINE_VERSION || DEFAULT_OPTIONS.engineVersion,
    pollScale: toNumber(firstDefined(raw, ["pollScale", "poll_scale"])),
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function inferenceBase(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.apiOrigin === "string" ? metadata.apiOrigin.trim() : "";
  const fallback = typeof options.apiOrigin === "string" && options.apiOrigin.trim() ? options.apiOrigin : API_ORIGIN;
  const origin = normalizeBaseURL(stored || fallback, "FreeCode API 地址", API_ORIGIN);
  return `${origin.replace(/\/+$/, "")}/api/workspace/inference/v1`;
}

export function apiOriginOf(auth, options = {}) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof metadata.apiOrigin === "string" ? metadata.apiOrigin.trim() : "";
  const fallback = typeof options.apiOrigin === "string" && options.apiOrigin.trim() ? options.apiOrigin : API_ORIGIN;
  return normalizeBaseURL(stored || fallback, "FreeCode API 地址", API_ORIGIN);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
