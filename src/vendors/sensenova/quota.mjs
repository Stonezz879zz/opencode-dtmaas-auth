// Console credit quota for SenseNova.
//
// The credits shown in the SenseNova console live behind a console OAuth
// bearer token (GET {consoleOrigin}/lite/console/v1/tokenplan/pool-usage);
// no API-key endpoint exposes them. The console token is renewed through
// three paths in order: refresh_token, the captured console session cookie
// (replaying the authorize-code + PKCE flow), and finally a full automatic
// login with the account email + password.

import crypto from "node:crypto";

import { CONSOLE_CLIENT_ID, IAM_BY_HOST, ORIGIN } from "./constants.mjs";
import { accountNameOf, consoleAuthOf, parseJwt } from "./auth.mjs";

export const WINDOW_5H = 18_000;
export const WINDOW_7D = 604_800;
export const QUOTA_PATH = "/lite/console/v1/tokenplan/pool-usage";

export class QuotaError extends Error {
  constructor(message, kind = "auth") {
    super(message);
    this.name = "QuotaError";
    this.kind = kind;
  }
}

const b64url = (buf) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function makePkce() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) };
}

export function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? "—");
  return n.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

export function compact(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/** Maps the console pool payload into Magpie quota windows. */
export function toQuota(usage, { scopeModel = "flash-lite" } = {}) {
  const pools = Array.isArray(usage) ? usage : usage?.pools;
  const plan = Array.isArray(usage) ? null : usage?.plan;
  const windows = [];
  let balance;
  for (const pool of Array.isArray(pools) ? pools : []) {
    const dedicated = pool?.pool_type === "dedicated";
    const label = typeof pool?.name === "string" && pool.name.trim() ? pool.name.trim() : "积分池";
    const modelIds = Array.isArray(pool.model_ids)
      ? pool.model_ids.filter((item) => typeof item === "string")
      : [];
    const scope = modelIds.length ? { models: modelIds } : dedicated && scopeModel ? { model: scopeModel } : {};
    for (const [field, span, suffix] of [
      ["window_5h", WINDOW_5H, "5 小时窗口"],
      ["window_7d", WINDOW_7D, "本周"],
    ]) {
      const w = pool[field];
      if (!w) continue;
      const limit = Number(w.limit);
      const remaining = Number(w.remaining);
      if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(remaining)) continue;
      const amount = Math.max(0, limit - remaining);
      const resetsAt = Number(w.reset_at);
      windows.push({
        name: `${label} · ${suffix}`,
        used: Number(((amount / limit) * 100).toFixed(4)),
        amount,
        limit,
        unit: "credits",
        display: `${compact(amount)} / ${compact(limit)}`,
        ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
        span,
        ...scope,
      });
    }
    const grant = Number(pool.grant_balance);
    if (!dedicated && Number.isFinite(grant) && grant > 0) {
      balance = `${formatNumber(grant)} credits`;
    }
  }
  const planName = typeof plan?.name === "string" && plan.name.trim() ? plan.name.trim() : undefined;
  return { ...(planName ? { plan: planName } : {}), windows, ...(balance ? { balance } : {}) };
}

class CookieJar {
  constructor(cookieString) {
    this.map = new Map();
    if (cookieString) {
      for (const part of String(cookieString).split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        const name = part.slice(0, index).trim();
        if (name) this.map.set(`${name}|*|/`, { name, value: part.slice(index + 1).trim(), domain: null, path: "/" });
      }
    }
  }
  absorb(url, res) {
    let list = [];
    try {
      list =
        typeof res.headers?.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : res.headers?.get?.("set-cookie")
            ? [res.headers.get("set-cookie")]
            : [];
    } catch {
      list = [];
    }
    const host = new URL(url).hostname;
    for (const raw of list) {
      const segs = String(raw).split(";");
      const eq = segs[0].indexOf("=");
      if (eq < 0) continue;
      const name = segs[0].slice(0, eq).trim();
      const value = segs[0].slice(eq + 1);
      let domain = host;
      let cookiePath = "/";
      for (const attr of segs.slice(1)) {
        const [k, v] = attr.split("=");
        const key = (k || "").trim().toLowerCase();
        if (key === "domain" && v) domain = v.trim().replace(/^\./, "").toLowerCase();
        else if (key === "path" && v) cookiePath = v.trim();
      }
      this.map.set(`${name}|${domain}|${cookiePath}`, { name, value, domain, path: cookiePath });
    }
  }
  header(url) {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const out = [];
    for (const c of this.map.values()) {
      if (c.domain === null) out.push(`${c.name}=${c.value}`);
      else if ((host === c.domain || host.endsWith(`.${c.domain}`)) && u.pathname.startsWith(c.path)) {
        out.push(`${c.name}=${c.value}`);
      }
    }
    return out.join("; ");
  }
  toString() {
    return [...this.map.values()].map((c) => `${c.name}=${c.value}`).join("; ");
  }
}

function isExpired(tokens, now = Date.now()) {
  const exp = Number(tokens?.expiresAt) || Number(parseJwt(tokens?.accessToken)?.exp) * 1000;
  if (!Number.isFinite(exp) || exp <= 0) return false;
  return now > exp - 60_000;
}

