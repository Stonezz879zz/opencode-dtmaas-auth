// CodeArts (华为云) OAuth/PKCE/DPoP credentials and Huawei SDK-HMAC-SHA256
// request signing.

import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";

import {
  CLIENT_ID,
  PORTAL,
  REDIRECT_PATH,
  STS_TOKEN_ENDPOINT,
} from "./constants.mjs";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const sha256Hex = (text) => createHash("sha256").update(text).digest("hex");
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function randomHex(bytes = 16) {
  return randomBytes(bytes).toString("hex");
}

export function safeJson(text) {
  if (text && typeof text === "object") return text;
  try {
    const value = JSON.parse(String(text ?? ""));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// ---- DPoP (ES256) ----

export async function generateDpopKey() {
  const pair = await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await globalThis.crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  return { privateKey: pair.privateKey, publicJwk, privateJwk: { ...publicJwk, d: jwk.d } };
}

export async function keyPairFromJwk(privateJwk) {
  const privateKey = await globalThis.crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: privateJwk.x, y: privateJwk.y, d: privateJwk.d, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return { privateKey, privateJwk: { kty: "EC", crv: "P-256", x: privateJwk.x, y: privateJwk.y, d: privateJwk.d }, publicJwk: { kty: "EC", crv: "P-256", x: privateJwk.x, y: privateJwk.y } };
}

export async function signDpop(keyPair, method, url) {
  const header = { alg: "ES256", typ: "dpop+jwt", jwk: keyPair.publicJwk };
  const payload = { htm: method.toUpperCase(), htu: url, iat: Math.floor(Date.now() / 1000), jti: randomUUID() };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await globalThis.crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keyPair.privateKey, Buffer.from(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

// ---- OAuth PKCE ----

export function makePkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function buildLoginUrl(port, pkce) {
  return `${PORTAL}/authorize?theme=2&locale=zh-cn&uri_scheme=${CLIENT_ID}&client_id=${CLIENT_ID}&port=${port}`
    + `&code_challenge=${pkce.challenge}&code_challenge_method=SHA-256`
    + `&ticket_id=${randomUUID()}&plugin-name=snap_AIIDE&plugin-version=5.2.0`;
}

async function requestToken(body, keyPair, fetchImpl, timeoutMs = 60_000) {
  const dpop = await signDpop(keyPair, "POST", STS_TOKEN_ENDPOINT);
  const res = await fetchImpl(STS_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { DPoP: dpop, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok || !data?.credentials) {
    const message = `华为云 STS 换票失败：${res.status}${data ? ` ${JSON.stringify(data).slice(0, 200)}` : ""}`;
    if (data?.error === "invalid_grant" || /ExpiredRefreshToken|STS5\.1806|invalid refresh token/i.test(text)) {
      throw Object.assign(new Error(message), { signIn: "expired" });
    }
    throw new Error(message);
  }
  return data;
}

export function credentialFromToken(token, codeVerifier, keyPair) {
  const c = token?.credentials ?? {};
  return {
    access_key_id: c.access_key_id ?? "",
    secret_access_key: c.secret_access_key ?? "",
    security_token: c.security_token ?? "",
    expires_at: c.expiration ?? "",
    refresh_token: token?.refresh_token,
    code_verifier: codeVerifier,
    dpop_private_key_jwk: keyPair.privateJwk,
    session_id: randomHex(16),
  };
}

export async function exchangeCode({ code, verifier, port, keyPair, fetchImpl }) {
  const data = await requestToken(
    {
      client_id: CLIENT_ID,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: `http://127.0.0.1:${port}${REDIRECT_PATH}`,
    },
    keyPair,
    fetchImpl,
  );
  return credentialFromToken(data, verifier, keyPair);
}

export async function refreshCredential(cred, fetchImpl) {
  const refreshToken = cred?.refresh_token;
  if (!refreshToken || !cred.code_verifier || !cred.dpop_private_key_jwk) {
    throw Object.assign(new Error("CodeArts 凭据缺少 refresh_token / code_verifier / DPoP key，请重新登录"), { signIn: "expired" });
  }
  const keyPair = await keyPairFromJwk(cred.dpop_private_key_jwk);
  const data = await requestToken(
    { client_id: CLIENT_ID, code_verifier: cred.code_verifier, grant_type: "refresh_token", refresh_token: refreshToken },
    keyPair,
    fetchImpl,
  );
  const next = credentialFromToken(data, cred.code_verifier, keyPair);
  if (!next.refresh_token) next.refresh_token = refreshToken;
  for (const k of ["domain_id", "user_id", "user_name", "session_id", "station"]) if (cred[k]) next[k] = cred[k];
  return next;
}

export function credentialOf(auth) {
  if (!auth) return null;
  const raw = typeof auth.access === "string" ? auth.access : "";
  let cred = safeJson(raw);
  if (!cred || !cred.access_key_id) {
    cred = safeJson(auth.credential) ?? (auth.metadata?.credential ? safeJson(auth.metadata.credential) : null);
  }
  if (!cred || typeof cred.access_key_id !== "string" || !cred.access_key_id) return null;
  return cred;
}

export function expiresFromCredential(cred) {
  const parsed = Date.parse(cred?.expires_at ?? "");
  return Number.isNaN(parsed) ? Date.now() + 86_400_000 : parsed;
}

export function profileOf(cred) {
  const token = typeof cred?.refresh_token === "string" ? cred.refresh_token : "";
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const raw = payload?.user_profile;
    const info = typeof raw === "string" ? safeJson(raw) : raw && typeof raw === "object" ? raw : null;
    if (!info) return null;
    return { id: String(info.principal_urn ?? info.domain_id ?? info.account_name ?? ""), name: String(info.account_name ?? "") };
  } catch {
    return null;
  }
}

// ---- Huawei SDK-HMAC-SHA256 signing ----

function canonicalQuery(url) {
  return [...url.searchParams.entries()]
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
    .join("&");
}

export async function signRequestHuawei(cred, method, urlStr, body = "", extraHeaders = {}, dateStampOverride) {
  const url = new URL(urlStr);
  let uri = url.pathname;
  if (!uri.endsWith("/")) uri += "/";
  const dateStamp = dateStampOverride ?? new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const payloadHash = sha256Hex(body ?? "");
  const headers = new Map();
  headers.set("host", url.host);
  headers.set("x-sdk-date", dateStamp);
  headers.set("x-sdk-content-sha256", payloadHash);
  headers.set("x-security-token", cred.security_token ?? "");
  for (const [k, v] of Object.entries(extraHeaders ?? {})) headers.set(k.toLowerCase(), v);
  if (method.toUpperCase() !== "GET") headers.set("content-type", "application/json");
  const signedHeaders = [...headers.keys()].sort();
  const headerLines = signedHeaders.map((k) => `${k}:${String(headers.get(k) ?? "").trim()}`);
  const canonicalRequest = [method.toUpperCase(), uri, canonicalQuery(url), headerLines.join("\n"), "", signedHeaders.join(";"), payloadHash].join("\n");
  const stringToSign = `SDK-HMAC-SHA256\n${dateStamp}\n${sha256Hex(canonicalRequest)}`;
  const signature = createHmac("sha256", String(cred.secret_access_key ?? "")).update(stringToSign).digest("hex");
  headers.set("Authorization", `SDK-HMAC-SHA256 Access=${cred.access_key_id},SignedHeaders=${signedHeaders.join(";")},Signature=${signature}`);
  const out = {};
  for (const [k, v] of headers) out[k] = v;
  return out;
}

export async function signedFetch(cred, method, url, { body, headers = {}, unsignedHeaders = {}, fetchImpl, timeoutMs = 20_000 } = {}) {
  const signed = await signRequestHuawei(cred, method, url, body ?? "", headers);
  for (const [k, v] of Object.entries(unsignedHeaders ?? {})) {
    const lower = String(k).toLowerCase();
    if (!(lower in signed)) signed[k] = v;
  }
  return fetchImpl(url, {
    method,
    headers: signed,
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
}

export function signInFromCredential(cred, profile) {
  const accountId = String(cred.domain_id || profile?.id || cred.access_key_id || "codearts");
  return {
    type: "success",
    access: JSON.stringify(cred),
    refresh: String(cred.refresh_token ?? ""),
    expires: expiresFromCredential(cred),
    accountId,
    ...(profile?.name ? { name: profile.name } : {}),
    metadata: { station: cred.station || "mainland", ...(profile?.name ? { user: profile.name } : {}) },
  };
}
