// Option normalization and gateway URL resolution for QwenWork.

import { collectProviderOptions } from "../../shared/options.mjs";
import { isObject } from "../../shared/util.mjs";
import { normalizeBaseURL } from "../../shared/url.mjs";
import { siteOf } from "./sites.mjs";

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: "",
  timeoutMs: 30_000,
  loginTimeoutMs: 300_000,
  pollMs: 2_000,
  machineId: "",
});

export const AUTH_OPTION_SPECS = Object.freeze([]);

function numberIn(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
}

export function normalizeOptions(raw = {}, siteId) {
  const site = siteOf(siteId);
  const baseURL = normalizeBaseURL(raw.base_url ?? raw.baseURL, "QwenWork 网关地址", site.gateway);
  return {
    baseURL: baseURL === site.gateway ? "" : baseURL,
    timeoutMs: numberIn(raw.timeout_ms ?? raw.timeoutMs, DEFAULT_OPTIONS.timeoutMs, 1_000, 120_000),
    loginTimeoutMs: numberIn(
      raw.login_timeout_ms ?? raw.loginTimeoutMs,
      DEFAULT_OPTIONS.loginTimeoutMs,
      30_000,
      900_000,
    ),
    pollMs: numberIn(raw.poll_ms ?? raw.pollMs, DEFAULT_OPTIONS.pollMs, 500, 10_000),
    machineId: typeof raw.machine_id === "string" ? raw.machine_id.trim() : "",
  };
}

export function collectRawOptions(input, explicitOptions, siteId) {
  return collectProviderOptions(input, explicitOptions, {
    providerId: siteOf(siteId).provider,
    optionKeys: [],
  });
}

export function resolveOptions(input, explicitOptions, siteId) {
  return normalizeOptions(collectRawOptions(input, explicitOptions, siteId), siteId);
}

/** Gateway origin for an account: metadata override > plugin option > site default. */
export function gatewayOf(auth, options = {}, siteId) {
  const site = siteOf(siteId);
  const fromMetadata = isObject(auth?.metadata) ? auth.metadata.baseURL : "";
  if (typeof fromMetadata === "string" && fromMetadata.trim()) {
    return normalizeBaseURL(fromMetadata, "QwenWork 网关地址", site.gateway);
  }
  return normalizeBaseURL(options.baseURL || site.gateway, "QwenWork 网关地址", site.gateway);
}