async function postToken(origin, form, fetchImpl, timeoutMs) {
  const res = await fetchImpl(`${origin.replace(/\/+$/, "")}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(timeoutMs || 20_000),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { res, data, text };
}

function applyToken(tokens, data) {
  tokens.accessToken = data.access_token;
  if (data.refresh_token) tokens.refreshToken = data.refresh_token;
  if (data.id_token) tokens.idToken = data.id_token;
  const exp = Number(data.expires_in);
  tokens.expiresAt = Number.isFinite(exp) && exp > 0
    ? Date.now() + exp * 1000
    : Number(parseJwt(data.access_token)?.exp) * 1000 || Date.now() + 3600_000;
}

function buildAuthorize(origin, clientId, redirectUri) {
  const { verifier, challenge } = makePkce();
  const url = new URL(`${origin.replace(/\/+$/, "")}/oauth2/auth`);
  url.search = new URLSearchParams({
    client_id: clientId || CONSOLE_CLIENT_ID,
    response_type: "code",
    scope: "openid offline offline_access",
    redirect_uri: redirectUri,
    state: b64url(crypto.randomBytes(12)),
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href, verifier, redirectUri };
}

async function hop(url, jar, fetchImpl, opts = {}, timeoutMs) {
  const headers = { ...(opts.headers || {}) };
  const cookie = jar.header(url);
  if (cookie) headers.Cookie = cookie;
  const res = await fetchImpl(url, {
    ...opts,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs || 20_000),
  });
  jar.absorb(url, res);
  return res;
}

const codeOf = (location) => {
  try {
    return new URL(location, "https://placeholder.invalid").searchParams.get("code");
  } catch {
    return null;
  }
};

async function exchangeCode(origin, clientId, tokens, { code, verifier, redirectUri }, fetchImpl, timeoutMs) {
  const { res, data, text } = await postToken(
    origin,
    {
      grant_type: "authorization_code",
      client_id: clientId || CONSOLE_CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    },
    fetchImpl,
    timeoutMs,
  );
  if (!res.ok || !data?.access_token) {
    const detail = data?.error_description || data?.error || text.slice(0, 120);
    throw new QuotaError(`控制台换取令牌失败：${detail}`);
  }
  applyToken(tokens, data);
}

async function renewWithCookie(origin, clientId, tokens, fetchImpl, timeoutMs) {
  const { url, verifier, redirectUri } = buildAuthorize(origin, clientId, `${origin.replace(/\/+$/, "")}/`);
  const jar = new CookieJar(tokens.cookie);
  const res = await hop(url, jar, fetchImpl, { headers: { Accept: "text/html" } }, timeoutMs);
  tokens.cookie = jar.toString();
  const location = res.headers.get("location") || "";
  if (/login_challenge=/.test(location)) throw new QuotaError("控制台会话 Cookie 已过期");
  const code = codeOf(location);
  if (!code) throw new QuotaError(`控制台未返回授权码（HTTP ${res.status}）`);
  await exchangeCode(origin, clientId, tokens, { code, verifier, redirectUri }, fetchImpl, timeoutMs);
}

async function renewWithPassword(origin, clientId, tokens, fetchImpl, timeoutMs) {
  const { url, verifier, redirectUri } = buildAuthorize(origin, clientId, `${origin.replace(/\/+$/, "")}/`);
  const jar = new CookieJar(tokens.cookie);
  const iam = tokens.iamBase || IAM_BY_HOST[new URL(origin).hostname] || IAM_BY_HOST["platform.sensenova.cn"];
  const res = await hop(url, jar, fetchImpl, { headers: { Accept: "text/html" } }, timeoutMs);
  const location = res.headers.get("location") || "";
  const code = codeOf(location);
  if (code) {
    tokens.cookie = jar.toString();
    return exchangeCode(origin, clientId, tokens, { code, verifier, redirectUri }, fetchImpl, timeoutMs);
  }
  const challenge = /login_challenge=([^&\s]+)/.exec(location)?.[1];
  if (!challenge) throw new QuotaError(`SenseNova 登录页未返回 challenge（HTTP ${res.status}）`);
  const checkRes = await hop(
    `${iam}/v1/auth/checkChallenge?challenge=${encodeURIComponent(challenge)}`,
    jar,
    fetchImpl,
    { headers: { Accept: "application/json" } },
    timeoutMs,
  );
  const check = await checkRes.json().catch(() => null);
  if (!check?.is_valid) throw new QuotaError("SenseNova 登录 challenge 已失效");
  const loginRes = await hop(
    `${iam}/v1/auth/nova/login`,
    jar,
    fetchImpl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: origin.replace(/\/+$/, ""),
        Referer: `${origin.replace(/\/+$/, "")}/`,
      },
      body: JSON.stringify({
        username: tokens.email,
        password: tokens.password,
        challenge,
        is_encrypt: false,
      }),
    },
    timeoutMs,
  );
  const loginData = await loginRes.json().catch(() => null);
  if (!loginRes.ok) {
    const reason = loginData?.details?.find?.((d) => typeof d?.reason === "string")?.reason;
    const map = {
      invalidAccountOrPassword: "账号或密码错误",
      IncorrectPassword: "密码错误",
      NotFound: "账号不存在",
      LoginLocked: "账号已被锁定",
      PermissionDenied: "账号没有控制台权限",
      OperationTooFrequently: "登录过于频繁，请稍后再试",
    };
    throw new QuotaError(map[reason] || `SenseNova 控制台登录被拒（HTTP ${loginRes.status}）`);
  }
  const next = typeof loginData?.redirect === "string" ? loginData.redirect.trim() : "";
  if (!next) throw new QuotaError("SenseNova 控制台登录未返回跳转地址");
  let current = next;
  for (let i = 0; i < 10; i += 1) {
    const r = await hop(current, jar, fetchImpl, { headers: { Accept: "text/html,application/json" } }, timeoutMs);
    const loc = r.headers.get("location");
    if (!loc) throw new QuotaError("SenseNova 登录跳转链中断");
    const abs = new URL(loc, current).href;
    const found = codeOf(abs);
    if (found) {
      tokens.cookie = jar.toString();
      return exchangeCode(origin, clientId, tokens, { code: found, verifier, redirectUri }, fetchImpl, timeoutMs);
    }
    if (/login_challenge=/.test(abs)) throw new QuotaError("SenseNova 登录跳转回了登录页");
    current = abs;
  }
  throw new QuotaError("SenseNova 登录跳转链过长");
}

/**
 * Makes sure tokens.accessToken is usable, renewing through refresh token,
 * cookie, then password. Mutates tokens; returns true when it changed.
 */
export async function ensureConsoleToken(tokens, { fetchImpl, origin = ORIGIN, clientId = CONSOLE_CLIENT_ID, timeoutMs, now = Date.now() } = {}) {
  if (tokens.accessToken && !isExpired(tokens, now)) return false;
  if (tokens.refreshToken) {
    try {
      const { res, data, text } = await postToken(
        origin,
        { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refreshToken },
        fetchImpl,
        timeoutMs,
      );
      if (!res.ok || !data?.access_token) {
        throw new QuotaError(`刷新控制台令牌失败：${data?.error_description || data?.error || text.slice(0, 120)}`);
      }
      applyToken(tokens, data);
      return true;
    } catch (error) {
      if (!tokens.cookie && !(tokens.email && tokens.password)) throw error;
    }
  }
  if (tokens.cookie) {
    try {
      await renewWithCookie(origin, clientId, tokens, fetchImpl, timeoutMs);
      return true;
    } catch (error) {
      if (!(tokens.email && tokens.password)) throw error;
    }
  }
  if (tokens.email && tokens.password) {
    await renewWithPassword(origin, clientId, tokens, fetchImpl, timeoutMs);
    return true;
  }
  throw new QuotaError("控制台令牌已过期，且没有可用于续期的 Cookie 或账号密码");
}

export async function fetchPoolUsage({ fetchImpl, origin = ORIGIN, accessToken, timeoutMs }) {
  const url = `${origin.replace(/\/+$/, "")}${QUOTA_PATH}`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs || 20_000),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const reason = data?.details?.find?.((d) => typeof d?.message === "string")?.message;
    throw new QuotaError(`读取 SenseNova 积分额度失败（HTTP ${res.status}）${reason ? `：${reason}` : ""}`);
  }
  return {
    plan: data?.plan ?? null,
    pools: Array.isArray(data?.pools) ? data.pools : [],
  };
}

/** One complete usage read; returns the quota result and whether tokens changed. */
export async function readQuota({ auth, options, fetchImpl, now = Date.now() }) {
  const source = consoleAuthOf(auth);
  if (!source.hasConsole) {
    return {
      quota: {
        plan: "SenseNova",
        windows: [],
        error: "当前账号只有 API Key，没有控制台凭据；重新登录时填写账号密码或使用浏览器登录后可显示积分额度。",
        signIn: "kept",
      },
      changed: false,
      tokens: null,
    };
  }
  const tokens = {
    accessToken: source.accessToken,
    refreshToken: source.refreshToken,
    expiresAt: source.expiresAt,
    idToken: source.idToken,
    cookie: source.cookie,
    email: source.email,
    password: source.password,
    iamBase: source.iamBase,
  };
  const changed = await ensureConsoleToken(tokens, {
    fetchImpl,
    origin: options.consoleOrigin,
    timeoutMs: options.timeoutMs,
    now,
  });
  const payload = await fetchPoolUsage({
    fetchImpl,
    origin: options.consoleOrigin,
    accessToken: tokens.accessToken,
    timeoutMs: options.timeoutMs,
  });
  const quota = toQuota(payload, { scopeModel: "flash-lite" });
  const user = accountNameOf({
    accessToken: tokens.accessToken,
    idToken: tokens.idToken,
    email: source.email,
  });
  return {
    quota: { plan: quota.plan ?? "Free Plan", ...(user ? { user } : {}), ...quota, signIn: "kept" },
    changed,
    tokens,
  };
}
