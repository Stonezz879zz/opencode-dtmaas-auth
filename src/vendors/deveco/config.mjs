// Plugin options for the DevEco Code provider.

import { DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";

const OPTION_ALIASES = Object.freeze({
  timeoutMs: ["timeoutMs", "timeout_ms"],
  loginWaitMs: ["loginWaitMs", "login_wait_ms"],
  studio: ["studio", "baseURL", "base_url", "baseUrl"],
});

export function normalizeOptions(raw = {}) {
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const login = toNumber(firstDefined(raw, OPTION_ALIASES.loginWaitMs));
  const studioRaw = firstDefined(raw, OPTION_ALIASES.studio);
  return {
    timeoutMs,
    loginWaitMs: Math.min(900_000, Math.max(5_000, Math.round(login ?? 600_000))),
    studio: typeof studioRaw === "string" && /^https:\/\//.test(studioRaw.trim()) ? studioRaw.trim().replace(/\/+$/, "") : "",
  };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions({ ...collectRawOptions(input, explicitOptions), ...(explicitOptions?.fetchImpl ? {} : {}) });
}
