// Plugin options, region/workspace endpoint derivation and gateway URL mapping
// for Alibaba Cloud Bailian (Model Studio / DashScope).

import {
  BASE,
  BSS_ENDPOINT,
  CODING_BASE,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  OPTION_KEYS,
  REGIONS,
  SITES,
} from "./constants.mjs";
import { keyTypeOf, regionOf, siteOf, workspaceOf } from "./auth.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { firstDefined } from "../../shared/util.mjs";
import {
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  site: ["site"],
  region: ["region"],
  workspaceId: ["workspaceId", "workspace_id"],
  baseURL: ["baseURL", "baseUrl", "base_url"],
  codingBaseURL: ["codingBaseURL", "codingBaseUrl", "coding_base_url"],
  bssEndpoint: ["bssEndpoint", "bss_endpoint"],
  browserLoginUrl: ["browserLoginUrl", "browser_login_url"],
  browserPath: ["browserPath", "browser_path"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  includeNonChat: ["includeNonChat", "include_non_chat"],
  validateKeyOnLogin: ["validateKeyOnLogin", "validate_key_on_login"],
});

export function normalizeBaseURL(value, label = "百炼 API 地址", fallback = BASE) {
  const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE;
  return normalizeSharedBaseURL(value, label, fallbackURL);
}

function normalizeSite(value) {
  const site = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!site) return DEFAULT_OPTIONS.site;
  if (!SITES[site]) throw new Error(`百炼站点无效：${value}（可选 cn / intl）`);
  return site;
}

function normalizeRegion(value, site) {
  const region = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!region) return SITES[site].defaultRegion;
  if (!REGIONS[region]) {
    throw new Error(`百炼地域无效：${value}（可选 ${Object.keys(REGIONS).join(" / ")}）`);
  }
  return region;
}

function normalizeWorkspaceId(value) {
  if (value === undefined || value === null || value === "") return "";
  const workspaceId = String(value).trim();
  if (!workspaceId) return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(workspaceId)) {
    throw new Error("百炼 workspace_id 格式不正确（应为业务空间 ID，例如 ws-xxxxxxxxxxxx）");
  }
  return workspaceId;
}

/** https://{WorkspaceId}.{region-code}.maas.aliyuncs.com/compatible-mode/v1 */
export function standardBaseURL(site, region, workspaceId = "") {
  const regionInfo = REGIONS[region] ?? REGIONS.beijing;
  let host;
  if (workspaceId) host = `${workspaceId}.${regionInfo.code}.maas.aliyuncs.com`;
  else if (regionInfo.legacyHost) host = regionInfo.legacyHost;
  else {
    throw new Error(
      `阿里云百炼地域「${regionInfo.label}」没有旧版公共域名，请在插件选项或账号 metadata 中配置 workspace_id（业务空间 ID）`,
    );
  }
  return `https://${host}/compatible-mode/v1`;
}

/** Coding Plan host per site; Token Plan / custom gateways use base_url/coding_base_url. */
export function codingBaseURLFor(site) {
  return `https://${SITES[site]?.codingHost ?? SITES.cn.codingHost}/v1`;
}

