// MiniMax Code OAuth device flow, request signing and account calls.

import { createHash, randomBytes } from "node:crypto";

import { AUDIENCE, CHECKIN_QUERY, CLIENT_ID, DEVICE_GRANT, SCOPE, SIGN_SECRET } from "./constants.mjs";

const md5 = (text) => createHash("md5").update(String(text)).digest("hex");

export function accessOf(auth) {
  if (!auth) return "";
  const raw = auth.access ?? auth.key ?? auth.metadata?.apiKey ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

export function refreshOf(auth) {
  const raw = auth?.refresh ?? auth?.metadata?.refresh ?? "";
  return typeof raw === "string" ? raw.trim() : "";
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

export function signedRequest(site, path, { access, userID, body, origin = site.agent, query, now = Date.now(), platform = process.platform } = {}) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams({
    device_platform: "mcode",
    biz_id: "3",
    app_id: "3001",
    version_code: "22201",
    ...query,
    unix: String(now),
    timezone_offset: String(new Date(now).getTimezoneOffset() * -60),
    sys_language: site.lang,
    lang: site.lang,
    device_id: "0",
    os_name: platform,
    browser_name: "mcode",
    user_id: String(userID ?? "").trim() || "0",
    client: "mcode",
  }).toString();
  const at = url.pathname + url.search;
  const ts = Math.floor(now / 1000);
  const json = body === undefined ? undefined : JSON.stringify(body);
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "MiniMaxCode",
    Authorization: `Bearer ${access}`,
    yy: json === undefined ? md5(`${encodeURIComponent(at)}_{}${md5(String(now))}ooui`) : md5(`${encodeURIComponent(at)}_${json}${md5(String(now))}ooui`),
    "x-timestamp": String(ts),
    "x-signature": json === undefined ? md5(`${ts}${SIGN_SECRET}`) : md5(`${ts}${SIGN_SECRET}${json}`),
  };
  return {
    url: url.toString(),
    init: { method: json === undefined ? "GET" : "POST", headers, ...(json === undefined ? {} : { body: json }) },
  };
}

async function postForm(url, fields, { fetchImpl, timeoutMs = 30_000 } = {}) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") throw new Error(`MiniMax OAuth 返回非 JSON（HTTP ${res.status}）`);
  return { ok: res.ok && !body.error, status: res.status, body, error: body.error };
}

function tokenOf(body, refresh) {
  const access = String(body?.access_token ?? "").trim();
  let expiresIn = Number(body?.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    const claims = jwtClaims(access);
    expiresIn = claims.exp ? Math.max(60, claims.exp - Math.floor(Date.now() / 1000)) : 3600;
  }
  if (!access) throw new Error("MiniMax OAuth 未返回 access_token");
  return {
    access,
    refresh: String(body.refresh_token ?? refresh ?? ""),
    expires: Date.now() + expiresIn * 1000,
    accountID: String(jwtClaims(access).account_id ?? ""),
    subject: String(jwtClaims(access).sub ?? ""),
  };
}

export async function startDevice(site, { fetchImpl } = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const r = await postForm(`${site.account}/oauth2/device/code`, {
    client_id: CLIENT_ID,
    scope: SCOPE,
    audience: AUDIENCE,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }, { fetchImpl });
  if (!r.ok) throw new Error(`MiniMax 设备码申请失败：${r.error || `HTTP ${r.status}`}`);
  const b = r.body;
  const userCode = String(b.user_code ?? "");
  const deviceCode = String(b.device_code ?? "");
  const uri = String(b.verification_uri ?? b.verification_url ?? "");
  const expiredIn = Number(b.expired_in);
  const at = Number.isFinite(expiredIn) ? (expiredIn < 1e12 ? expiredIn : Math.ceil((expiredIn - Date.now()) / 1000)) : undefined;
  const expiresIn = Number(b.expires_in) > 0 ? Number(b.expires_in) : at;
  const byUser = !deviceCode && userCode && at !== undefined;
  if (!(deviceCode || (byUser && userCode)) || !userCode || !uri) throw new Error("MiniMax 设备码响应不完整");
  return {
    verifier,
    userCode,
    poll: byUser ? { user_code: userCode } : { device_code: deviceCode },
    url: String(b.verification_uri_complete ?? uri),
    intervalMs: byUser && Number(b.interval) > 0 ? Number(b.interval) : (Number(b.interval) > 0 ? Number(b.interval) * 1000 : 5000),
    expiresIn: expiresIn || 600,
  };
}

