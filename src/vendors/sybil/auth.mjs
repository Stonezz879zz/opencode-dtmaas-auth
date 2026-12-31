// Auth shape helpers for the Sybil provider.

import { isObject } from "../../shared/util.mjs";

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
  if (!key) return "Sybil API Key 不能为空";
  if (/\s/.test(key)) return "Sybil API Key 必须是单行内容，不能包含空格或换行";
  if (key.length > 4096) return "Sybil API Key 过长，请检查是否粘贴了多余内容";
  return undefined;
}

export function metadataFor(key, extra = {}) {
  return {
    loginMethod: "api-key",
    ...(isObject(extra) ? extra : {}),
  };
}

/** Console session cookie captured by the browser login flow (used only for sybil.com account APIs). */
export function consoleCookieOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  return typeof md.consoleCookie === "string" ? md.consoleCookie.trim() : "";
}

export function accountIdOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  return typeof md.accountId === "string" ? md.accountId.trim() : "";
}

export function accountEmailOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  return typeof md.accountEmail === "string" ? md.accountEmail.trim() : "";
}
