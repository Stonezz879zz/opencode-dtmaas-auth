// WorkBuddy credentials, headers, token refresh and account helpers.

import { createHash } from "node:crypto";

import {
  NODE_VERSION,
  OPENAI_SDK,
} from "./constants.mjs";

export function keyOf(auth) {
  if (!auth) return "";
  const raw = auth.key ?? auth.metadata?.apiKey ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

export function accessOf(auth) {
  if (!auth) return "";
  if (keyOf(auth)) return keyOf(auth);
  const raw = auth.access ?? auth.metadata?.accessToken ?? "";
  return String(raw ?? "").trim();
}

export function refreshOf(auth) {
  return String(auth?.refresh ?? auth?.metadata?.refreshToken ?? "").trim();
}

export function uidOf(auth) {
  const stored = String(auth?.uid ?? auth?.metadata?.uid ?? "").trim();
  if (stored) return stored;
  const key = keyOf(auth);
  if (key) return `anonymous_${key.slice(-8)}`;
  return "";
}

export function domainOf(site, auth) {
  const stored = auth?.metadata?.domain ?? auth?.domain;
  return typeof stored === "string" && stored.trim() ? stored.trim() : site.domain;
}

export function planOf(sum) {
  if (!sum || typeof sum !== "object") return "Free plan";
  return String(sum.SubscriptionPackageCode || (sum.IsPaidUser ? "Pro" : "Free plan"));
}

/** Common WorkBuddy business headers (sign()). */
export function signHeaders(site, auth) {
  const key = keyOf(auth);
  const headers = {
    Authorization: `Bearer ${accessOf(auth)}`,
    "X-User-Id": uidOf(auth),
    "X-Product": "SaaS",
    "X-IDE-Type": "WorkBuddy",
    "User-Agent": checkinAgent(site),
    "X-Requested-With": "XMLHttpRequest",
    "X-Agent-Intent": "craft",
    "X-Agent-Purpose": "conversation",
    "X-IDE-Name": "WorkBuddy",
    "X-IDE-Version": site.app,
  };
  if (key) headers["X-API-Key"] = key;
  else headers["X-Domain"] = domainOf(site, auth);
  return headers;
}

export function chatHeaders(site, auth, model) {
  const headers = { ...signHeaders(site, auth) };
  const custom = typeof model === "string" && /^custom(-local)?:/.test(model);
  if (custom) delete headers["X-Agent-Intent"];
  else headers["X-Private-Data"] = "true";
  headers["X-Agent-Type"] = "main";
  if (site.runtime) headers["X-Agent-Runtime"] = site.runtime;
  headers.Accept = "application/json";
  headers["Content-Type"] = "application/json";
  headers["X-Stainless-Retry-Count"] = "0";
  headers["X-Stainless-Timeout"] = "1200";
  headers["X-Stainless-Lang"] = "js";
  headers["X-Stainless-Package-Version"] = OPENAI_SDK;
  headers["X-Stainless-OS"] = process.platform === "darwin" ? "MacOS" : process.platform === "win32" ? "Windows" : "Linux";
  headers["X-Stainless-Arch"] = process.arch === "arm64" ? "arm64" : "x64";
  headers["X-Stainless-Runtime"] = "node";
  headers["X-Stainless-Runtime-Version"] = NODE_VERSION;
  return headers;
}

function checkinAgent(site) {
  return `WorkBuddy/${site.app} WorkBuddy/${site.app} CLI/${site.cli}`;
}

export function meterHeaders(site, auth) {
  const headers = signHeaders(site, auth);
  headers["User-Agent"] = checkinAgent(site);
  headers["Content-Type"] = "application/json";
  return headers;
}

export async function refreshTokens({ site, auth, fetchImpl, timeoutMs = 20_000 }) {
  const res = await fetchImpl(`${site.endpoint}/v2/plugin/auth/token/refresh`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Refresh-Token": refreshOf(auth),
      "X-Auth-Refresh-Source": "plugin",
      "X-Domain": domainOf(site, auth),
    },
    body: "{}",
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(payload?.msg || payload?.message || "WorkBuddy refresh token 被拒绝"), { signIn: "expired" });
  }
  if (res.ok && payload?.code && Number.parseInt(payload.code, 10) !== 0) {
    throw Object.assign(new Error(payload.msg || payload.message || `WorkBuddy refresh token 被拒绝（${payload.code}）`), { code: Number.parseInt(payload.code, 10), signIn: "expired" });
  }
  const data = payload?.data ?? payload ?? {};
  const access = String(data.accessToken ?? data.access_token ?? data.access ?? "").trim();
  const refresh = String(data.refreshToken ?? data.refresh_token ?? refreshOf(auth) ?? "").trim() || refreshOf(auth);
  if (!res.ok || !access) {
    throw Object.assign(new Error(payload?.msg || payload?.message || `WorkBuddy 刷新失败（HTTP ${res.status}）`), { signIn: "expired" });
  }
  const nowMs = Date.now();
  const toMs = (v) => {
    if (v === null || v === undefined || v === "") return 0;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n < 1e11) return n * 1000;
    return n < 1e14 ? n : 0;
  };
  const atMs = (v) => {
    const ms = toMs(v);
    if (!ms) return 0;
    return ms >= nowMs ? ms : ms + nowMs;
  };
  let expires = atMs(data.expiresAt ?? data.expireAt ?? 0);
  if (!expires) expires = atMs(data.expiresIn ?? data.expireIn ?? 0);
  if (!expires) {
    const exp = Number(jwtExp(access));
    expires = exp ? exp * 1000 : nowMs + 24 * 3600_000;
  }
  const refreshExpiresAt = atMs(data.refreshExpiresAt ?? data.refreshExpireAt ?? 0) || atMs(data.refreshExpiresIn ?? 0);
  return { access, refresh, expires, ...(refreshExpiresAt ? { refreshExpiresAt } : {}), ...(data.domain ? { domain: String(data.domain) } : {}) };
}

