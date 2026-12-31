// DevEco Code sign-in, JWT check, client IDs and suspension parsing.

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { ACCESS_MS, APP_ID, AUTH_HEADERS, MESSAGES, STUDIO } from "./constants.mjs";

export function hex(bytes = 16) {
  return randomBytes(bytes).toString("hex");
}

export function jwtFromInput(raw) {
  const text = String(raw ?? "").trim().replace(/^bearer\s+/i, "");
  if (!text) return "";
  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text);
      for (const key of ["jwtToken", "jwt", "accessToken", "token"]) {
        if (typeof json?.[key] === "string" && json[key].split(".").length === 3) return json[key].trim();
      }
      return "";
    } catch {
      return "";
    }
  }
  return text;
}

export function decodeJwt(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return {};
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) ?? {};
  } catch {
    return {};
  }
}

export function jwtExpiry(token) {
  const exp = Number(decodeJwt(token).exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
}

const expiredError = (message) => Object.assign(new Error(message), { signIn: "expired" });

async function authGet(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, {
    headers: { ...AUTH_HEADERS, ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, text: await res.text() };
}

export async function jwtFor(fetchImpl, tempToken) {
  const q = new URLSearchParams({
    tempToken: String(tempToken).split("&")[0],
    site: "CN",
    version: "1.0.0",
    appid: APP_ID,
  });
  const { status, text } = await authGet(fetchImpl, `${STUDIO}/authrouter/auth/api/temptoken/check?${q}`);
  if (status !== 200) throw new Error(`华为账号登录：临时令牌换取失败（HTTP ${status}）`);
  const jwt = text.trim();
  if (jwt.split(".").length !== 3) throw new Error("华为账号登录：接口未返回 JWT");
  return jwt;
}

export async function checkJwt(fetchImpl, jwt, refresh) {
  const { status, text } = await authGet(fetchImpl, `${STUDIO}/authrouter/auth/api/jwToken/check`, {
    refresh: refresh ? "true" : "false",
    jwtToken: jwt,
  });
  if (status === 401 || status === 403) throw expiredError(`华为账号拒绝了这个登录（HTTP ${status}），请重新登录`);
  if (status !== 200) throw new Error(`华为账号令牌校验失败（HTTP ${status}）`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error("华为账号令牌校验未返回 JSON");
  }
  const info = body?.userInfo;
  if (!body?.status || !info?.accessToken) throw expiredError("华为账号已不再接受这个登录，请重新登录");
  if (String(info.nationalCode ?? "").trim().toUpperCase() !== "CN") throw expiredError(MESSAGES.CHINA_ACCOUNT_ONLY);
  return { access: info.accessToken, realName: String(info.realName) === "true" };
}

export async function signedIn(fetchImpl, jwt, now = Date.now()) {
  let { access, realName } = await checkJwt(fetchImpl, jwt, false);
  if (!realName) ({ access, realName } = await checkJwt(fetchImpl, jwt, true));
  if (!realName) throw new Error(MESSAGES.REAL_NAME);
  const claims = decodeJwt(jwt);
  const userId = typeof claims.userId === "string" || typeof claims.userId === "number" ? String(claims.userId) : "";
  const username = typeof claims.userName === "string" ? claims.userName.trim() : "";
  return {
    type: "success",
    access,
    refresh: jwt,
    expires: now + ACCESS_MS,
    ...(userId || username ? { accountId: userId || username } : {}),
    ...(username ? { username } : {}),
  };
}

// ---- Official DevEco Code ID shapes (30 characters, <= 32 limit) ----

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const ID_SHAPE = { ses: /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/, msg: /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/ };
const base62 = (bytes) => Array.from(bytes, (b) => B62[b % 62]).join("");

export function idFrom(prefix, seed) {
  const d = createHash("sha256").update(String(seed)).digest();
  return `${prefix}_${d.subarray(0, 6).toString("hex")}${base62(d.subarray(6, 20))}`;
}

let lastMs = 0;
let counter = 0;
export function freshId(prefix, ms = Date.now()) {
  if (ms !== lastMs) {
    lastMs = ms;
    counter = 0;
  }
  counter += 1;
  const n = (BigInt(ms) * 0x1000n + BigInt(counter)) & 0xffffffffffffn;
  return `${prefix}_${n.toString(16).padStart(12, "0")}${base62(randomBytes(14))}`;
}

export function openingOf(messages, account) {
  if (!Array.isArray(messages)) return "";
  const first = messages.findIndex((m) => m?.role === "user");
  if (first < 0) return "";
  return `opening\n${account ?? ""}\n${JSON.stringify(messages.slice(0, first + 1).map((m) => [m?.role, m?.content ?? ""]))}`;
}

export function sessionOf(caller) {
  const id = String(caller ?? "").trim();
  if (!id) return freshId("ses");
  return ID_SHAPE.ses.test(id) ? id : idFrom("ses", id);
}

export function taskOf(session, messages) {
  if (!Array.isArray(messages)) return freshId("msg");
  const users = messages.filter((m) => m?.role === "user");
  if (!users.length) return freshId("msg");
  return idFrom("msg", `${session}\n${users.length}\n${JSON.stringify(users.at(-1)?.content ?? "")}`);
}

// ---- Region / suspension ----

const EUROPEAN_TIMEZONES = new Set([
  "CET", "EET", "WET", "MET", "GB", "GB-Eire", "Eire", "Iceland", "Poland", "Portugal", "Turkey", "Asia/Istanbul", "W-SU",
]);

export function europeanTimezone(tz) {
  if (typeof tz !== "string") return false;
  return tz.startsWith("Europe/") || EUROPEAN_TIMEZONES.has(tz);
}

export function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

const SUSPENDED = /account has been (?:temporarily )?suspended|(?:账号|账户|帐号|帐户)[^。\n]{0,20}(?:封禁|封停|冻结|暂停使用)/i;
const RESTORED_AT = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const SUSPEND_HOLD_MS = 24 * 60 * 60 * 1000;
const SUSPEND_MAX_MS = 60 * 24 * 60 * 60 * 1000;

function saidIn(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return String(text ?? "").trim();
  }
  for (const v of [body?.error?.message, body?.error, body?.message, body?.msg, body?.errorMsg]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export function suspensionOf(text, now = Date.now()) {
  const said = saidIn(String(text ?? "")).slice(0, 500);
  if (!SUSPENDED.test(said)) return null;
  const m = RESTORED_AT.exec(said);
  const at = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +(m[6] ?? 0)) : NaN;
  const until = at > now ? Math.min(at, now + SUSPEND_MAX_MS) : now + (Number.isFinite(at) ? 10 * 60 * 1000 : SUSPEND_HOLD_MS);
  return { said, until };
}

export function beijing(t) {
  return new Date(t + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ");
}

export function suspendedWords({ said, until }) {
  return `${said} — ${MESSAGES.SUSPEND_NOTE} 恢复时间（北京时间）：${beijing(until)}。`;
}

export function suspendedReply(hold) {
  return new Response(
    JSON.stringify({ error: { type: "permission_error", code: "account_suspended", message: suspendedWords(hold) } }),
    { status: 403, headers: { "content-type": "application/json; charset=utf-8", "x-magpie-sign-in": "kept" } },
  );
}

export { randomUUID, hex as randomHexSeed };
