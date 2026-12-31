// Device-flow authorization and token refresh for QwenWork.
//
// Flow (verified against the live gateways by the upstream community plugin):
//   1. Generate PKCE verifier/challenge, nonce and a stable machine id.
//   2. Open `{gateway}/device/selectAccounts?challenge=...&client_id=...
//      &redirect_uri=...` and let the user pick account + team in the browser.
//   3. Poll `{gateway}/api/v1/deviceToken/poll?nonce=...&verifier=...`;
//      404 means "not confirmed yet", 200 returns the device token.
//   4. Refresh via POST `{gateway}/api/v1/deviceToken/refresh` with
//      `{"refresh_token": "..."}` (snake_case only; no Authorization header).
//      The response rotates the refresh token, so callers must persist it.
//
// Domestic and international sites require their own client_id + deeplink
// scheme pair; mixing them yields 400 INVALID_DEVICE_FLOW.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isObject } from "../../shared/util.mjs";

export const POLL_PATH = "/api/v1/deviceToken/poll";
export const REFRESH_PATH = "/api/v1/deviceToken/refresh";
export const SELECT_ACCOUNTS_PATH = "/device/selectAccounts";
export const EXPIRY_SKEW_MS = 60_000;

function sleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("登录已取消"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error("登录已取消"));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export function createPkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function newNonce() {
  return randomUUID();
}

export function buildAuthUrl({ gateway, clientId, redirectUri, challenge, nonce, machineId }) {
  const url = new URL(SELECT_ACCOUNTS_PATH, gateway);
  url.search = new URLSearchParams({
    challenge,
    challenge_method: "S256",
    nonce,
    machine_id: machineId,
    client_id: clientId,
    redirect_uri: redirectUri,
  }).toString();
  return url.href;
}

export function decodeJwt(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return {};
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function toIso(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

export async function pollDeviceToken({
  gateway,
  nonce,
  verifier,
  intervalMs = 2_000,
  timeoutMs = 300_000,
  fetchImpl = globalThis.fetch,
  signal,
  now = Date.now,
} = {}) {
  const url = new URL(POLL_PATH, gateway);
  url.search = new URLSearchParams({
    nonce,
    verifier,
    challenge_method: "S256",
  }).toString();
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (signal?.aborted) throw signal.reason ?? new Error("登录已取消");
    let response;
    try {
      response = await fetchImpl(url.href, { signal, redirect: "error" });
    } catch (error) {
      if (signal?.aborted) throw error;
      await sleep(intervalMs, signal);
      continue;
    }
    if (response.status === 200) {
      const body = await response.json().catch(() => ({}));
      if (typeof body?.token === "string" && body.token.length > 0) return body;
    } else if (response.status !== 404) {
      const text = await response.text().catch(() => "");
      throw new Error(`QwenWork 设备授权轮询失败（HTTP ${response.status}）：${text.slice(0, 200)}`);
    }
    await sleep(intervalMs, signal);
  }
  throw new Error("QwenWork 登录超时：请在浏览器中完成账号与团队选择后重试。");
}

/** Converts a device-token payload into the Magpie `key` + `metadata` pair. */
export function credentialFromPayload(payload, { machineId, siteId }) {
  const claims = decodeJwt(payload.token);
  const user = {
    id: payload.user_id ?? claims.user_id ?? claims.sub ?? null,
    name: payload.user_name ?? claims.username ?? claims.name ?? null,
    email: claims.email ?? null,
    organization_id: claims.biz_org_id ?? null,
    data_policy_agreed: true,
  };
  const expiresAt = toIso(payload.expires_at) ?? toIso(claims.exp);
  return {
    key: payload.token,
    accountId: String(user.id ?? ""),
    metadata: {
      siteId,
      loginMethod: "device-flow",
      machineId,
      refreshToken: payload.refresh_token ?? payload.refreshToken ?? "",
      expiresAt,
      user,
    },
  };
}

/** Extracts the full credential state from a Magpie auth record. */
export function credentialOf(auth, siteId) {
  if (!isObject(auth) || auth.type !== "api") return null;
  const md = isObject(auth.metadata) ? auth.metadata : {};
  const token = typeof auth.key === "string" ? auth.key.trim() : "";
  if (!token) return null;
  return {
    token,
    siteId: md.siteId ?? siteId,
    refreshToken: typeof md.refreshToken === "string" ? md.refreshToken : "",
    expiresAt: typeof md.expiresAt === "string" ? md.expiresAt : "",
    machineId: typeof md.machineId === "string" ? md.machineId : "",
    baseURL: typeof md.baseURL === "string" ? md.baseURL : "",
    user: isObject(md.user) ? md.user : {},
  };
}

export function isExpired(credential, nowMs = Date.now(), skewMs = EXPIRY_SKEW_MS) {
  const fromIso = credential.expiresAt ? Date.parse(credential.expiresAt) : NaN;
  const exp = decodeJwt(credential.token).exp;
  const fromJwt = typeof exp === "number" ? (exp > 1e12 ? exp : exp * 1000) : NaN;
  const at = [fromIso, fromJwt].filter((n) => Number.isFinite(n)).sort((a, b) => a - b)[0];
  return at === undefined ? false : nowMs + skewMs >= at;
}

export async function refreshDeviceToken(refreshToken, { gateway, fetchImpl = globalThis.fetch, timeoutMs = 15_000, signal } = {}) {
  if (typeof refreshToken !== "string" || !refreshToken.trim()) {
    throw new Error("QwenWork 登录已过期且没有 refresh token，请重新登录。");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener?.("abort", abort, { once: true });
  const combined = signal ? AbortSignal.any?.([signal, controller.signal]) ?? controller.signal : controller.signal;
  try {
    const response = await fetchImpl(new URL(REFRESH_PATH, gateway).href, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: combined,
      redirect: "error",
    });
    const text = await response.text().catch(() => "");
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON */
    }
    if (!response.ok) {
      const code = json?.errorCode ?? json?.error_code;
      throw new Error(
        `QwenWork 续期失败（HTTP ${response.status}${code ? `, ${code}` : ""}）：${(json?.errorMessage ?? text).slice(0, 200)}`,
      );
    }
    const token = json?.device_token ?? json?.deviceToken ?? json?.token;
    if (typeof token !== "string" || !token) {
      throw new Error("QwenWork 续期响应缺少 device_token。");
    }
    return {
      token,
      refreshToken: json?.refresh_token ?? json?.refreshToken ?? refreshToken,
      expiresAt: toIso(json?.expires_at ?? decodeJwt(token).exp),
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw signal?.aborted ? (signal.reason ?? new Error("登录已取消")) : new Error("QwenWork 续期请求超时。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", abort);
  }
}
