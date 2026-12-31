// Credentials and phone/password sign-in for 商汤小浣熊.

import { createCipheriv, randomBytes } from "node:crypto";
import { PASSWORD_PUBLIC_KEY } from "./constants.mjs";

export function accessOf(auth) {
  if (!auth) return "";
  const raw = auth.access ?? auth.token ?? auth.key ?? auth.metadata?.accessToken ?? "";
  return String(raw).replace(/^bearer\s+/i, "").trim();
}

export function refreshOf(auth) {
  const raw = auth?.refresh ?? auth?.metadata?.refreshToken ?? "";
  return String(raw ?? "").trim();
}

/** Accepts a raw JWT, a JSON token pair, or a callback URL carrying code. */
export function parseTokenInput(raw) {
  const text = String(raw ?? "").trim().replace(/^bearer\s+/i, "");
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text);
      const access = String(json.access_token ?? json.accessToken ?? json.token ?? "").trim();
      const refresh = String(json.refresh_token ?? json.refreshToken ?? "").trim();
      if (access) return { access, refresh };
    } catch {
      return null;
    }
  }
  const jwtLike = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text);
  return { access: text, refresh: jwtLike ? text : "" };
}

export function encryptCredential(value, key = PASSWORD_PUBLIC_KEY) {
  const raw = Buffer.from(String(key), "utf8");
  if (![16, 24, 32].includes(raw.length)) throw new Error("INVALID_ENCRYPTION_CONFIG");
  const iv = randomBytes(16);
  const cipher = createCipheriv(`aes-${raw.length * 8}-cfb`, raw, iv);
  return Buffer.concat([iv, cipher.update(String(value), "utf8"), cipher.final()]).toString("base64");
}

const NATION_CODES = ["+852", "+853", "+86", "+81"];

export function splitPhone(raw) {
  const text = String(raw ?? "").trim().replace(/[\s-]/g, "");
  if (!text.startsWith("+")) {
    if (!/^\d{6,15}$/.test(text)) throw new Error("手机号格式不正确");
    return { nation: "+86", phone: text };
  }
  for (const code of NATION_CODES) {
    if (!text.startsWith(code)) continue;
    const phone = text.slice(code.length);
    if (!/^\d{6,15}$/.test(phone)) throw new Error("手机号格式不正确");
    return { nation: code, phone };
  }
  throw new Error(`商汤小浣熊密码登录只支持 ${NATION_CODES.join(" / ")}`);
}

export function jwtClaims(token) {
  try {
    const part = String(token).split(".")[1] ?? "";
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return json && typeof json === "object" ? json : {};
  } catch {
    return {};
  }
}

export function tokenExpiry(token) {
  const exp = Number(jwtClaims(token).exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
}
