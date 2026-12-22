// Tencent Cloud OAuth (authorization-code + loopback redirect) and the
// TokenHub OAuth backend's token/temp-credential endpoints.
//
// The loopback server binds 127.0.0.1 only. The callback is relayed through the
// OAuth backend's registered callback URL (portal.callbackPath), which then
// redirects the browser to http://localhost:<port> with tokens in the query.
// `state` is checked before any token is exchanged.

import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

import {
  OAUTH_ACCESS_REFRESH_SAFE_SECONDS,
  OAUTH_CALLBACK_PORT_COUNT,
  OAUTH_CALLBACK_PORT_START,
} from "../../vendors/tokenhub/constants.mjs";
import { requestSignal, sanitizeMessage } from "../util.mjs";

export class TencentOAuthError extends Error {
  constructor(message, { kind = "oauth", code = "", detail = "", cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "TencentOAuthError";
    this.kind = kind;
    this.code = code;
    this.detail = detail;
  }
}

export function tokenBaseOf(portal) {
  const prefix = typeof portal.tokenPathPrefix === "string" ? portal.tokenPathPrefix.replace(/\/+$/, "") : "";
  return `${String(portal.authBackend ?? "").replace(/\/+$/, "")}${prefix}`;
}

export function callbackUrlOf(portal) {
  return `${String(portal.authBackend ?? "").replace(/\/+$/, "")}${portal.callbackPath ?? "/cli/auth"}`;
}

/**
 * Builds the Tencent Cloud authorize URL. redirect_url is nested: the outer
 * value is the OAuth backend's registered callback, the inner redirect_url is
 * this process's loopback listener.
 */
export function buildOAuthAuthorizeUrl(portal, { state, port, site, callbackHost = "localhost" }) {
  const inner = new URLSearchParams({
    redirect_url: `http://${callbackHost}:${port}`,
    lang: portal.lang ?? "zh-CN",
    site,
  });
  const params = new URLSearchParams({
    scope: "login",
    app_id: String(portal.appId),
    redirect_url: `${callbackUrlOf(portal)}?${inner.toString()}`,
    state,
  });
  return `${portal.authUrl}?${params.toString()}`;
}

function oauthErrorKind(code, message) {
  const text = `${code ?? ""} ${message ?? ""}`;
  if (/RefreshTokenError|refresh user access token error|refresh token/i.test(text)) return "oauth_expired";
  if (/user access token error or expire|access token/i.test(text)) return "oauth_access";
  return "oauth";
}

async function postOAuthJson(base, path, body, { fetchImpl, timeoutMs, signal, secrets = [] } = {}) {
  if (typeof fetchImpl !== "function") throw new TencentOAuthError("缺少 fetch 实现", { kind: "config" });
  const combined = requestSignal(signal, timeoutMs);
  let response;
  try {
    response = await fetchImpl(`${base.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ TraceId: randomUUID(), ...body }),
      signal: combined,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new TencentOAuthError("登录已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    if (error?.name === "TimeoutError" || (combined?.aborted && !signal?.aborted)) {
      throw new TencentOAuthError(`请求腾讯云登录服务超时（${timeoutMs}ms）`, { kind: "timeout", cause: error });
    }
    throw new TencentOAuthError(`无法连接腾讯云登录服务：${sanitizeMessage(error?.message ?? error, secrets)}`, {
      kind: "network",
      cause: error,
    });
  }

  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new TencentOAuthError("登录已取消", { kind: "abort", cause: error });
      aborted.name = "AbortError";
      throw aborted;
    }
    throw new TencentOAuthError(`读取腾讯云登录服务响应失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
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
  const err = json?.Error;
  if (err) {
    const code = String(err.Code ?? "").trim();
    const detail = sanitizeMessage(err.Message ?? "", secrets);
    throw new TencentOAuthError(`腾讯云登录服务返回错误${code ? ` [${code}]` : ""}：${detail || "未知错误"}`, {
      kind: oauthErrorKind(code, detail),
      code,
      detail,
    });
  }
  if (!response.ok) {
    throw new TencentOAuthError(`腾讯云登录服务返回 HTTP ${response.status}`, {
      kind: response.status >= 500 ? "upstream" : "oauth",
    });
  }
  if (!json || typeof json !== "object") {
    throw new TencentOAuthError("腾讯云登录服务返回了无法解析的响应", { kind: "format" });
  }
  return json;
}

/** POST /get_temp_cred — exchanges an OAuth access token for temporary CAM credentials. */
export async function getTempCred(portal, accessToken, site, options = {}) {
  const json = await postOAuthJson(
    tokenBaseOf(portal),
    "/get_temp_cred",
    { AccessToken: accessToken, Site: site },
    options,
  );
  const secretId = String(json.SecretId ?? "").trim();
  const secretKey = String(json.SecretKey ?? "").trim();
  const token = String(json.Token ?? "").trim();
  const expiresAt = Number(json.ExpiresAt ?? 0) || 0;
  if (!secretId || !secretKey || !token || !expiresAt) {
    throw new TencentOAuthError("腾讯云登录服务没有返回完整的临时凭证", { kind: "format" });
  }
  return { secretId, secretKey, token, expiresAt };
}

/** POST /refresh_user_token — refreshes the OAuth access token. */
export async function refreshUserToken(portal, refreshToken, openId, site, options = {}) {
  const json = await postOAuthJson(
    tokenBaseOf(portal),
    "/refresh_user_token",
    { RefreshToken: refreshToken, OpenId: openId, Site: site },
    options,
  );
  const accessToken = String(json.AccessToken ?? "").trim();
  const expiresAt = Number(json.ExpiresAt ?? 0) || 0;
  if (!accessToken || !expiresAt) {
    throw new TencentOAuthError("腾讯云登录服务没有返回新的访问令牌", { kind: "format" });
  }
  return { accessToken, expiresAt };
}

/** Normalizes the token fields relayed to the loopback callback. */
export function tokenFromCallbackQuery(query) {
  const get = (name) => {
    if (query instanceof URLSearchParams) return query.get(name) ?? "";
    return query?.[name] ?? "";
  };
  return {
    openId: String(get("open_id")).trim(),
    accessToken: String(get("access_token")).trim(),
    refreshToken: String(get("refresh_token")).trim(),
    expiresAt: Number(get("expires_at") ?? 0) || 0,
    state: String(get("state")).trim(),
    site: String(get("site")).trim(),
    redirectUrl: String(get("redirect_url")).trim(),
  };
}

function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve(server.address().port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

async function listenLoopback(server, portStart, portCount) {
  if (portStart === 0) return listenOnce(server, 0);
  let lastError;
  for (let offset = 0; offset < portCount; offset++) {
    try {
      return await listenOnce(server, portStart + offset);
    } catch (error) {
      lastError = error;
      if (error?.code !== "EADDRINUSE") throw error;
    }
  }
  throw new TencentOAuthError(
    `无法在 ${portStart}-${portStart + portCount - 1} 范围内找到可用的本机回调端口`,
    { kind: "network", cause: lastError },
  );
}

function abortError(reason) {
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  const error = new TencentOAuthError("登录已取消", { kind: "abort" });
  error.name = "AbortError";
  return error;
}

/**
 * Starts the loopback OAuth listener and returns a handle:
 *   { state, port, url, promise, cancel(), close() }
 * `promise` resolves with { token, credential } once the browser returns from
 * Tencent Cloud and /get_temp_cred succeeds. Rejects on timeout/cancel/error.
 */
export async function beginOAuthLogin({
  portal,
  site = "cn",
  timeoutMs = 300_000,
  fetchImpl,
  signal,
  portStart = OAUTH_CALLBACK_PORT_START,
  portCount = OAUTH_CALLBACK_PORT_COUNT,
  landingUrl = portal.landingUrl,
  now,
  label = "腾讯云",
} = {}) {
  if (typeof fetchImpl !== "function") throw new TencentOAuthError("缺少 fetch 实现", { kind: "config" });
  if (signal?.aborted) throw abortError(signal.reason);
  const state = randomBytes(16).toString("hex");
  const sockets = new Set();
  let settled = false;
  let timer = null;
  let handle = null;

  let resolveResult;
  let rejectResult;
  const promise = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  promise.catch(() => {});

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const token = tokenFromCallbackQuery(url.searchParams);
        const isCallback = Boolean(token.state || token.accessToken || token.openId || token.refreshToken);
        if (!isCallback) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`${label} sign-in is waiting for the browser callback.`);
          return;
        }
        if (token.state !== state) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("login failed: state mismatch");
          return;
        }
        if (settled) {
          res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("login already completed");
          return;
        }
        if (!token.accessToken) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("login failed: missing access_token");
          const error = new TencentOAuthError("腾讯云登录回调缺少访问令牌", { kind: "oauth" });
          finishReject(error);
          return;
        }
        const credential = await getTempCred(portal, token.accessToken, site, {
          fetchImpl,
          timeoutMs: Math.max(1000, Math.min(Number(timeoutMs) || 20_000, 20_000)),
          signal,
        });
        const location = /^https?:\/\//i.test(String(landingUrl ?? "")) ? String(landingUrl) : "https://cloud.tencent.com";
        res.writeHead(302, { Location: location });
        res.end(() => finishResolve({ token, credential }));
      } catch (error) {
        try {
          if (!res.headersSent) res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("login failed");
        } catch {
          // ignore
        }
        finishReject(error);
      }
    })();
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  let port;
  try {
    port = await listenLoopback(server, portStart, portCount);
  } catch (error) {
    try {
      server.close();
    } catch {
      // ignore
    }
    throw error;
  }

  const closeServer = () => {
    try {
      server.close();
    } catch {
      // ignore
    }
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    sockets.clear();
  };

  function finishResolve(value) {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
    closeServer();
    resolveResult(value);
  }

  function finishReject(error) {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
    closeServer();
    rejectResult(error);
  }

  const onAbort = () => finishReject(abortError(signal?.reason));
  signal?.addEventListener?.("abort", onAbort, { once: true });

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      const seconds = Math.max(1, Math.round(timeoutMs / 1000));
      finishReject(
        new TencentOAuthError(`${label}浏览器登录超时：${seconds} 秒内未完成登录，请重新登录。`, { kind: "timeout" }),
      );
    }, timeoutMs);
    timer.unref?.();
  }

  const url = buildOAuthAuthorizeUrl(portal, { state, port, site });
  handle = {
    state,
    port,
    url,
    promise,
    cancel(reason) {
      finishReject(abortError(reason));
    },
    close() {
      finishReject(new TencentOAuthError("登录窗口已关闭", { kind: "canceled" }));
    },
    get settled() {
      return settled;
    },
  };
  return handle;
}

