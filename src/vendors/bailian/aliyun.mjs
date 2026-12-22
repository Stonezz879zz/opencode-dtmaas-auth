// Alibaba Cloud BSS OpenAPI (RPC style, HMAC-SHA1) account balance lookup.
// DasScope / Bailian sk- API keys cannot query balances; an optional Alibaba
// Cloud AccessKey (bss:DescribeAcccount, e.g. AliyunBSSReadOnlyAccess) is used
// only for QueryAccountBalance and never leaves this module except to BSS.

import { createHmac, randomUUID } from "node:crypto";

import { BSS_VERSION, USER_AGENT } from "./constants.mjs";
import { BailianError, isObject, sanitizeMessage, toNumber } from "./http.mjs";
import { requestSignal } from "../../shared/util.mjs";

const ALIYUN_AUTH_CODES = new Set([
  "InvalidAccessKeyId",
  "InvalidAccessKeyId.NotFound",
  "InvalidAccessKeyId.Inactive",
  "SignatureDoesNotMatch",
  "InvalidSecurityToken",
  "InvalidSecurityToken.Malformed",
  "InvalidSecurityToken.Expired",
  "InvalidAccessKeySecret",
]);
const ALIYUN_PERMISSION_CODES = new Set([
  "NoPermission",
  "Forbidden.RAM",
  "NotAuthorized",
  "NotApplicable",
  "InvalidOwner",
]);

/** RFC 3986 percent-encoding required by Alibaba Cloud RPC signatures. */
export function percentEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Builds the canonicalized query string (sorted by key) and HMAC-SHA1 signature. */
export function rpcSignature(params, accessKeySecret, method = "GET") {
  const canonicalizedQuery = Object.keys(params)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join("&");
  const stringToSign = `${method.toUpperCase()}&${percentEncode("/")}&${percentEncode(canonicalizedQuery)}`;
  const signature = createHmac("sha1", `${accessKeySecret}&`).update(stringToSign).digest("base64");
  return { canonicalizedQuery, stringToSign, signature };
}

function rpcErrorKind(code) {
  if (ALIYUN_AUTH_CODES.has(code)) return "aliyun_auth";
  if (ALIYUN_PERMISSION_CODES.has(code)) return "aliyun_permission";
  return "aliyun_error";
}

/**
 * GET {endpoint}/?Action=QueryAccountBalance&... (BssOpenApi 2017-12-14).
 * Returns { availableAmount, availableCashAmount, creditAmount, currency, raw }.
 */
export async function queryAccountBalance({
  fetchImpl,
  endpoint,
  accessKeyId,
  accessKeySecret,
  securityToken = "",
  timeoutMs,
  signal,
  now = () => Date.now(),
  nonce,
} = {}) {
  if (typeof fetchImpl !== "function") throw new BailianError("缺少 fetch 实现", { kind: "config" });
  if (!accessKeyId || !accessKeySecret) {
    throw new BailianError("缺少阿里云 AccessKey，无法读取账户余额。", { kind: "config" });
  }
  const secrets = [accessKeySecret, securityToken].filter(Boolean);
  const timestamp = new Date(typeof now === "function" ? now() : Number(now) || Date.now())
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const params = {
    Action: "QueryAccountBalance",
    Format: "JSON",
    Version: BSS_VERSION,
    AccessKeyId: accessKeyId,
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: nonce || randomUUID(),
    Timestamp: timestamp,
  };
  if (securityToken) params.SecurityToken = securityToken;
  const { canonicalizedQuery, signature } = rpcSignature(params, accessKeySecret, "GET");
  const url = `${String(endpoint).replace(/\/+$/, "")}/?${canonicalizedQuery}&Signature=${percentEncode(signature)}`;

  const combined = requestSignal(signal, timeoutMs);
  if (signal?.aborted) {
    const aborted = new BailianError("请求已取消", { kind: "abort" });
    aborted.name = "AbortError";
    throw aborted;
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: combined,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new BailianError("请求已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    if (error?.name === "TimeoutError" || (combined?.aborted && !signal?.aborted)) {
      throw new BailianError(`请求阿里云 BSS 超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new BailianError(`无法连接阿里云 BSS：${sanitizeMessage(error?.message ?? error, secrets)}`, {
      kind: "network",
      cause: error,
    });
  }

  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new BailianError("请求已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    throw new BailianError(`读取阿里云 BSS 响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
      kind: "network",
      cause: error,
    });
  }

  let json = null;
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  const failed =
    !response.ok ||
    !isObject(json) ||
    json.Success === false ||
    (json.Code !== undefined && String(json.Code) !== "200");
  if (failed) {
    const code = String(json?.Code ?? "").trim();
    const message = sanitizeMessage(json?.Message ?? text ?? "", secrets);
    const kind = code ? rpcErrorKind(code) : response.status >= 500 ? "upstream" : "aliyun_error";
    const codeText = code ? ` [${code}]` : "";
    throw new BailianError(`阿里云 BSS 返回错误（HTTP ${response.status}${codeText}）：${message || "未知错误"}`, {
      kind,
      status: response.status,
      code,
      detail: message,
    });
  }

  const data = isObject(json.Data) ? json.Data : {};
  return {
    availableAmount: toNumber(data.AvailableAmount),
    availableCashAmount: toNumber(data.AvailableCashAmount),
    creditAmount: toNumber(data.CreditAmount),
    currency: String(data.Currency ?? "").trim().toUpperCase(),
    raw: data,
  };
}
