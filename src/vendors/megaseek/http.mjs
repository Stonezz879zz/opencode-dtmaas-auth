// HTTP, error classification and secret-redaction helpers for MegaSeek.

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
  "authentication_error",
  "expired_api_key",
]);

const AUTH_MESSAGE_PATTERN =
  /incorrect api key|invalid[\s_-]?api[\s_-]?key|api key (?:is )?(?:invalid|expired|revoked)|invalid token|token expired|unauthorized/i;

export class MegaseekError extends Error {
  constructor(message, { kind = "upstream", status = 0, code = "", type = "", detail = "", cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "MegaseekError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.type = type;
    this.detail = detail;
  }
}

export function isAuthCode(code) {
  return AUTH_CODES.has(String(code ?? "").trim().toLowerCase());
}

export function looksLikeAuthFailure(status, code, message) {
  if (status === 401) return true;
  const normalizedCode = String(code ?? "").trim().toLowerCase();
  if (normalizedCode && AUTH_CODES.has(normalizedCode)) return true;
  if (status !== 403) return false;
  return AUTH_MESSAGE_PATTERN.test(`${normalizedCode} ${String(message ?? "")}`);
}

/**
 * Parses MegaSeek's error envelopes:
 *   OpenAI-compatible: { error: { message, type, code, param } }
 *   flat:              { message, code } / { error: "text" }
 */
export function parseErrorPayload(json, text = "") {
  const error = json?.error;
  const message =
    (isObject(error) ? error.message : typeof error === "string" ? error : "") ||
    json?.message ||
    json?.error_msg ||
    text ||
    "";
  const nestedCode = isObject(error) && error.code !== undefined && error.code !== null ? error.code : "";
  const nestedType = isObject(error) && error.type ? error.type : "";
  const code = String(
    nestedCode || json?.code || json?.errorCode || (isObject(error) && error.type ? error.type : "") || "",
  ).trim();
  const type = String(nestedType || json?.type || "").trim();
  return { message: String(message).trim(), code, type };
}

export function errorFromResponse(status, json, text, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, text);
  const authFailure = looksLikeAuthFailure(status, parsed.code, parsed.message);
  const codeLower = parsed.code.toLowerCase();
  let kind = "http";
  if (authFailure) kind = "auth";
  else if (status === 402 || status === 429) kind = "quota";
  else if (status === 403) kind = "forbidden";
  else if (status === 400 || status === 404 || status === 422) kind = "invalid_request";
  else if (status >= 500) kind = "upstream";

  const detail = sanitizeMessage(parsed.message, secrets);
  const suffix = detail ? `：${detail}` : "";
  const label = authFailure || status === 403 ? "MegaSeek 拒绝了请求" : "MegaSeek 上游返回错误";
  const codeText = parsed.code ? ` [${sanitizeMessage(parsed.code, secrets)}]` : "";
  return new MegaseekError(`${label}（HTTP ${status}${codeText}）${suffix}`, {
    kind,
    status,
    code: sanitizeMessage(parsed.code, secrets),
    type: sanitizeMessage(parsed.type, secrets),
    detail,
  });
}

function abortError(cause) {
  const error = new MegaseekError("请求已取消", { kind: "abort", cause });
  error.name = "AbortError";
  return error;
}

/**
 * Fetches JSON from MegaSeek with timeout, cancellation and uniform errors.
 * Caller cancellation surfaces as an AbortError; timeouts become MegaseekError(kind=timeout).
 */
export async function fetchJson(
  fetchImpl,
  url,
  { method = "GET", headers, body, signal, timeoutMs, secrets = [], redirect = "error" } = {},
) {
  if (typeof fetchImpl !== "function") throw new MegaseekError("缺少 fetch 实现", { kind: "config" });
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
      throw new MegaseekError(`请求 MegaSeek 超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new MegaseekError(`无法连接 MegaSeek：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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
      throw new MegaseekError(`读取 MegaSeek 响应超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new MegaseekError(`读取 MegaSeek 响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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
    throw new MegaseekError("MegaSeek 返回了无法解析的响应（不是 JSON）", {
      kind: "format",
      status: response.status,
    });
  }
  return { response, json, text };
}
