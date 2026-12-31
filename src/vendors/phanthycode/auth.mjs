// PhanthyCode OAuth (PKCE), token refresh, profile and persona-B device header.

import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  AUTHORIZE_PATH,
  BASE,
  CALLBACK_PATH,
  CLIENT_ID,
  CODEO_VERSION,
  PROFILE_PATH,
  SCOPES,
  TOKEN_PATH,
} from "./constants.mjs";
import http from "node:http";

export const accessOf = (auth) => String(auth?.access ?? auth?.token ?? auth?.key ?? "").trim();
export const refreshOf = (auth) => String(auth?.refresh ?? "").trim();

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function makePkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function buildAuthorizeUrl({ base = BASE, redirectUri, state, codeChallenge }) {
  const url = new URL(AUTHORIZE_PATH, `${base.replace(/\/+$/, "")}/`);
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeCode({ base = BASE, code, verifier, redirectUri, fetchImpl, timeoutMs = 20_000 }) {
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}${TOKEN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.access_token) {
    throw new Error(`PhanthyCode OAuth 换票失败：${payload?.error_description || payload?.error || `HTTP ${res.status}`}`);
  }
  return {
    access: String(payload.access_token),
    refresh: String(payload.refresh_token ?? ""),
    expires: Date.now() + (Number(payload.expires_in) > 0 ? Number(payload.expires_in) : 1800) * 1000,
  };
}

export async function refreshAccessToken({ base = BASE, refreshToken, fetchImpl, timeoutMs = 8_000 }) {
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}${TOKEN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: refreshToken,
    }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.access_token) {
    const error = payload?.error_description || payload?.error || `HTTP ${res.status}`;
    const e = new Error(`PhanthyCode OAuth 刷新失败：${error}`);
    if (res.status === 400 || res.status === 401 || /invalid_grant|expired/i.test(String(error))) e.signIn = "expired";
    throw e;
  }
  return {
    access: String(payload.access_token),
    refresh: String(payload.refresh_token ?? refreshToken),
    expires: Date.now() + (Number(payload.expires_in) > 0 ? Number(payload.expires_in) : 3600) * 1000,
  };
}

export function profileOf(payload) {
  const account = payload?.account ?? payload?.data?.account ?? {};
  const user = payload?.user ?? payload?.data?.user ?? {};
  return {
    uuid: String(account.uuid ?? user.uuid ?? ""),
    name: String(account.name ?? user.name ?? user.username ?? user.email ?? account.email ?? ""),
    email: String(user.email ?? account.email ?? ""),
  };
}

/** Official phanthy-codeo 0.2.23 12-field device header (base64url JSON). */
export function codeoDeviceHeader({ version = CODEO_VERSION, platform = process.platform, arch = process.arch } = {}) {
  const payload = {
    version: 1,
    cliVersion: version,
    platform,
    arch,
    osVersion: process.getSystemVersion?.() ?? process.version,
    hostname: "",
    username: "",
    collectedAt: new Date().toISOString(),
    networkInterfaces: [],
    routes: [],
    defaultGateway: "",
    ipCandidates: [],
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

export function codeoInferenceHeaders({ access, sessionId, requestId, deviceVersion = CODEO_VERSION, project = "" }) {
  const headers = {
    "content-type": "application/json",
    accept: "text/event-stream",
    "user-agent": `phanthy-codeo/${deviceVersion}`,
    "anthropic-version": "2023-06-01",
    authorization: `Bearer ${access}`,
    "x-phanthy-product": "phanthy_code",
    "x-phanthy-client-source": "cli",
    "x-phanthy-client": "cli",
    "x-phanthy-session": String(sessionId ?? ""),
    "x-phanthy-request": String(requestId ?? randomUUID()),
    "x-phanthy-cli-device": codeoDeviceHeader({ version: deviceVersion }),
  };
  if (project) headers["x-phanthy-project"] = String(project);
  return headers;
}

/** Loopback OAuth server (127.0.0.1 random port, /oauth/callback). */
export function startLoopback({ fetchImpl, base = BASE, timeoutMs = 10 * 60 * 1000 } = {}) {
  const state = randomBytes(16).toString("hex");
  const pkce = makePkce();
  let settle;
  const done = new Promise((resolve) => {
    settle = resolve;
  });
  let over = false;
  const finish = (result) => {
    if (over) return;
    over = true;
    settle(result);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("PhanthyCode login finished. You can close this tab.");
    if (url.searchParams.get("state") !== state) return finish({ type: "failed", error: "OAuth state 不匹配" });
    if (url.searchParams.get("error")) return finish({ type: "failed", error: url.searchParams.get("error_description") || url.searchParams.get("error") });
    const code = url.searchParams.get("code");
    if (!code) return finish({ type: "failed", error: "回调缺少 code" });
    const redirectUri = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
    exchangeCode({ base, code, verifier: pkce.verifier, redirectUri, fetchImpl })
      .then((token) => finish({ type: "success", ...token }))
      .catch((error) => finish({ type: "failed", error: error?.message ?? String(error) }));
  });
  const timer = setTimeout(() => finish({ type: "failed", error: "登录超时，请重试" }), timeoutMs);
  timer.unref?.();
  const ready = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  }).then((port) => {
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    return buildAuthorizeUrl({ base, redirectUri, state, codeChallenge: pkce.challenge });
  });
  return {
    state,
    ready,
    promise: done.then((result) => {
      clearTimeout(timer);
      setTimeout(() => server.close(), 500).unref?.();
      return result;
    }),
    close() {
      clearTimeout(timer);
      try {
        server.close();
      } catch {
        /* ignore */
      }
    },
  };
}

export async function fetchProfile({ base = BASE, access, fetchImpl, timeoutMs = 8_000 }) {
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}${PROFILE_PATH}`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (res.status === 401) throw Object.assign(new Error("PhanthyCode 登录已失效"), { signIn: "expired" });
  if (!res.ok) throw new Error(`PhanthyCode profile HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  return profileOf(payload);
}
