// Auth shape helpers for the MegaSeek provider.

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
  for (const value of [inputs.key, inputs.apiKey, inputs.token]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function apiKeyProblem(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) return "MegaSeek API Key 不能为空";
  if (/\s/.test(key)) return "MegaSeek API Key 必须是单行内容，不能包含空格或换行";
  if (key.length > 4096) return "MegaSeek API Key 过长，请检查是否粘贴了多余内容";
  return undefined;
}

export function metadataFor(key, extra = {}) {
  return {
    loginMethod: "api-key",
    ...(isObject(extra) ? extra : {}),
  };
}
