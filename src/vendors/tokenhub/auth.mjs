// Auth shape helpers shared by plugin, quota, models and gateway modules.

import { SITES } from "./constants.mjs";
import { isObject } from "./http.mjs";

export function keyOf(auth) {
  if (!auth || typeof auth !== "object") return "";
  if (typeof auth.key === "string" && auth.key.trim()) return auth.key.trim();
  if (Array.isArray(auth.methods)) {
    for (const method of auth.methods) {
      if (typeof method?.key === "string" && method.key.trim()) return method.key.trim();
    }
  }
  if (typeof auth.metadata?.apiKey === "string" && auth.metadata.apiKey.trim()) {
    return auth.metadata.apiKey.trim();
  }
  if (typeof auth.access === "string" && auth.access.trim()) return auth.access.trim();
  return "";
}

export function extractApiKey(inputs) {
  if (typeof inputs === "string") return inputs.trim();
  if (!inputs || typeof inputs !== "object") return "";
  for (const value of [inputs.apiKey, inputs.key, inputs.token]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function apiKeyProblem(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) return "TokenHub API Key 不能为空";
  if (/\s/.test(key)) return "TokenHub API Key 必须是单行内容，不能包含空格或换行";
  if (key.length > 4096) return "TokenHub API Key 过长，请检查是否粘贴了多余内容";
  return undefined;
}

export function isApiAuth(auth) {
  return Boolean(auth && auth.type === "api" && keyOf(auth));
}

/** Token Plan personal keys use the sk-tp- prefix and live under /plan/v3. */
export function keyTypeOf(keyOrAuth) {
  const key = typeof keyOrAuth === "string" ? keyOrAuth.trim() : keyOf(keyOrAuth);
  if (/^sk-tp-/i.test(key)) return "personal_plan";
  if (isObject(keyOrAuth) && keyOrAuth.metadata?.apiKeyType === "personal_plan") return "personal_plan";
  return "api_key";
}

export function isPersonalPlanKey(authOrKey) {
  return keyTypeOf(authOrKey) === "personal_plan";
}

/**
 * Reads the OAuth session stored inside auth.metadata. Supports the nested
 * `metadata.oauth` shape written by this plugin plus flat aliases so old or
 * hand-edited records still work.
 */
export function oauthOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const nested = isObject(md.oauth) ? md.oauth : {};
  const openId = String(nested.openId ?? md.oauthOpenId ?? md.openId ?? "").trim();
  const accessToken = String(nested.accessToken ?? md.oauthAccessToken ?? "").trim();
  const refreshToken = String(nested.refreshToken ?? md.oauthRefreshToken ?? "").trim();
  const expiresAt = Number(nested.expiresAt ?? md.oauthExpiresAt ?? 0) || 0;
  return { openId, accessToken, refreshToken, expiresAt };
}

/** Reads the short-lived CAM credential obtained through /get_temp_cred. */
export function cloudOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const nested = isObject(md.cloud) ? md.cloud : {};
  return {
    secretId: String(nested.secretId ?? md.tempSecretId ?? "").trim(),
    secretKey: String(nested.secretKey ?? md.tempSecretKey ?? "").trim(),
    token: String(nested.token ?? md.tempToken ?? "").trim(),
    expiresAt: Number(nested.expiresAt ?? md.tempExpiresAt ?? 0) || 0,
  };
}

export function hasOAuthSession(auth) {
  const oauth = oauthOf(auth);
  return Boolean(oauth.refreshToken || oauth.accessToken);
}

export function hasCloudCredential(auth) {
  const cloud = cloudOf(auth);
  return Boolean(cloud.secretId && cloud.secretKey);
}

export function siteOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof md.site === "string" ? md.site.trim().toLowerCase() : "";
  return stored === "cn" || stored === "intl" ? stored : options.site;
}

export function regionOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const storedSite = typeof md.site === "string" ? md.site.trim().toLowerCase() : "";
  const stored = typeof md.region === "string" ? md.region.trim().toLowerCase() : "";
  const site = siteOf(auth, options);
  const regions = SITES[site]?.regions ?? {};
  if (stored && regions[stored]) return stored;
  if ((!storedSite || storedSite === options.site) && regions[options.region]) return options.region;
  return SITES[site]?.defaultRegion ?? options.region;
}
