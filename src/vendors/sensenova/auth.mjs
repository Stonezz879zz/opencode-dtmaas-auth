// Credential helpers for the SenseNova provider. The API Key authenticates
// model calls; the console account (email + password, or a browser session
// cookie captured at login) is what can read the account-level credit quota.

import { isObject } from "../../shared/util.mjs";

export function keyOf(auth) {
  if (!auth) return "";
  const key = auth.key ?? auth.access ?? auth.metadata?.apiKey ?? "";
  return typeof key === "string" ? key.trim() : "";
}

export function metadataOf(auth) {
  return isObject(auth?.metadata) ? auth.metadata : {};
}

export function consoleAuthOf(auth) {
  const meta = metadataOf(auth);
  const email = typeof meta.email === "string" && meta.email.trim()
    ? meta.email.trim()
    : typeof meta.username === "string" && meta.username.trim()
      ? meta.username.trim()
      : "";
  const password = typeof meta.password === "string" ? meta.password : "";
  return {
    email,
    password,
    cookie: typeof meta.consoleCookie === "string" ? meta.consoleCookie : "",
    accessToken: typeof meta.consoleAccess === "string" ? meta.consoleAccess : "",
    refreshToken: typeof meta.consoleRefresh === "string" ? meta.consoleRefresh : "",
    expiresAt: Number(meta.consoleExpires) || 0,
    idToken: typeof meta.consoleIdToken === "string" ? meta.consoleIdToken : "",
    iamBase: typeof meta.iamBase === "string" ? meta.iamBase : "",
    hasConsole: Boolean(
      meta.consoleAccess || meta.consoleRefresh || meta.consoleCookie || (email && password),
    ),
  };
}

/** Merges newly obtained console tokens into the account metadata. */
export function metadataWithConsole(auth, tokens) {
  const meta = { ...metadataOf(auth) };
  if (tokens.consoleAccess) meta.consoleAccess = tokens.consoleAccess;
  if (tokens.consoleRefresh) meta.consoleRefresh = tokens.consoleRefresh;
  if (tokens.consoleIdToken) meta.consoleIdToken = tokens.consoleIdToken;
  if (tokens.consoleExpires) meta.consoleExpires = tokens.consoleExpires;
  if (tokens.consoleCookie) meta.consoleCookie = tokens.consoleCookie;
  return meta;
}

export function parseJwt(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return isObject(payload) ? payload : null;
  } catch {
    return null;
  }
}

export function accountNameOf(consoleAuth) {
  const pick = (value) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  return (
    pick(parseJwt(consoleAuth?.accessToken)?.ext?.username) ??
    pick(parseJwt(consoleAuth?.idToken)?.id_token?.username) ??
    pick(consoleAuth?.email)
  );
}
