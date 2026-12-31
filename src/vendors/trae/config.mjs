// Plugin options for the Trae providers.

import { DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS } from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  timeoutMs: ["timeoutMs", "timeout_ms"],
  signInTimeoutMs: ["signInTimeoutMs", "sign_in_timeout_ms"],
  functionName: ["functionName", "function_name"],
  apiHost: ["apiHost", "api_host"],
  authHost: ["authHost", "auth_host"],
  v5: ["v5", "agentV5", "agent_v5"],
});

function flagOf(value, fallback = true) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  return !/^(?:0|false|off|no)$/i.test(String(value).trim());
}

export function normalizeOptions(raw = {}) {
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const signRaw = toNumber(firstDefined(raw, OPTION_ALIASES.signInTimeoutMs));
  const signInTimeoutMs = Math.min(900_000, Math.max(5_000, Math.round(signRaw ?? DEFAULT_OPTIONS.signInTimeoutMs)));
  const fnRaw = firstDefined(raw, OPTION_ALIASES.functionName);
  const apiRaw = firstDefined(raw, OPTION_ALIASES.apiHost);
  const authRaw = firstDefined(raw, OPTION_ALIASES.authHost);
  return {
    timeoutMs,
    signInTimeoutMs,
    functionName: typeof fnRaw === "string" ? fnRaw.trim() : "",
    apiHost: typeof apiRaw === "string" ? apiRaw.trim() : "",
    authHost: typeof authRaw === "string" ? authRaw.trim() : "",
    v5: flagOf(firstDefined(raw, OPTION_ALIASES.v5), DEFAULT_OPTIONS.v5),
  };
}

export function collectRawOptions(input, explicitOptions = {}, providerId) {
  return collectProviderOptions(input, explicitOptions, { providerId, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}, providerId) {
  return normalizeOptions(collectRawOptions(input, explicitOptions, providerId));
}

export function isTraeHost(host) {
  try {
    const u = new URL(host);
    return u.protocol === "https:" && /(?:^|\.)(trae\.cn|trae\.ai|mchost\.guru)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

export function namedHost(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).origin;
  } catch {
    return "";
  }
}

export function hostOf(auth, site, options = {}) {
  const stored = namedHost(auth?.api);
  if (stored && isTraeHost(stored)) return stored;
  const override = namedHost(options.apiHost);
  if (override && isTraeHost(override)) return override;
  if (site.id === "trae-global") {
    const region = String(auth?.region ?? "").toUpperCase();
    if (/^US(?:[-_ ]|$)/.test(region)) return site.hosts.us;
  }
  return site.hosts.api;
}

export function authHostOf(auth, site, options = {}) {
  const stored = namedHost(auth?.authHost);
  if (stored && isTraeHost(stored)) return stored;
  const override = namedHost(options.authHost);
  if (override && isTraeHost(override)) return override;
  return site.hosts.auth;
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}

export function isObjectMeta(value) {
  return isObject(value);
}
