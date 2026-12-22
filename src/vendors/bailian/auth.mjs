// Auth shape helpers for the Bailian provider.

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
  if (!key) return "百炼 API Key 不能为空";
  if (/\s/.test(key)) return "百炼 API Key 必须是单行内容，不能包含空格或换行";
  if (key.length > 4096) return "百炼 API Key 过长，请检查是否粘贴了多余内容";
  return undefined;
}

/**
 * sk-sp-... is used by Coding Plan / Token Plan; st-... is a temporary API Key;
 * everything else is treated as a pay-as-you-go Bailian API Key.
 */
export function keyTypeOf(keyOrAuth) {
  const key = typeof keyOrAuth === "string" ? keyOrAuth.trim() : keyOf(keyOrAuth);
  if (/^sk-sp-/i.test(key)) return "coding_plan";
  if (/^st-/i.test(key)) return "temporary";
  return "api_key";
}

export function apiKeyTypeLabel(keyType) {
  if (keyType === "coding_plan") return "Coding Plan / Token Plan 专用 Key";
  if (keyType === "temporary") return "临时 API Key";
  return "按量付费 API Key";
}

export function accessKeyProblem(value, label = "阿里云 AccessKey") {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return `${label} 不能为空`;
  if (/\s/.test(text)) return `${label} 必须是单行内容，不能包含空格或换行`;
  if (text.length > 512) return `${label} 过长，请检查是否粘贴了多余内容`;
  return undefined;
}

export function extractAccessKeyId(inputs) {
  if (!inputs || typeof inputs !== "object") return "";
  for (const value of [inputs.accessKeyId, inputs.accessKeyID, inputs.akId, inputs.accessKey]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function extractAccessKeySecret(inputs) {
  if (!inputs || typeof inputs !== "object") return "";
  for (const value of [inputs.accessKeySecret, inputs.accessKeySecretValue, inputs.akSecret, inputs.secret]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** Reads the optional Alibaba Cloud AccessKey stored for BSS balance queries. */
export function aliyunAccessKeyOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const nested = isObject(md.aliyunAccessKey) ? md.aliyunAccessKey : {};
  return {
    accessKeyId: String(nested.accessKeyId ?? md.accessKeyId ?? "").trim(),
    accessKeySecret: String(nested.accessKeySecret ?? md.accessKeySecret ?? "").trim(),
    securityToken: String(nested.securityToken ?? md.securityToken ?? "").trim(),
  };
}

export function siteOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof md.site === "string" ? md.site.trim().toLowerCase() : "";
  return stored === "cn" || stored === "intl" ? stored : options.site;
}

export function regionOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof md.region === "string" ? md.region.trim().toLowerCase() : "";
  if (stored && options.regions?.[stored]) return stored;
  return options.region;
}

export function workspaceOf(auth, options) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const stored = typeof md.workspaceId === "string" ? md.workspaceId.trim() : "";
  return stored || options.workspaceId || "";
}
