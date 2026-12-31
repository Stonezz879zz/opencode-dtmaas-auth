// Option normalisation and URL resolution for BosAgent.

import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL } from "../../shared/url.mjs";
import { BASE, DEFAULT_OPTIONS } from "./constants.mjs";

const OPTION_KEYS = ["baseURL", "modelsURL", "timeoutMs", "region"];

export function normalizeOptions(raw = {}) {
  const opt = { ...DEFAULT_OPTIONS };
  if (raw.baseURL) opt.baseURL = normalizeBaseURL(raw.baseURL, "baseURL", BASE);
  if (raw.modelsURL) opt.modelsURL = String(raw.modelsURL).trim();
  if (raw.region) opt.region = String(raw.region).toLowerCase();
  const timeout = Number(raw.timeoutMs);
  if (Number.isFinite(timeout) && timeout > 0) opt.timeoutMs = timeout;
  return opt;
}

export function collectRawOptions(input, explicitOptions) {
  return collectProviderOptions(input, explicitOptions, {
    providerId: "bosagent",
    optionKeys: OPTION_KEYS,
  });
}

export function resolveOptions(input, explicitOptions) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function baseURLOf(auth, options) {
  if (auth?.metadata?.baseURL) return normalizeBaseURL(auth.metadata.baseURL, "baseURL", BASE);
  return options.baseURL;
}

export function modelsURLOf(auth, options) {
  if (auth?.metadata?.modelsURL) return String(auth.metadata.modelsURL).trim();
  return options.modelsURL;
}