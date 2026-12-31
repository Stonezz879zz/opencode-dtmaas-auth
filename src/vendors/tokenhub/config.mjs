// Plugin options, site/region endpoints, OAuth portal resolution and gateway URL mapping.

import {
  CAM_API_ENDPOINT,
  CLOUD_API_ENDPOINT,
  CLOUD_API_VERSION,
  DEFAULT_LOGIN_TIMEOUT_MS,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  KEYS_PATH,
  MAX_LOGIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MIN_LOGIN_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  OPTION_KEYS,
  SITES,
} from "./constants.mjs";
import { keyTypeOf, regionOf, siteOf } from "./auth.mjs";
import { isObject, toNumber } from "./http.mjs";
import { collectProviderOptions } from "../../shared/options.mjs";
import { firstDefined } from "../../shared/util.mjs";
import {
  endpointSuffix,
  normalizeBaseURL as normalizeSharedBaseURL,
  resolveTargetURL as resolveSharedTargetURL,
} from "../../shared/url.mjs";

const OPTION_ALIASES = Object.freeze({
  site: ["site"],
  region: ["region"],
  baseURL: ["baseURL", "baseUrl", "base_url"],
  planBaseURL: ["planBaseURL", "planBaseUrl", "plan_base_url"],
  consoleBaseURL: ["consoleBaseURL", "consoleBaseUrl", "console_base_url"],
  apiEndpoint: ["apiEndpoint", "api_endpoint"],
  apiVersion: ["apiVersion", "api_version"],
  apiRegion: ["apiRegion", "api_region"],
  camEndpoint: ["camEndpoint", "cam_endpoint"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  browserPath: ["browserPath", "browser_path"],
  loginTimeoutMs: ["loginTimeoutMs", "login_timeout_ms", "browserLoginTimeoutMs", "browser_login_timeout_ms"],
  useControlPlaneModels: ["useControlPlaneModels", "use_control_plane_models"],
  showUsageStats: ["showUsageStats", "show_usage_stats"],
  includePreOffline: ["includePreOffline", "include_pre_offline"],
  includeNonChat: ["includeNonChat", "include_non_chat"],
  preferPlanKey: ["preferPlanKey", "prefer_plan_key"],
  oauthAppId: ["oauthAppId", "oauth_app_id"],
  oauthAuthUrl: ["oauthAuthUrl", "oauth_auth_url"],
  oauthBackend: ["oauthBackend", "oauth_backend"],
  oauthCallbackPath: ["oauthCallbackPath", "oauth_callback_path"],
  oauthTokenPrefix: ["oauthTokenPrefix", "oauth_token_prefix"],
  oauthLang: ["oauthLang", "oauth_lang"],
  oauthLandingUrl: ["oauthLandingUrl", "oauth_landing_url"],
});

export function normalizeBaseURL(value, label = "TokenHub API 地址", fallback = DEFAULT_OPTIONS.baseURL) {
  const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : DEFAULT_OPTIONS.baseURL;
  return normalizeSharedBaseURL(value, label, fallbackURL);
}

function normalizeSite(value) {
  const site = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!site) return "cn";
  if (!SITES[site]) throw new Error(`TokenHub 站点无效：${value}（可选 cn / intl）`);
  return site;
}

function normalizeRegion(value, site) {
  const region = typeof value === "string" ? value.trim().toLowerCase() : "";
  const regions = SITES[site].regions;
  if (!region) return SITES[site].defaultRegion;
  if (!regions[region]) {
    throw new Error(`TokenHub 地域无效：${value}（${site} 站点可选 ${Object.keys(regions).join(" / ")}）`);
  }
  return region;
}

function normalizePath(value, label, fallback) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return fallback;
  if (!raw.startsWith("/")) throw new Error(`${label}必须以 / 开头`);
  return raw.replace(/\/+$/, "") || "/";
}

function normalizeTokenPrefix(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw === "/") return "";
  if (!raw.startsWith("/")) throw new Error("OAuth 换取接口前缀必须以 / 开头，或留空");
  return raw.replace(/\/+$/, "");
}

