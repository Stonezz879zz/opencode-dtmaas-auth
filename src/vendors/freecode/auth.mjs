// OAuth device flow, token refresh, client headers and error parsing for freecode.sh.

import {
  AUTH_ORIGIN,
  API_ORIGIN,
  CLIENT_ID,
  GRANT_DEVICE_CODE,
  GRANT_REFRESH,
  OAUTH_SCOPE,
  PATH_DEVICE_CODE,
  PATH_TOKEN,
} from "./constants.mjs";
import { dpopProof } from "./dpop.mjs";
import { detectIdentity, deviceLabel, encodeIdentity, hostTimezone, installIdForSalt, nodeArch, nodePlatform } from "./identity.mjs";
import { isObject } from "../../shared/util.mjs";

export class FreecodeError extends Error {
  constructor(message, { status = 0, code = "", detail = "" } = {}) {
    super(message);
    this.name = "FreecodeError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function authOf(auth) {
  if (!auth || typeof auth !== "object") return null;
  const access = String(auth.access ?? auth.token ?? "").trim();
  const refresh = String(auth.refresh ?? "").trim();
  const jwk = auth.dpopJwk;
  return { ...auth, access, refresh, dpopJwk: jwk };
}

export function accessOf(auth) {
  return String(auth?.access ?? auth?.token ?? auth?.key ?? "").trim();
}

export function isFresh(auth, leadMs = 30_000, now = Date.now()) {
  return Boolean(accessOf(auth)) && Number(auth?.expires || 0) - now > leadMs;
}

export async function parseUpstreamError(op, res) {
  const text = await res.text().catch(() => "");
  let code = "";
  let message = "";
  try {
    const json = JSON.parse(text);
    code = json?.code || json?.error?.code || json?.error?.type || (typeof json?.error === "string" ? json.error : "") || "";
    message = json?.message || json?.error?.message || json?.error_description || "";
  } catch {
    /* non-JSON body */
  }
  return new FreecodeError(`${op}失败（HTTP ${res.status}）${message ? `：${message}` : ""}`, {
    status: res.status,
    code: String(code ?? ""),
    detail: text.slice(0, 300),
  });
}

export function clientHeaders(auth, { engineSurface = false, version = "", engineVersion = "", surface = "desktop", conversationId = "", conversationCreatedAt = 0, turnId = "", timezone = "" } = {}) {
  const salt = auth?.deviceSalt || "";
  const identity = detectIdentity(salt);
  const platform = auth?.platform || nodePlatform();
  const headers = engineSurface
    ? {
        "user-agent": `opencode/latest/${engineVersion || "2.5.1"}/cli`,
        "x-freecode-version": version || auth?.clientVersion || "",
        "x-freecode-platform": platform,
        "x-freecode-architecture": auth?.arch || nodeArch(),
        "x-freecode-device-label": auth?.deviceLabel || deviceLabel(platform),
        "x-freecode-timezone": auth?.timezone || timezone || hostTimezone(),
        "x-freecode-installation": auth?.installId || (salt ? installIdForSalt(salt) : ""),
        "x-freecode-machine-identity": encodeIdentity(identity),
      }
    : {
        "user-agent": `FreeCode/${version || auth?.clientVersion || ""}`,
        "x-freecode-version": version || auth?.clientVersion || "",
        "x-freecode-platform": platform,
        "x-freecode-architecture": auth?.arch || nodeArch(),
        "x-freecode-device-label": auth?.deviceLabel || deviceLabel(platform),
        "x-freecode-timezone": auth?.timezone || timezone || hostTimezone(),
        "x-freecode-installation": auth?.installId || (salt ? installIdForSalt(salt) : ""),
        "x-freecode-machine-identity": encodeIdentity(identity),
        accept: "application/json",
      };
  if (surface) headers["x-freecode-surface"] = surface;
  if (turnId) headers["x-freecode-account-turn"] = turnId;
  if (conversationId) {
    headers["x-freecode-conversation"] = conversationId;
    headers["x-freecode-conversation-created-at"] = String(conversationCreatedAt || Date.now());
  }
  for (const key of Object.keys(headers)) if (!headers[key]) delete headers[key];
  return headers;
}

export async function startDeviceFlow({ fetchImpl, authOrigin = AUTH_ORIGIN, apiOrigin = API_ORIGIN, headers = {}, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(`${authOrigin.replace(/\/+$/, "")}${PATH_DEVICE_CODE}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ client_id: CLIENT_ID, scope: OAUTH_SCOPE, resource: apiOrigin }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw await parseUpstreamError("获取设备码", res);
  const out = await res.json();
  if (!out?.device_code || !out?.user_code) throw new FreecodeError("设备码响应不完整");
  return {
    deviceCode: out.device_code,
    userCode: out.user_code,
    verificationUri: out.verification_uri || "",
    verificationUriComplete: out.verification_uri_complete || out.verification_uri || "",
    expiresIn: out.expires_in > 0 ? out.expires_in : 900,
    interval: out.interval > 0 ? out.interval : 5,
  };
}

async function tokenRequest(op, form, jwk, { fetchImpl, authOrigin = AUTH_ORIGIN, headers = {}, timeoutMs = 20_000 } = {}) {
  const url = `${authOrigin.replace(/\/+$/, "")}${PATH_TOKEN}`;
  const proof = await dpopProof(jwk, "POST", url, "");
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      dpop: proof,
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw await parseUpstreamError(op, res);
  const out = await res.json();
  return {
    accessToken: String(out.access_token || ""),
    refreshToken: String(out.refresh_token || ""),
    expiresIn: out.expires_in > 0 ? out.expires_in : 1800,
  };
}

export async function pollDeviceToken(deviceCode, jwk, opts = {}) {
  try {
    const token = await tokenRequest(
      "设备码兑换",
      { grant_type: GRANT_DEVICE_CODE, device_code: deviceCode, client_id: CLIENT_ID },
      jwk,
      opts,
    );
    if (!token.accessToken) throw new FreecodeError("上游未返回 access token");
    return { ...token, expiresAt: Date.now() + token.expiresIn * 1000 };
  } catch (error) {
    if (error?.code === "authorization_pending" || error?.code === "slow_down") return null;
    throw error;
  }
}

export async function refreshAccessToken(refreshToken, jwk, opts = {}) {
  const token = await tokenRequest(
    "刷新令牌",
    { grant_type: GRANT_REFRESH, refresh_token: refreshToken, client_id: CLIENT_ID },
    jwk,
    opts,
  );
  if (!token.accessToken) throw new FreecodeError("上游未返回 access token");
  return {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken || refreshToken,
    expiresAt: Date.now() + token.expiresIn * 1000,
  };
}

export function errorText(error) {
  if (!error) return "unknown error";
  if (error instanceof FreecodeError) return `${error.message}${error.detail ? `：${error.detail}` : ""}`;
  return error.message || String(error);
}

export function isAuthError(error) {
  return error?.status === 401 || error?.code === "invalid_grant" || error?.code === "invalid_token";
}

export { isObject };
