// HTTP, error classification and secret-redaction helpers.

const MAX_ERROR_LENGTH = 420;

const AUTH_ERROR_CODES = new Set([
  "invalid_api_key",
  "api_key_not_available",
  "api_key_disabled",
  "invalid_token",
  "authentication_error",
  "unauthorized",
  "account_disabled",
  "account_frozen",
  "invalid_credentials",
]);

export class DtmaasError extends Error {
  constructor(message, { kind = "upstream", status = 0, code = "", type = "", detail = "", cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "DtmaasError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.type = type;
    this.detail = detail;
  }
}

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function toNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed && Number.isFinite(Number(trimmed))) return Number(trimmed);
  }
  return undefined;
}

export function sanitizeMessage(value, secrets = []) {
  let text = value === null || value === undefined ? "" : String(value);
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    text = text.split(secret).join("[redacted]");
  }
  text = text.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_ERROR_LENGTH) text = `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`;
  return text;
}

export function looksLikeAuthFailure(status, code, message) {
  if (status === 401) return true;
  const normalizedCode = String(code ?? "").trim().toLowerCase();
  if (normalizedCode && AUTH_ERROR_CODES.has(normalizedCode)) return true;
  if (status !== 403) return false;
  const text = `${normalizedCode} ${String(message ?? "")}`.toLowerCase();
  return /api[\s_-]?key[^.]{0,40}(invalid|disabled|not available|revoked|expired)|invalid api key|authentication failed|invalid token|token[^.]{0,20}(expired|invalid)/.test(
    text,
  );
}

export function parseErrorPayload(json, text = "") {
  const error = json?.error;
  const message =
    (isObject(error) ? error.message : typeof error === "string" ? error : "") ||
    json?.message ||
    json?.errorMsg ||
    json?.errorDetail ||
    text ||
    "";
  const code = String(
    (isObject(error) ? error.code : "") ?? json?.code ?? json?.errorCode ?? (isObject(error) ? error.type : "") ?? "",
  ).trim();
  const type = String((isObject(error) ? error.type : "") ?? json?.type ?? "").trim();
  return { message: String(message).trim(), code, type };
}

export function errorFromResponse(status, json, text, { secrets = [] } = {}) {
  const parsed = parseErrorPayload(json, text);
  const authFailure = looksLikeAuthFailure(status, parsed.code, parsed.message);
  let kind = "http";
  if (authFailure) kind = "auth";
  else if (status === 402) kind = "quota";
  else if (status === 429) kind = "quota";
  else if (status === 403) kind = "forbidden";
  else if (status === 400 || status === 404 || status === 422) kind = "invalid_request";
  else if (status >= 500) kind = "upstream";

  const detail = sanitizeMessage(parsed.message, secrets);
  const suffix = detail ? `：${detail}` : "";
  const label = authFailure || status === 403 ? "DTMaaS 拒绝了请求" : "DTMaaS 上游返回错误";
  const codeText = parsed.code ? ` [${sanitizeMessage(parsed.code, secrets)}]` : "";
  return new DtmaasError(`${label}（HTTP ${status}${codeText}）${suffix}`, {
    kind,
    status,
    code: sanitizeMessage(parsed.code, secrets),
    type: sanitizeMessage(parsed.type, secrets),
    detail,
  });
}

export function requestSignal(signal, timeoutMs) {
  if (!timeoutMs || !(timeoutMs > 0)) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  return timeout;
}

function abortError(cause) {
  const error = new DtmaasError("请求已取消", { kind: "abort", cause });
  error.name = "AbortError";
  return error;
}

/**
 * Fetches JSON from DTMaaS with timeout, cancellation and uniform errors.
 * Caller cancellation is surfaced as an AbortError; timeouts become DtmaasError(kind=timeout).
 */
export async function fetchJson(
  fetchImpl,
  url,
  { method = "GET", headers, body, signal, timeoutMs, secrets = [], redirect = "error" } = {},
) {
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
      throw new DtmaasError(`请求 DTMaaS 超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new DtmaasError(`无法连接 DTMaaS：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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
      throw new DtmaasError(`读取 DTMaaS 响应超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new DtmaasError(`读取 DTMaaS 响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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
    throw new DtmaasError("DTMaaS 返回了无法解析的响应（不是 JSON）", {
      kind: "format",
      status: response.status,
    });
  }
  return { response, json, text };
}

export function jsonError(status, message, { type = "api_error", code = "", signIn = "" } = {}) {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  return new Response(
    JSON.stringify({
      error: {
        message,
        type,
        param: null,
        code: code || type,
      },
    }),
    { status, headers },
  );
}

export async function readJsonSafe(response) {
  let text = "";
  try {
    text = await response.text();
  } catch {
    return { text: "", json: null };
  }
  let json = null;
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { text, json };
}