export function normalizeOptions(raw = {}) {
  const site = normalizeSite(firstDefined(raw, OPTION_ALIASES.site));
  const region = normalizeRegion(firstDefined(raw, OPTION_ALIASES.region), site);
  const siteInfo = SITES[site];
  const regionInfo = siteInfo.regions[region];

  const defaultBaseURL = `https://${regionInfo.chatHost}/v1`;
  const defaultPlanBaseURL = `https://${regionInfo.chatHost}/plan/v3`;
  const defaultConsoleBaseURL = siteInfo.consoleBaseURL;

  const rawBaseURL = firstDefined(raw, OPTION_ALIASES.baseURL);
  const explicitBaseURL = typeof rawBaseURL === "string" && rawBaseURL.trim() ? true : false;
  const baseURL = normalizeBaseURL(rawBaseURL, "TokenHub API 地址", defaultBaseURL);

  const rawPlanBaseURL = firstDefined(raw, OPTION_ALIASES.planBaseURL);
  const explicitPlanBaseURL = typeof rawPlanBaseURL === "string" && rawPlanBaseURL.trim() ? true : false;
  const planBaseURL = normalizeBaseURL(rawPlanBaseURL, "TokenHub Token Plan API 地址", defaultPlanBaseURL);

  const rawConsoleBaseURL = firstDefined(raw, OPTION_ALIASES.consoleBaseURL);
  const explicitConsoleBaseURL =
    typeof rawConsoleBaseURL === "string" && rawConsoleBaseURL.trim() ? true : false;
  const consoleBaseURL = normalizeBaseURL(rawConsoleBaseURL, "TokenHub 控制台地址", defaultConsoleBaseURL);
  const keysUrl = `${consoleBaseURL}${KEYS_PATH}`;
  const website = siteInfo.website;

  const apiEndpoint = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.apiEndpoint),
    "TokenHub 云 API 地址",
    CLOUD_API_ENDPOINT,
  );
  const camEndpoint = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.camEndpoint),
    "腾讯云 CAM API 地址",
    CAM_API_ENDPOINT,
  );
  const apiVersionValue = firstDefined(raw, OPTION_ALIASES.apiVersion);
  const apiVersion =
    typeof apiVersionValue === "string" && apiVersionValue.trim() ? apiVersionValue.trim() : CLOUD_API_VERSION;
  const rawApiRegion = firstDefined(raw, OPTION_ALIASES.apiRegion);
  const explicitApiRegion = typeof rawApiRegion === "string" && rawApiRegion.trim() ? true : false;
  const apiRegion = explicitApiRegion ? rawApiRegion.trim().toLowerCase() : regionInfo.cloudRegion;

  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs));
  if (timeoutMs === undefined) timeoutMs = DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));

  let loginTimeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.loginTimeoutMs));
  if (loginTimeoutMs === undefined) loginTimeoutMs = DEFAULT_LOGIN_TIMEOUT_MS;
  loginTimeoutMs = Math.min(
    MAX_LOGIN_TIMEOUT_MS,
    Math.max(MIN_LOGIN_TIMEOUT_MS, Math.round(loginTimeoutMs)),
  );

  const bool = (key, fallback) => {
    const value = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof value === "boolean" ? value : fallback;
  };

  const defaultPortal = siteInfo.portal;
  const oauthOverrides = {};
  const appIdRaw = firstDefined(raw, OPTION_ALIASES.oauthAppId);
  if (appIdRaw !== undefined && appIdRaw !== "") {
    const appId = Number(appIdRaw);
    if (!Number.isInteger(appId) || appId <= 0) throw new Error("oauth_app_id 必须是正整数");
    oauthOverrides.appId = appId;
  }
  const authUrlRaw = firstDefined(raw, OPTION_ALIASES.oauthAuthUrl);
  if (typeof authUrlRaw === "string" && authUrlRaw.trim()) {
    oauthOverrides.authUrl = normalizeBaseURL(authUrlRaw, "OAuth 授权地址", defaultPortal.authUrl);
  }
  const backendRaw = firstDefined(raw, OPTION_ALIASES.oauthBackend);
  if (typeof backendRaw === "string" && backendRaw.trim()) {
    oauthOverrides.backend = normalizeBaseURL(backendRaw, "OAuth 后端地址", defaultPortal.authBackend);
  }
  const callbackPathRaw = firstDefined(raw, OPTION_ALIASES.oauthCallbackPath);
  if (typeof callbackPathRaw === "string" && callbackPathRaw.trim()) {
    oauthOverrides.callbackPath = normalizePath(callbackPathRaw, "OAuth 回调路径", defaultPortal.callbackPath);
  }
  const tokenPrefixRaw = firstDefined(raw, OPTION_ALIASES.oauthTokenPrefix);
  if (tokenPrefixRaw !== undefined) {
    oauthOverrides.tokenPrefix = normalizeTokenPrefix(tokenPrefixRaw);
  }
  const langRaw = firstDefined(raw, OPTION_ALIASES.oauthLang);
  if (typeof langRaw === "string" && langRaw.trim()) oauthOverrides.lang = langRaw.trim();
  const landingRaw = firstDefined(raw, OPTION_ALIASES.oauthLandingUrl);
  if (typeof landingRaw === "string" && landingRaw.trim()) {
    oauthOverrides.landingUrl = normalizeBaseURL(landingRaw, "OAuth 落地页", defaultPortal.landingUrl);
  }
  const rawBrowserPath = firstDefined(raw, OPTION_ALIASES.browserPath);
  const browserPath = typeof rawBrowserPath === "string" ? rawBrowserPath.trim() : "";

  const options = {
    site,
    region,
    baseURL,
    planBaseURL,
    explicitBaseURL,
    explicitPlanBaseURL,
    consoleBaseURL,
    explicitConsoleBaseURL,
    keysUrl,
    website,
    apiEndpoint,
    apiVersion,
    apiRegion,
    explicitApiRegion,
    camEndpoint,
    timeoutMs,
    loginTimeoutMs,
    browserPath,
    useControlPlaneModels: bool("useControlPlaneModels", DEFAULT_OPTIONS.useControlPlaneModels),
    showUsageStats: bool("showUsageStats", DEFAULT_OPTIONS.showUsageStats),
    includePreOffline: bool("includePreOffline", DEFAULT_OPTIONS.includePreOffline),
    includeNonChat: bool("includeNonChat", DEFAULT_OPTIONS.includeNonChat),
    preferPlanKey: bool("preferPlanKey", DEFAULT_OPTIONS.preferPlanKey),
    oauthOverrides,
  };
  options.portal = portalForSite(options, site);
  return options;
}

