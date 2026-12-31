// Plugin options for the Raccoon provider.

import { DEFAULT_OPTIONS, DEFAULT_TIMEOUT_MS, ID, SITE } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { normalizeBaseURL as normalizeSharedBaseURL, resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  site: ["site", "baseURL", "base_url", "baseUrl"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
});

export function normalizeOptions(raw = {}) {
  const site = normalizeSharedBaseURL(firstDefined(raw, OPTION_ALIASES.site), "小浣熊站点地址", SITE);
  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs)) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  return { site, timeoutMs };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function siteOf(auth, options = {}) {
  const metadata = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const stored = typeof metadata.site === "string" ? metadata.site.trim() : "";
  const fallback = typeof options.site === "string" && options.site.trim() ? options.site : SITE;
  return normalizeSharedBaseURL(stored || fallback, "小浣熊站点地址", SITE);
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}

export { DEFAULT_OPTIONS };