/**
 * Resolves a usable temporary CAM credential for an account, refreshing the
 * OAuth access token or the temp credential when needed. `cache` is a per-plugin
 * Map keyed by OAuth refresh token; `now` returns milliseconds.
 */
export async function ensureTencentCloudCredential(
  { oauth, cloud, site, portal, force = false },
  { fetchImpl, timeoutMs, signal, now = () => Date.now(), cache } = {},
) {
  const nowSec = Math.floor(now() / 1000);
  const refreshKey = oauth?.refreshToken || oauth?.accessToken || "";
  const cached = cache && refreshKey ? cache.get(refreshKey) : undefined;

  let currentOAuth = { ...(oauth ?? {}) };
  let currentCloud = { ...(cloud ?? {}) };
  if (cached?.cloud?.expiresAt > currentCloud.expiresAt) currentCloud = { ...cached.cloud };
  if (cached?.oauth?.expiresAt > currentOAuth.expiresAt) currentOAuth = { ...cached.oauth };

  const cloudFresh = Boolean(
    currentCloud.secretId &&
      currentCloud.secretKey &&
      currentCloud.token &&
      currentCloud.expiresAt - nowSec > 20 * 60,
  );
  if (!force && cloudFresh) {
    return { oauth: currentOAuth, cloud: currentCloud, changed: false };
  }

  if (!currentOAuth.refreshToken && !currentOAuth.accessToken) {
    throw new TencentOAuthError("缺少腾讯云 OAuth 登录态，请重新登录。", { kind: "oauth_missing" });
  }

  let accessToken = currentOAuth.accessToken || "";
  let accessExpiresAt = Number(currentOAuth.expiresAt) || 0;
  let accessRefreshed = false;

  const refreshAccess = async () => {
    if (!currentOAuth.refreshToken || !currentOAuth.openId) {
      throw new TencentOAuthError("腾讯云登录态已过期且缺少刷新令牌，请重新登录。", { kind: "oauth_expired" });
    }
    const fresh = await refreshUserToken(portal, currentOAuth.refreshToken, currentOAuth.openId, site, {
      fetchImpl,
      timeoutMs,
      signal,
    });
    accessToken = fresh.accessToken;
    accessExpiresAt = fresh.expiresAt;
    accessRefreshed = true;
  };

  if (!accessToken || !accessExpiresAt || accessExpiresAt - nowSec < OAUTH_ACCESS_REFRESH_SAFE_SECONDS) {
    await refreshAccess();
  }

  let credential;
  try {
    credential = await getTempCred(portal, accessToken, site, { fetchImpl, timeoutMs, signal });
  } catch (error) {
    if (error?.kind !== "oauth_access" || accessRefreshed) throw error;
    await refreshAccess();
    credential = await getTempCred(portal, accessToken, site, { fetchImpl, timeoutMs, signal });
  }

  const nextOAuth = {
    ...currentOAuth,
    accessToken,
    expiresAt: accessExpiresAt,
  };
  const nextCloud = { ...credential };
  if (cache && refreshKey) cache.set(refreshKey, { oauth: nextOAuth, cloud: nextCloud });
  return { oauth: nextOAuth, cloud: nextCloud, changed: true };
}