export function jwtExp(token) {
  try {
    const part = String(token).split(".")[1] ?? "";
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return Number(json?.exp) || 0;
  } catch {
    return 0;
  }
}

export function accountKey(auth) {
  return uidOf(auth) || createHash("sha256").update(String(accessOf(auth))).digest("hex").slice(0, 12);
}

export async function meterCall({ site, auth, path, fetchImpl, timeoutMs = 20_000, body = {} }) {
  const res = await fetchImpl(`${site.endpoint}${path}`, {
    method: "POST",
    headers: meterHeaders(site, auth),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const code = Number.parseInt(payload?.code, 10) || 0;
  const offline = /<html[\s>]/i.test(text) && !payload;
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(payload?.msg || payload?.message || "WorkBuddy 登录已失效"), { status: res.status, code, signIn: offline ? "" : "expired" });
  }
  if (code === 12153) {
    throw Object.assign(new Error(payload?.msg || payload?.message || "WorkBuddy 登录已失效"), { status: res.status, code, signIn: "expired" });
  }
  if (!res.ok || code) {
    throw Object.assign(new Error(payload?.msg || payload?.message || `WorkBuddy 接口错误${code ? `（${code}）` : ` HTTP ${res.status}`}`), { status: res.status, code });
  }
  return payload?.data ?? null;
}

/** Pasted-token login: default the domain from the token issuer when known. */
export function defaultDomainOf(access, site) {
  const fallback = site?.domain ?? "";
  try {
    const part = String(access).split(".")[1] ?? "";
    if (!part) return fallback;
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const issuer = String(json?.iss ?? "");
    let host = "";
    try {
      host = issuer ? new URL(issuer).hostname : "";
    } catch {
      host = "";
    }
    if (host && host === site?.domain) return host;
    if (/workbuddy\.ai$/.test(host)) return host;
    if (/workbuddy\.cn$|codebuddy\.cn$/.test(host)) return "www.workbuddy.cn";
  } catch {
    /* ignore */
  }
  return fallback;
}

export function readKeyAccount(key) {
  return {
    type: "success",
    key,
    access: key,
    refresh: "",
    expires: Date.now() + 3650 * 24 * 3600 * 1000,
    uid: `anonymous_${key.slice(-8)}`,
    accountId: `anonymous_${key.slice(-8)}`,
    metadata: { source: "key", apiKey: key },
  };
}
