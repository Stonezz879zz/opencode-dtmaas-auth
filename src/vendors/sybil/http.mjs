// HTTP, error classification and secret-redaction helpers for Sybil.
//
// Sybil errors follow OpenRouter's JSON shape:
//   { error: { code, message, type, param, metadata: { error_type, reason } } }
// The Hub account APIs (sybil.com/api/*) use a simpler envelope:
//   { error: { message, code? } }

import {
  isObject,
  jsonError,
  readJsonSafe,
  requestSignal,
  sanitizeMessage,
  toNumber,
} from "../../shared/util.mjs";

export { isObject, jsonError, readJsonSafe, requestSignal, sanitizeMessage, toNumber };

const AUTH_CODES = new Set([
  "invalid_api_key",
  "invalid api key",
  "incorrect api key",
  "invalidapikey",
  "invalid_key",
  "unauthorized",
  "authentication",
  "authentication_error",
  "expired_api_key",
  "401",
]);

const AUTH_MESSAGE_PATTERN =
  /provide a valid sybil api key|incorrect api key|invalid[\s_-]?api[\s_-]?key|api key (?:is )?(?:invalid|expired|revoked)|invalid token|token expired|unauthorized/i;

export class SybilError extends Error {
  constructor(
    message,
    { kind = "upstream", status = 0, code = "", type = "", reason = "", errorType = "", detail = "", cause } = {},
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SybilError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.type = type;
    this.reason = reason;
    this.errorType = errorType;
    this.detail = detail;
  }
}

export function isAuthCode(code) {
  return AUTH_CODES.has(String(code ?? "").trim().toLowerCase());
}

export function looksLikeAuthFailure(status, code, message, options = {}) {
  if (status === 401) return true;
  const normalizedCode = String(code ?? "").trim().toLowerCase();
  const normalizedReason = String(options?.reason ?? "").trim().toLowerCase();
  const normalizedType = String(options?.errorType ?? "").trim().toLowerCase();
  if (normalizedReason === "invalid_api_key" || normalizedType === "authentication") return true;
  if (normalizedCode && AUTH_CODES.has(normalizedCode)) return true;
  if (status === 403 && (normalizedReason === "billing_hold" || normalizedCode === "billing_hold")) return false;
  if (AUTH_MESSAGE_PATTERN.test(`${normalizedCode} ${normalizedReason} ${normalizedType} ${String(message ?? "")}`)) {
    return true;
  }
  return false;
}

/**
 * Parses both Sybil/OpenRouter errors and simple Hub errors:
 *   { error: { code, message, type, metadata: { error_type, reason } } }
 *   { error: { message } } / { message, code } / { error: "text" }
 */
export function parseErrorPayload(json, text = "") {
  const error = json?.error;
  const errorObj = isObject(error) ? error : null;
  const metadata = isObject(errorObj?.metadata)
    ? errorObj.metadata
    : isObject(json?.metadata)
      ? json.metadata
      : {};
  const message =
    (errorObj ? errorObj.message : typeof error === "string" ? error : "") ||
    json?.message ||
    json?.error_msg ||
    text ||
    "";
  const nestedCode = errorObj && errorObj.code !== undefined && errorObj.code !== null ? errorObj.code : "";
  const nestedType = errorObj && errorObj.type ? errorObj.type : "";
  const code = String(nestedCode || json?.code || json?.errorCode || "").trim();
  const type = String(nestedType || json?.type || "").trim();
  const reason = String(metadata.reason ?? json?.reason ?? "").trim();
  const errorType = String(metadata.error_type ?? metadata.errorType ?? json?.error_type ?? "").trim();
  return { message: String(message).trim(), code, type, reason, errorType };
}

export function errorFromResponse(status, json, text, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, text);
  const authFailure = looksLikeAuthFailure(status, parsed.code, parsed.message, parsed);
  let kind = "http";
  if (authFailure) kind = "auth";
  else if (status === 402 || status === 429) kind = "quota";
  else if (status === 403) kind = "forbidden";
  else if (status === 400 || status === 404 || status === 405 || status === 413 || status === 422) {
    kind = "invalid_request";
  } else if (status >= 500) kind = "upstream";

  const detail = sanitizeMessage(parsed.message, secrets);
  const suffix = detail ? `：${detail}` : "";
  const label = authFailure || status === 403 ? "Sybil 拒绝了请求" : "Sybil 上游返回错误";
  const parts = [];
  if (parsed.code) parts.push(parsed.code);
  if (parsed.reason && parsed.reason !== parsed.code) parts.push(parsed.reason);
  const codeText = parts.length ? ` [${sanitizeMessage(parts.join("/"), secrets)}]` : "";
  return new SybilError(`${label}（HTTP ${status}${codeText}）${suffix}`, {
    kind,
    status,
    code: sanitizeMessage(parsed.code, secrets),
    type: sanitizeMessage(parsed.type, secrets),
    reason: sanitizeMessage(parsed.reason, secrets),
    errorType: sanitizeMessage(parsed.errorType, secrets),
    detail,
  });
}

function abortError(cause) {
  const error = new SybilError("请求已取消", { kind: "abort", cause });
  error.name = "AbortError";
  return error;
}

/**
 * Fetches JSON from Sybil with timeout, cancellation and uniform errors.
 * Caller cancellation surfaces as an AbortError; timeouts become SybilError(kind=timeout).
 */
export async function fetchJson(
  fetchImpl,
  url,
  { method = "GET", headers, body, signal, timeoutMs, secrets = [], redirect = "error" } = {},
) {
  if (typeof fetchImpl !== "function") throw new SybilError("缺少 fetch 实现", { kind: "config" });
  const combined = requestSignal(signal, timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: combined,
      redirect,
    });
  } catch (error) {
    if (signal?.aborted) throw abortError(error);
    if (error?.name === "TimeoutError" || (combined?.aborted && !signal?.aborted)) {
      throw new SybilError(`请求 Sybil 超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new SybilError(`无法连接 Sybil：${sanitizeMessage(error?.message ?? error, secrets)}`, {
      kind: "network",
      cause: error,
    });
  }

  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw abortError(error);
    if (error?.name === "TimeoutError" || (combined?.aborted && !signal?.aborted)) {
      throw new SybilError(`读取 Sybil 响应超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new SybilError(`读取 Sybil 响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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

  if (!response.ok) throw errorFromResponse(response.status, json, text, { secrets });
  if (json === null) {
    throw new SybilError("Sybil 返回了无法解析的响应（不是 JSON）", {
      kind: "format",
      status: response.status,
    });
  }
  return { response, json, text };
}
