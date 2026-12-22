// Tencent Cloud API v3 (TC3-HMAC-SHA256) signer and JSON caller.
// Shared by Tencent Cloud vendors (currently TokenHub; future vendors reuse it).

import { createHash, createHmac } from "node:crypto";

import { requestSignal, sanitizeMessage } from "../util.mjs";

export class TencentCloudApiError extends Error {
  constructor(message, { kind = "cloud_error", status = 0, code = "", detail = "", requestId = "", cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "TencentCloudApiError";
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.requestId = requestId;
  }
}

const CONTENT_TYPE = "application/json; charset=utf-8";

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key, value) {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

/**
 * Builds the Authorization header for a Tencent Cloud API 3.0 request.
 * Signed headers are content-type;host, matching the official SDK's sign3().
 */
export function tc3Authorization({
  secretId,
  secretKey,
  host,
  path = "/",
  payload = "{}",
  timestamp,
  service = "tokenhub",
}) {
  const ts = Math.floor(Number(timestamp));
  if (!Number.isFinite(ts)) throw new Error("TC3 timestamp 无效");
  const date = new Date(ts * 1000).toISOString().slice(0, 10);
  const canonicalRequest = [
    "POST",
    path || "/",
    "",
    `content-type:${CONTENT_TYPE}`,
    `host:${host}`,
    "",
    "content-type;host",
    sha256Hex(payload),
  ].join("\n");
  const scope = `${date}/${service}/tc3_request`;
  const stringToSign = ["TC3-HMAC-SHA256", String(ts), scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`TC3${secretKey}`, date);
  const kService = hmac(kDate, service);
  const kSigning = hmac(kService, "tc3_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  return {
    authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
    signature,
    date,
    timestamp: ts,
  };
}

export function cloudApiErrorKind(code) {
  const value = String(code ?? "");
  if (value === "AuthFailure.UnauthorizedOperation" || value === "UnauthorizedOperation") {
    return "cloud_permission";
  }
  if (value.startsWith("AuthFailure.")) return "cloud_auth";
  if (value.startsWith("ResourceNotFound")) return "not_found";
  if (value.startsWith("InvalidParameter")) return "invalid_request";
  if (value.startsWith("RequestLimitExceeded") || /LimitExceeded/.test(value)) return "rate_limit";
  if (value.startsWith("InternalError") || value.startsWith("FailedOperation")) return "upstream";
  return "cloud_error";
}

function cloudErrorFromResponse(response, json, text, { secrets = [] } = {}) {
  const error = json?.Response?.Error ?? json?.Error;
  const code = String(error?.Code ?? "").trim();
  const message = sanitizeMessage(error?.Message ?? text ?? "", secrets);
  const requestId = String(json?.Response?.RequestId ?? json?.RequestId ?? "").trim();
  const status = response?.status ?? 0;
  let kind = code ? cloudApiErrorKind(code) : "cloud_error";
  if (!code && status >= 500) kind = "upstream";
  const codeText = code ? ` [${code}]` : "";
  return new TencentCloudApiError(`腾讯云 API 返回错误（HTTP ${status}${codeText}）：${message || "未知错误"}`, {
    kind,
    status,
    code,
    detail: message,
    requestId,
  });
}

/**
 * Calls a Tencent Cloud API action with TC3 signing and temporary or permanent
 * credentials ({ secretId, secretKey, token? }).
 */
export async function cloudApiCall({
  fetchImpl,
  endpoint,
  action,
  params = {},
  credentials,
  version,
  region,
  service = "tokenhub",
  timeoutMs,
  signal,
  now = () => Date.now(),
  secrets = [],
  userAgent = "magpie-tokenhub/0.1.0",
}) {
  if (typeof fetchImpl !== "function") throw new TencentCloudApiError("缺少 fetch 实现", { kind: "config" });
  if (!credentials?.secretId || !credentials?.secretKey) {
    throw new TencentCloudApiError("缺少腾讯云临时凭证，请重新登录。", { kind: "cloud_auth" });
  }
  const url = new URL(endpoint);
  const payload = JSON.stringify(params ?? {});
  const timestamp = Math.floor(now() / 1000);
  const signed = tc3Authorization({
    secretId: credentials.secretId,
    secretKey: credentials.secretKey,
    host: url.hostname,
    path: url.pathname || "/",
    payload,
    timestamp,
    service,
  });
  const headers = {
    "Content-Type": CONTENT_TYPE,
    Authorization: signed.authorization,
    "X-TC-Action": action,
    "X-TC-Timestamp": String(timestamp),
    "X-TC-Version": version,
    "X-TC-Region": region,
    "User-Agent": userAgent,
  };
  if (credentials.token) headers["X-TC-Token"] = credentials.token;

  const combined = requestSignal(signal, timeoutMs);
  if (signal?.aborted) {
    const aborted = new TencentCloudApiError("请求已取消", { kind: "abort" });
    aborted.name = "AbortError";
    throw aborted;
  }
  let response;
  try {
    response = await fetchImpl(url.href, {
      method: "POST",
      headers,
      body: payload,
      signal: combined,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new TencentCloudApiError("请求已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    if (error?.name === "TimeoutError" || (combined?.aborted && !signal?.aborted)) {
      throw new TencentCloudApiError(`请求腾讯云 API 超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new TencentCloudApiError(`无法连接腾讯云 API：${sanitizeMessage(error?.message ?? error, secrets)}`, {
      kind: "network",
      cause: error,
    });
  }

  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new TencentCloudApiError("请求已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    throw new TencentCloudApiError(`读取腾讯云 API 响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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

  if (json?.Response?.Error || json?.Error) {
    throw cloudErrorFromResponse(response, json, text, { secrets });
  }
  if (!response.ok) throw cloudErrorFromResponse(response, json, text, { secrets });
  if (!json || !json.Response || typeof json.Response !== "object") {
    throw new TencentCloudApiError("腾讯云 API 返回了无法解析的响应（缺少 Response）", {
      kind: "format",
      status: response.status,
    });
  }
  return json.Response;
}

/** cam:GetUserAppId — best-effort account identity (Uin / OwnerUin / AppId). */
export async function fetchTencentAccountIdentity({
  fetchImpl,
  endpoint,
  credentials,
  timeoutMs,
  signal,
  now,
  secrets = [],
  userAgent,
}) {
  const response = await cloudApiCall({
    fetchImpl,
    endpoint,
    action: "GetUserAppId",
    params: {},
    credentials,
    version: "2019-01-16",
    region: "ap-guangzhou",
    service: "cam",
    timeoutMs,
    signal,
    now,
    secrets,
    userAgent,
  });
  const uin = String(response.Uin ?? "").trim();
  if (!uin) return null;
  return {
    uin,
    ownerUin: String(response.OwnerUin ?? uin).trim(),
    appId: response.AppId !== undefined && response.AppId !== null ? String(response.AppId) : "",
  };
}
