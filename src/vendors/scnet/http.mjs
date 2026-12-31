// Low-level HTTP helpers for SCNet: errors, session cookies, form login
// requests and /acx platform calls.

import { ACX, WWW } from "./constants.mjs";

export class ScnetError extends Error {
  constructor(message, { status = 0, code = "", signIn = "" } = {}) {
    super(message);
    this.name = "ScnetError";
    this.status = status;
    this.code = String(code ?? "");
    if (signIn) this.signIn = signIn;
  }
}

export function isSessionError(error) {
  if (!error) return false;
  if (error.signIn === "expired") return true;
  const code = String(error.code ?? "");
  return error.status === 401 || code === "401" || code === "1015";
}

function splitSetCookie(raw) {
  const first = String(raw).split(";")[0];
  const eq = first.indexOf("=");
  if (eq <= 0) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name || !value) return null;
  if (/max-age\s*=\s*0/i.test(String(raw))) return null;
  return { name, value };
}

export function pickSessionCookies(headers) {
  const out = {};
  const list = typeof headers?.getSetCookie === "function" ? headers.getSetCookie() : [];
  for (const raw of list) {
    const item = splitSetCookie(raw);
    if (!item) continue;
    const lower = item.name.toLowerCase();
    if (lower === "jsessionid") out.jsessionid = item.value;
    else if (lower === "token") out.Token = item.value;
  }
  return out;
}

export function cookieHeader(cookies) {
  if (typeof cookies === "string") return cookies.trim();
  if (!cookies || typeof cookies !== "object") return "";
  return ["jsessionid", "Token"]
    .map((name) => (typeof cookies[name] === "string" && cookies[name] ? `${name}=${cookies[name]}` : ""))
    .filter(Boolean)
    .join("; ");
}

export function normalizeCookies(input) {
  if (typeof input === "string") {
    const cleaned = input.trim().replace(/^cookie\s*:\s*/i, "").replace(/^['"]|['"]$/g, "").trim();
    if (!cleaned) return undefined;
    if (!cleaned.includes("=") && !cleaned.includes(";")) return { Token: cleaned };
    const parsed = {};
    for (const part of cleaned.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim().toLowerCase();
      const value = part.slice(eq + 1).trim();
      if (!value) continue;
      if (name === "jsessionid") parsed.jsessionid = value;
      else if (name === "token") parsed.Token = value;
    }
    return Object.keys(parsed).length ? parsed : undefined;
  }
  if (!input || typeof input !== "object") return undefined;
  const out = {};
  for (const key of Object.keys(input)) {
    const lower = key.toLowerCase();
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length >= 4096) continue;
    if (lower === "jsessionid") out.jsessionid = value.trim();
    else if (lower === "token") out.Token = value.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export function mergeCookies(...sources) {
  const out = {};
  for (const source of sources) {
    const normalized = normalizeCookies(source);
    if (normalized) Object.assign(out, normalized);
  }
  return Object.keys(out).length ? out : undefined;
}

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function timeoutSignal(signal, timeoutMs) {
  const timer = AbortSignal.timeout(timeoutMs || 20_000);
  if (!signal) return timer;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timer]) : timer;
}

export async function postForm(url, params, { cookie = "", signal, timeoutMs = 20_000, fetchImpl = globalThis.fetch } = {}) {
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    source: "Electron",
    version: "1.0.0",
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const res = await fetchImpl(url, {
    method: "POST",
    headers,
    body: new URLSearchParams(params).toString(),
    signal: timeoutSignal(signal, timeoutMs),
    redirect: "manual",
  });
  const text = await res.text();
  const allCookies = (typeof res.headers?.getSetCookie === "function" ? res.headers.getSetCookie() : [])
    .map((raw) => splitSetCookie(raw))
    .filter(Boolean)
    .map((item) => `${item.name}=${item.value}`)
    .join("; ");
  return {
    status: res.status,
    ok: res.ok,
    json: tryJson(text),
    text,
    cookie: allCookies,
    cookies: pickSessionCookies(res.headers),
  };
}

export async function acx(cookies, path, { method = "POST", body, signal, timeoutMs = 25_000, fetchImpl = globalThis.fetch, token } = {}) {
  const valid = normalizeCookies(cookies);
  const headerToken = String(token ?? valid?.Token ?? "").trim();
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    source: "Electron",
    version: "1.0.0",
    Origin: WWW,
    Referer: `${WWW}/`,
    ...(headerToken ? { Token: headerToken } : {}),
    ...(cookieHeader(valid) ? { Cookie: cookieHeader(valid) } : {}),
  };
  const res = await fetchImpl(`${ACX}${path}`, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    signal: timeoutSignal(signal, timeoutMs),
    redirect: "manual",
  });
  const text = await res.text();
  const json = tryJson(text);
  const code = json && json.code !== undefined && json.code !== null ? String(json.code) : "";
  if (res.status === 401 || code === "401" || code === "1015") {
    throw new ScnetError(json?.msg ?? json?.message ?? "超算互联网登录已失效", {
      status: 401,
      code: code || "401",
      signIn: "expired",
    });
  }
  const okCode = !code || code === "0" || code === "200";
  if (!res.ok || !okCode || !json) {
    throw new ScnetError(`${path}：${json?.msg ?? json?.message ?? text.slice(0, 120)}`, {
      status: res.ok ? 502 : res.status,
      code,
    });
  }
  return {
    data: json?.data ?? null,
    cookies: mergeCookies(valid, pickSessionCookies(res.headers)),
  };
}