/** Resolves the OAuth portal for a site, applying explicit oauth_* overrides. */
export function portalForSite(options, site = options.site) {
  const defaults = SITES[site]?.portal ?? SITES.cn.portal;
  const overrides = isObject(options?.oauthOverrides) ? options.oauthOverrides : {};
  return {
    appId: overrides.appId ?? defaults.appId,
    authUrl: overrides.authUrl ?? defaults.authUrl,
    authBackend: overrides.backend ?? defaults.authBackend,
    callbackPath: overrides.callbackPath ?? defaults.callbackPath,
    tokenPathPrefix: overrides.tokenPrefix ?? defaults.tokenPathPrefix,
    lang: overrides.lang ?? defaults.lang,
    landingUrl: overrides.landingUrl ?? defaults.landingUrl,
  };
}

/** Reads Magpie/OpenCode plugin options at call time so toggles apply on the next hook call. */
export function collectRawOptions(input, explicitOptions) {
  return collectProviderOptions(input, explicitOptions, { providerId: ID, optionKeys: OPTION_KEYS });
}

export function resolveOptions(input, explicitOptions) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

function hostBaseURL(site, region, suffix) {
  const regionInfo = SITES[site]?.regions?.[region] ?? SITES[site]?.regions?.[SITES[site].defaultRegion];
  return `https://${regionInfo.chatHost}${suffix}`;
}

/**
 * Effective inference/model-list base URL for one account.
 * Priority: metadata.baseURL override > explicit option > site+region stored on the account.
 */
export function baseURLOf(auth, options) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const override = metadata.baseURL ?? metadata.apiBaseURL;
  if (typeof override === "string" && override.trim()) return normalizeBaseURL(override, "TokenHub API 地址");
  const plan = keyTypeOf(auth) === "personal_plan";
  if (plan && options.explicitPlanBaseURL) return options.planBaseURL;
  if (!plan && options.explicitBaseURL) return options.baseURL;
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  return hostBaseURL(site, region, plan ? "/plan/v3" : "/v1");
}

export function planBaseURLOf(auth, options) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const override = metadata.planBaseURL;
  if (typeof override === "string" && override.trim()) {
    return normalizeBaseURL(override, "TokenHub Token Plan API 地址");
  }
  if (options.explicitPlanBaseURL) return options.planBaseURL;
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  return hostBaseURL(site, region, "/plan/v3");
}

export function consoleBaseURLOf(auth, options) {
  if (options.explicitConsoleBaseURL) return options.consoleBaseURL;
  const site = siteOf(auth, options);
  return SITES[site]?.consoleBaseURL ?? SITES.cn.consoleBaseURL;
}

export function keysUrlOf(auth, options) {
  return `${consoleBaseURLOf(auth, options)}${KEYS_PATH}`;
}

export function apiRegionOf(auth, options) {
  if (options.explicitApiRegion) return options.apiRegion;
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  return SITES[site]?.regions?.[region]?.cloudRegion ?? SITES[site]?.regions?.[SITES[site].defaultRegion]?.cloudRegion;
}

/** Everything the TokenHub Cloud API + OAuth refresh needs for one account. */
export function cloudContextOf(auth, options) {
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  return {
    site,
    region,
    apiEndpoint: options.apiEndpoint,
    apiVersion: options.apiVersion,
    apiRegion: apiRegionOf(auth, options),
    camEndpoint: options.camEndpoint,
    portal: portalForSite(options, site),
  };
}

export { endpointSuffix };

/**
 * Maps any URL a host/SDK hands the loader onto the configured TokenHub base
 * (/v1 for API keys, /plan/v3 for Token Plan keys). Scheme, host and base path
 * always come from `baseURL`, so a key is never forwarded to another origin.
 */
export function resolveTargetURL(input, baseURL) {
  return resolveSharedTargetURL(input, baseURL, {
    extraPrefixes: ["/plan/v3", "/plan/anthropic/v1", "/plan/anthropic", "/compatible-mode/v1", "/v1"],
  });
}
