// Plugin options for CodeArts.

import { DEFAULT_TIMEOUT_MS, ID } from "./constants.mjs";
import { firstDefined, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { resolveTargetURL as resolveSharedTargetURL } from "../../shared/url.mjs";

export function normalizeOptions(raw = {}) {
  let timeoutMs = toNumber(firstDefined(raw, ["timeoutMs", "timeout_ms"])) ?? DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(120_000, Math.max(1_000, Math.round(timeoutMs)));
  const stationRaw = firstDefined(raw, ["station"]);
  return { timeoutMs, station: stationRaw === "international" ? "international" : "mainland" };
}

export function collectRawOptions(input, explicitOptions = {}) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: [] });
}

export function resolveOptions(input, explicitOptions = {}) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL);
}
