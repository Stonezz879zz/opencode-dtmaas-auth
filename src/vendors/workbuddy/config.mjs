// Plugin options for the WorkBuddy providers.

import { DEFAULT_TIMEOUT_MS } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";

const OPTION_ALIASES = Object.freeze({
  timeoutMs: ["timeoutMs", "timeout_ms"],
  endpoint: ["endpoint", "baseURL", "base_url", "baseUrl"],
});

export function normalizeOptions(raw = {}) {
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const endpointRaw = firstDefined(raw, OPTION_ALIASES.endpoint);
  return {
    timeoutMs,
    endpoint: typeof endpointRaw === "string" && /^https:\/\//.test(endpointRaw.trim()) ? endpointRaw.trim().replace(/\/+$/, "") : "",
  };
}

export function resolveOptions(input = {}, explicitOptions = {}) {
  const raw = {
    ...(input?.magpie?.options && typeof input.magpie.options === "object" ? input.magpie.options : {}),
    ...(explicitOptions && typeof explicitOptions === "object" ? explicitOptions : {}),
  };
  return normalizeOptions(raw);
}

export function siteWithOptions(site, options = {}) {
  if (!options.endpoint) return site;
  return { ...site, endpoint: options.endpoint };
}
