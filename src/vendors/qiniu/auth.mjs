// Credential helpers for the Qiniu provider.

import { isObject } from "../../shared/util.mjs";

export function keyOf(auth) {
  if (!auth) return "";
  const raw = auth.key ?? auth.access ?? auth.metadata?.apiKey ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

export function keyProblem(key) {
  if (!key) return "请填写七牛云 API Key（sk- 开头）";
  if (!/^sk-[!-~]+$/.test(key)) return "七牛云 API Key 格式不正确（应以 sk- 开头）";
  return undefined;
}

export function hasFinanceProfile() {
  return Boolean(process.env.MAGPIE_QINIU_AK && process.env.MAGPIE_QINIU_SK);
}

export { isObject };
