// Credential parsing and request headers for WPS 灵犀.

import { createHash } from "node:crypto";

export function parseCookieInput(raw) {
  let text = String(raw ?? "").trim();
  if (!text) return null;
  text = text.replace(/^cookie:\s*/i, "").replace(/^["']|["']$/g, "").trim();
  const pairs = new Map();
  for (const part of text.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) pairs.set(name, value);
  }
  let sid = pairs.get("wps_sid") || "";
  if (!sid && !text.includes("=")) sid = text;
  if (!sid) return null;
  const uid = pairs.get("uid") || "";
  const region = pairs.get("copilot_server_branch") || "";
  const cookie = `wps_sid=${sid}${uid ? `; uid=${uid}` : ""}${region ? `; copilot_server_branch=${region}` : ""}`;
  const accountId = uid ? `wps-${uid}` : `wps-${sid.slice(-8)}`;
  return { sid, uid, region, cookie, accountId };
}

export function extractSid(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (text.includes("=") || text.includes(";")) {
    for (const part of text.split(";")) {
      const item = part.trim();
      if (!item.toLowerCase().startsWith("wps_sid=")) continue;
      const sid = item.slice(8).trim().replace(/^"|"$/g, "");
      if (sid) return sid;
    }
    return "";
  }
  return text.length >= 16 ? text : "";
}

export function extractUid(value) {
  for (const part of String(value ?? "").split(";")) {
    const item = part.trim();
    if (item.startsWith("uid=")) return item.slice(4).trim().replace(/^"|"$/g, "");
  }
  return "";
}

export function identityOf(text) {
  return createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
}

export function resolveCookie(auth) {
  if (!auth) return "";
  const cred = parseCookieInput(
    auth.metadata?.cookie || auth.cookie || auth.key || auth.access || auth.metadata?.sid || "",
  );
  return cred ? cred.cookie : "";
}

export function normalizeCredential(raw) {
  const cred = parseCookieInput(raw);
  if (!cred) return { error: "没有在输入里找到 wps_sid（可粘贴整段 Cookie 或 wps_sid 的值）" };
  if (cred.sid.length < 16) return { error: "wps_sid 太短，像是不完整的粘贴" };
  return {
    sid: cred.sid,
    uid: cred.uid,
    region: cred.region || "",
    identity: identityOf(cred.sid),
    cookie: cred.cookie,
    accountId: cred.accountId,
    tail: cred.sid.slice(-4),
  };
}

export function cookieRegion(cookie) {
  for (const part of String(cookie ?? "").split(";")) {
    const item = part.trim();
    if (item.startsWith("copilot_server_branch=")) return item.slice("copilot_server_branch=".length);
  }
  return "";
}

export function basicHeaders(cookie, base = "https://lingxi.wps.cn") {
  return {
    Cookie: cookie,
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    Referer: `${base}/`,
    Accept: "application/json",
  };
}

export function requestId() {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }
}
