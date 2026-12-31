// Plugin options for the MiniMax Code providers.

import { DEFAULT_TIMEOUT_MS } from "./constants.mjs";
import { firstDefined, isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  timeoutMs: ["timeoutMs", "timeout_ms"],
  accountOrigin: ["accountOrigin", "account_origin"],
  llmOrigin: ["llmOrigin", "llm_origin"],
  agentOrigin: ["agentOrigin", "agent_origin"],
  pollScale: ["pollScale", "poll_scale"],
});

export function normalizeOptions(raw = {}) {
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const str = (key) => {
    const v = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof v === "string" ? v.trim() : "";
  };
  const poll = toNumber(firstDefined(raw, OPTION_ALIASES.pollScale));
  return {
    timeoutMs,
    accountOrigin: str("accountOrigin"),
    llmOrigin: str("llmOrigin"),
    agentOrigin: str("agentOrigin"),
    pollScale: Number.isFinite(poll) ? Math.max(0, poll) : 1,
  };
}

export function collectRawOptions(input, explicitOptions = {}, providerId) {
  return collectProviderOptions(input, explicitOptions, { providerId, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}, providerId) {
  return normalizeOptions(collectRawOptions(input, explicitOptions, providerId));
}

/** Site with optional test overrides applied. */
export function siteWithOptions(site, options = {}) {
  return {
    ...site,
    ...(options.accountOrigin ? { account: options.accountOrigin } : {}),
    ...(options.llmOrigin ? { llm: options.llmOrigin } : {}),
    ...(options.agentOrigin ? { agent: options.agentOrigin, agentFallback: "" } : {}),
  };
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}

export { isObject };