export async function pollDevice(site, device, { fetchImpl, signal, sleep }) {
  const deadline = Date.now() + device.expiresIn * 1000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("登录已取消");
    await sleep(Math.min(device.intervalMs, Math.max(0, deadline - Date.now())));
    let r;
    try {
      r = await postForm(`${site.account}/oauth2/token`, {
        grant_type: DEVICE_GRANT,
        ...device.poll,
        client_id: CLIENT_ID,
        code_verifier: device.verifier,
      }, { fetchImpl });
    } catch (error) {
      continue;
    }
    if (!r.ok && r.error !== "authorization_pending" && r.error !== "slow_down") {
      throw new Error(`MiniMax 设备码兑换失败：${r.error || `HTTP ${r.status}`}`);
    }
    const status = String(r.body?.status ?? "");
    if ((r.ok && status === "pending") || r.error === "authorization_pending") continue;
    if ((r.ok && status === "slow_down") || r.error === "slow_down") {
      device.intervalMs += 5000;
      continue;
    }
    if (r.ok && (status === "denied" || status === "access_denied")) throw new Error("MiniMax 拒绝了这次登录");
    if (r.ok && (status === "expired" || status === "expired_token")) throw new Error("MiniMax 设备码已过期");
    if (r.ok) return tokenOf(r.body);
    throw new Error(`MiniMax 设备码兑换失败：${r.error}`);
  }
  throw new Error("MiniMax 设备码已过期");
}

export async function refreshToken(site, refresh, { fetchImpl } = {}) {
  const r = await postForm(`${site.account}/oauth2/token`, {
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: CLIENT_ID,
    scope: SCOPE,
    audience: AUDIENCE,
  }, { fetchImpl });
  if (!r.ok) {
    const error = Object.assign(new Error(`MiniMax 刷新失败：${r.error || `HTTP ${r.status}`}`), { code: r.error, httpStatus: r.status });
    throw error;
  }
  return tokenOf(r.body, refresh);
}

export async function accountCall(site, path, { access, userID, origin = site.agent, query, body, fetchImpl, timeoutMs = 20_000 } = {}) {
  const req = signedRequest(site, path, { access, userID, origin, query, body });
  const res = await fetchImpl(req.url, { ...req.init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let env = null;
  try {
    env = text ? JSON.parse(text) : null;
  } catch {
    env = null;
  }
  if (res.status === 401) {
    throw Object.assign(new Error("MiniMax 登录已失效"), { status: 401, signIn: "expired" });
  }
  if (!res.ok || !env) {
    throw Object.assign(new Error(`${origin}${path} HTTP ${res.status}`), { status: res.status });
  }
  const si = env.statusInfo;
  if (si && typeof si.code === "number" && si.code !== 0) {
    throw Object.assign(new Error(si.message || si.msg || `status ${si.code}`), { status: 200, code: String(si.code) });
  }
  const br = env.base_resp;
  if (br && typeof br.status_code === "number" && br.status_code !== 0) {
    throw Object.assign(new Error(br.status_msg || `status ${br.status_code}`), { status: 200, code: String(br.status_code) });
  }
  return env;
}

export async function fetchIdentity(site, access, { fetchImpl } = {}) {
  const env = await accountCall(site, "/v1/api/user/info", { access, fetchImpl });
  const d = env.data ?? {};
  const u = d.userInfo ?? d.user_info ?? env.userInfo ?? env.user_info ?? {};
  const id = String(u.realUserID ?? u.real_user_id ?? "");
  if (!id) throw new Error("MiniMax 账号信息缺少 realUserID");
  const email = u.userEmail ?? u.email ?? u.userMail ?? u.user_email ?? "";
  const name = u.name ?? u.userName ?? u.user_name ?? "";
  return { realUserID: id, email: String(email || ""), name: String(name || "") };
}