export function normalizeOptions(raw = {}) {
  const site = normalizeSite(firstDefined(raw, OPTION_ALIASES.site));
  const region = normalizeRegion(firstDefined(raw, OPTION_ALIASES.region), site);
  const workspaceId = normalizeWorkspaceId(firstDefined(raw, OPTION_ALIASES.workspaceId));
  const siteInfo = SITES[site];

  let defaultStandard;
  try {
    defaultStandard = standardBaseURL(site, region, workspaceId);
  } catch (error) {
    // Keep option normalization usable for custom base_url overrides on regions
    // without a legacy host; endpointsOf will throw again if it is actually needed.
    const rawBase = firstDefined(raw, OPTION_ALIASES.baseURL);
    if (typeof rawBase === "string" && rawBase.trim()) defaultStandard = BASE;
    else throw error;
  }

  const rawBaseURL = firstDefined(raw, OPTION_ALIASES.baseURL);
  const explicitBaseURL = typeof rawBaseURL === "string" && rawBaseURL.trim() ? true : false;
  const baseURL = normalizeBaseURL(rawBaseURL, "百炼 API 地址", defaultStandard);

  const rawCodingBaseURL = firstDefined(raw, OPTION_ALIASES.codingBaseURL);
  const explicitCodingBaseURL =
    typeof rawCodingBaseURL === "string" && rawCodingBaseURL.trim() ? true : false;
  const codingBaseURL = normalizeBaseURL(
    rawCodingBaseURL,
    "百炼 Coding Plan API 地址",
    codingBaseURLFor(site),
  );

  const bssEndpoint = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.bssEndpoint),
    "阿里云 BSS API 地址",
    siteInfo.bssEndpoint,
  );

  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs));
  if (timeoutMs === undefined) timeoutMs = DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));

  const browserLoginUrl = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.browserLoginUrl),
    "百炼浏览器登录页",
    `${siteInfo.consoleBaseURL}/`,
  );
  const rawBrowserPath = firstDefined(raw, OPTION_ALIASES.browserPath);
  const browserPath = typeof rawBrowserPath === "string" ? rawBrowserPath.trim() : "";
  const browserPollNumber = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  const browserPollMs = Math.min(10_000, Math.max(50, Math.round(browserPollNumber ?? 1_000)));
  const browserLoginTimeoutNumber = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  const browserLoginTimeoutMs = Math.min(900_000, Math.max(100, Math.round(browserLoginTimeoutNumber ?? 300_000)));

  const bool = (key, fallback) => {
    const value = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof value === "boolean" ? value : fallback;
  };

  return {
    site,
    region,
    workspaceId,
    regions: REGIONS,
    baseURL,
    codingBaseURL,
    explicitBaseURL,
    explicitCodingBaseURL,
    bssEndpoint,
    browserLoginUrl,
    browserPath,
    browserPollMs,
    browserLoginTimeoutMs,
    timeoutMs,
    includeNonChat: bool("includeNonChat", DEFAULT_OPTIONS.includeNonChat),
    validateKeyOnLogin: bool("validateKeyOnLogin", DEFAULT_OPTIONS.validateKeyOnLogin),
    consoleBaseURL: siteInfo.consoleBaseURL,
    website: siteInfo.website,
    keysUrl: siteInfo.keysUrl,
  };
}

export function collectRawOptions(input, explicitOptions) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: OPTION_KEYS });
}

export function resolveOptions(input, explicitOptions) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

/**
 * Resolves effective endpoints for one account:
 *  - metadata.site / metadata.region / metadata.workspaceId (stored at login) override options;
 *  - metadata.baseURL / metadata.codingBaseURL override everything;
 *  - explicit base_url overrides both standard and plan endpoints; explicit
 *    coding_base_url only overrides sk-sp-... plan keys.
 */
export function endpointsOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  const workspaceId = workspaceOf(auth, options);
  const keyType = keyTypeOf(auth);

  const metaBase = typeof md.baseURL === "string" && md.baseURL.trim() ? normalizeBaseURL(md.baseURL, "百炼 API 地址") : "";
  const metaCoding =
    typeof md.codingBaseURL === "string" && md.codingBaseURL.trim()
      ? normalizeBaseURL(md.codingBaseURL, "百炼 Coding Plan API 地址")
      : "";
  const baseOverride = metaBase || (options.explicitBaseURL ? options.baseURL : "");
  const standard = baseOverride || standardBaseURL(site, region, workspaceId);

  let coding;
  if (metaCoding) coding = metaCoding;
  else if (options.explicitCodingBaseURL) coding = options.codingBaseURL;
  else if (baseOverride) coding = baseOverride;
  else coding = codingBaseURLFor(site);

  const baseURL = keyType === "coding_plan" ? coding : standard;
  return {
    site,
    region,
    workspaceId,
    keyType,
    baseURL,
    standardBaseURL: standard,
    codingBaseURL: coding,
    apiRoot: new URL(baseURL).origin,
  };
}

export function baseURLOf(auth, options) {
  return endpointsOf(auth, options).baseURL;
}

/** True when the account uses a Coding Plan key against a coding.* endpoint. */
export function isCodingPlanAuth(auth, options) {
  if (keyTypeOf(auth) !== "coding_plan") return false;
  try {
    const host = new URL(baseURLOf(auth, options)).hostname.toLowerCase();
    if (host.startsWith("coding.") || host.startsWith("coding-")) return true;
    // An explicit coding_base_url signals a Coding/Token Plan endpoint even on a proxy host.
    return Boolean(options.explicitCodingBaseURL);
  } catch {
    return false;
  }
}

/** Maps any host/SDK URL onto the configured Bailian endpoint. */
export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL, {
    extraPrefixes: ["/compatible-mode/v1", "/api/v2/apps/claude-code-proxy", "/apps/anthropic", "/v1"],
  });
}
