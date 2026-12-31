// Trae sign-in, token renewal and client-mimicking headers.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";

import { EARLY_REFRESH_MS, FUNCTIONS } from "./constants.mjs";
import { newDevice, newDeviceKey, proofOf } from "./device.mjs";
import { authHostOf, hostOf, isTraeHost, namedHost } from "./config.mjs";
import { isObject } from "../../shared/util.mjs";

const parseJSON = (s) => {
  if (s && typeof s === "object") return s;
  try {
    const v = JSON.parse(String(s ?? ""));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

export function whenOf(v) {
  if (v === undefined || v === null || v === "") return 0;
  if (typeof v === "string" && !/^\d+$/.test(v.trim())) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? 0 : t;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? n * 1000 : n;
}

export function jwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString());
    return whenOf(payload?.exp);
  } catch {
    return 0;
  }
}

export function errorOf(value) {
  const v = parseJSON(value);
  const meta = v?.ResponseMetadata?.Error;
  if (meta && (meta.Code || meta.Message)) return { code: meta.Code ?? "", message: String(meta.Message ?? meta.Code ?? "") };
  const e = v?.error && typeof v.error === "object" ? v.error : v;
  const code = e?.code ?? e?.Code ?? v?.code ?? "";
  const message = e?.message ?? e?.msg ?? e?.Message ?? (typeof v?.error === "string" ? v.error : "") ?? "";
  return { code, message: String(message || "") };
}

export function lapsedCode(code, site) {
  return (site.lapsed ?? []).some((c) => String(c) === String(code));
}

const QUOTA_CODES = new Set(["4008", "1005", "4011"]);
export function quotaCode(code) {
  return QUOTA_CODES.has(String(code));
}

export function limitOf(ms) {
  const half = Math.floor(ms / 2);
  return Math.max(0, Math.min(24 * 3600_000, half || 0));
}

async function readJson(res) {
  const text = await res.text().catch(() => "");
  return { text, value: parseJSON(text), status: res.status, ok: res.ok };
}

export async function exchange(refresh, clientId, site, host, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(`${host.replace(/\/+$/, "")}/cloudide/api/v3/trae/oauth/ExchangeToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ClientID: clientId || site.clientId, RefreshToken: refresh, ClientSecret: "-", UserID: "" }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { value, text, status } = await readJson(res);
  const r = value.Result ?? value.result ?? value;
  const token = r?.Token ?? r?.token ?? "";
  if (res.ok && token) {
    const info = parseJSON(r.UserInfo ?? r.userInfo);
    const refreshExpire = whenOf(r.RefreshExpireAt ?? r.refreshExpireAt);
    return {
      access: token,
      token,
      refresh: r.RefreshToken ?? r.refreshToken ?? refresh,
      expires: whenOf(r.TokenExpireAt ?? r.tokenExpireAt) || jwtExp(token) || Date.now() + 24 * 3600_000,
      refreshExpiresAt: refreshExpire > Date.now() ? refreshExpire : 0,
      clientId: r.ClientID ?? r.clientId ?? clientId,
      uid: String(info.UserID ?? info.userId ?? r.UserID ?? ""),
      name: String(info.ScreenName ?? info.screenName ?? ""),
      api: info.Host ?? "",
      region: String(info.AIRegion ?? info.aiRegion ?? info.Region ?? info.region ?? "").trim(),
    };
  }
  const e = errorOf(text);
  const msg = e.message || text.trim().slice(0, 200);
  const error = new Error(`${site.realm} 令牌刷新失败（HTTP ${status}）：${msg}`);
  if ([400, 401, 403].includes(status) || /refresh|expired|invalid|revoked|unauthori/i.test(msg) || String(e.code) === "10101") {
    error.signIn = "expired";
  }
  throw error;
}

function deviceInfo(auth, as, site) {
  return {
    DeviceID: auth.deviceId,
    MachineID: auth.machineId,
    PlatformCode: as.platform,
    DeviceType: "PC",
    DeviceName: "",
    DeviceModel: "",
    ClientVersion: as.version,
    DevicePublicKey: auth.devicePublicKey,
    DeviceBrand: site.brand,
    DeviceCPU: "AMD",
    OSInfo: "Windows",
    OSVersion: "10.0.22631",
  };
}

export async function boundExchange(auth, site, host, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const dx = site.deviceExchange;
  const d = auth.devicePrivateKey && auth.devicePublicKey ? auth : { ...auth, ...newDeviceKey() };
  let last;
  for (const as of dx.as) {
    const res = await fetchImpl(`${host.replace(/\/+$/, "")}${dx.path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(auth.access ? { Authorization: `Cloud-IDE-JWT ${auth.access}` } : {}),
      },
      body: JSON.stringify({
        ClientID: as.clientId,
        ClientSecret: "",
        RefreshToken: auth.refresh,
        DeviceInfo: deviceInfo(d, as, site),
        DeviceProof: proofOf(dx.path, as.clientId, auth.refresh, d.devicePrivateKey),
        IDEVersion: as.version,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error) => ({ ok: false, status: 0, text: async () => error?.message ?? "" }));
    const { value, text, status } = await readJson(res);
    const r = value.Result ?? value.result ?? {};
    const token = r.Token ?? r.token ?? "";
    if (res.ok && token) {
      const refresh = r.RefreshToken ?? r.refreshToken ?? auth.refresh;
      const refreshExpire = whenOf(r.RefreshExpireAt ?? r.refreshExpireAt);
      return {
        access: token,
        refresh,
        expires: whenOf(r.TokenExpireAt ?? r.tokenExpireAt) || jwtExp(token) || Date.now() + 24 * 3600_000,
        refreshExpiresAt: refreshExpire > Date.now() ? refreshExpire : refresh === auth.refresh ? auth.refreshExpiresAt || 0 : 0,
        devicePublicKey: d.devicePublicKey,
        devicePrivateKey: d.devicePrivateKey,
      };
    }
    const e = errorOf(text);
    last = new Error(`${site.realm} 设备绑定令牌刷新失败（HTTP ${status}）：${e.message || text.trim().slice(0, 200)}`);
  }
  throw last;
}

export async function renewal(auth, site, options = {}) {
  const opts = { fetchImpl: options.fetchImpl ?? fetch, timeoutMs: options.timeoutMs ?? 20_000 };
  const host = authHostOf(auth, site, options);
  if (site.deviceExchange) {
    const keys = auth.devicePrivateKey && auth.devicePublicKey ? {} : newDeviceKey();
    try {
      return await boundExchange({ ...auth, ...keys }, site, host, opts);
    } catch {
      /* fall back to the realm's generic exchange */
    }
    return { ...(await exchange(auth.refresh, auth.clientId, site, host, opts)), ...keys };
  }
  return exchange(auth.refresh, auth.clientId, site, host, opts);
}

export async function freshAuth(auth, site, options = {}) {
  if (!auth?.access && !auth?.refresh) return null;
  const now = Date.now();
  const needs = !auth.access || (Number(auth.expires || jwtExp(auth.access)) - now < EARLY_REFRESH_MS && auth.refresh);
  if (!needs) return auth;
  if (!auth.refresh) return auth;
  const renewed = await renewal(auth, site, options);
  return { ...auth, ...renewed };
}

export function ideHeaders(auth, site, extra = {}, client = null) {
  const version = client?.version ?? site.clientVersion;
  const code = client?.code ?? site.clientVersionCode;
  return {
    "Content-Type": "application/json",
    Authorization: `Cloud-IDE-JWT ${auth.access}`,
    "X-Cloudide-Token": auth.access,
    "x-ide-token": auth.access,
    "x-uid": auth.uid || "",
    "x-app-id": site.appId,
    "x-device-id": auth.deviceId,
    "x-machine-id": auth.machineId,
    "x-request-id": randomUUID(),
    "x-app-version": version,
    "x-app-version-code": code,
    "x-ide-version": version,
    "x-ide-version-code": code,
    "x-ide-version-type": "stable",
    "x-device-cpu": "AMD",
    "x-device-brand": site.brand,
    "x-device-type": "windows",
    "x-os-version": "Windows 10",
    "x-system-type": "Windows",
    ...extra,
  };
}

export const ugUA = (site) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) TRAE-SOLO-CN/${site.clientVersion} Chrome/120.0.6099.291 Electron/28.2.10 Safari/537.36`;

export function ugHeaders(auth, site, extra = {}) {
  return {
    "Content-Type": "application/json",
    Authorization: `Cloud-IDE-JWT ${auth.access}`,
    "User-Agent": ugUA(site),
    "x-device-id": auth.deviceId,
    "x-device-brand": site.brand,
    "x-device-type": "Windows",
    "x-os-version": "10.0.22631",
    "x-app-version": site.clientVersion,
    ...extra,
  };
}

/** Signed-in state from the authorization page's callback query. */
export async function signedIn(query, device, site, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const q = query instanceof URLSearchParams ? query : new URLSearchParams(query);
  const jwt = parseJSON(q.get("userJwt"));
  const info = parseJSON(q.get("userInfo"));
  let s = {
    token: jwt.Token ?? jwt.token ?? "",
    refresh: jwt.RefreshToken ?? jwt.refreshToken ?? q.get("refreshToken") ?? "",
    expires: whenOf(jwt.TokenExpireAt ?? jwt.tokenExpireAt),
    clientId: jwt.ClientID ?? jwt.clientId ?? q.get("clientId") ?? site.clientId,
    uid: String(info.UserID ?? info.userId ?? q.get("userId") ?? ""),
    name: String(info.ScreenName ?? info.screenName ?? ""),
    api: namedHost(info.Host),
    region: String(info.AIRegion ?? info.aiRegion ?? info.Region ?? info.region ?? "").trim(),
  };
  const named = [q.get("host"), info.Host, q.get("consoleHost")].map(namedHost).find((h) => h && isTraeHost(h)) ?? "";
  if (!s.token && s.refresh) {
    const x = await exchange(s.refresh, s.clientId, site, authHostOf({}, site), { fetchImpl, timeoutMs });
    s = { ...s, ...x, uid: x.uid || s.uid, name: x.name || s.name, api: x.api || s.api, region: x.region || s.region };
  }
  if (!s.token) throw new Error(`${site.webHost} 未返回登录令牌`);
  if (!s.refresh) throw new Error(`${site.webHost} 未返回 refresh token`);
  const auth = { ...s, ...device, access: s.token, api: s.api || named, uid: s.uid || String(info.UserID ?? info.userId ?? "") };
  if (site.deviceExchange) {
    try {
      const x = await boundExchange(auth, site, authHostOf({}, site), { fetchImpl, timeoutMs });
      auth.access = x.access;
      auth.refresh = x.refresh;
      auth.expires = x.expires || auth.expires;
      auth.devicePublicKey = x.devicePublicKey;
      auth.devicePrivateKey = x.devicePrivateKey;
    } catch {
      /* keep the token as sent by the page */
    }
  }
  if (!auth.expires) auth.expires = jwtExp(auth.access) || Date.now() + 24 * 3600_000;
  return toAuthRecord(auth, site);
}

export function toAuthRecord(s, site) {
  const uid = String(s.uid || "");
  const name = String(s.name || "");
  return {
    type: "oauth",
    access: s.access,
    refresh: s.refresh,
    expires: s.expires || jwtExp(s.access) || Date.now() + 24 * 3600_000,
    accountId: name || uid || site.id,
    uid,
    ...(name ? { name } : {}),
    clientId: s.clientId || site.clientId,
    deviceId: s.deviceId,
    machineId: s.machineId,
    ...(s.devicePublicKey ? { devicePublicKey: s.devicePublicKey } : {}),
    ...(s.devicePrivateKey ? { devicePrivateKey: s.devicePrivateKey } : {}),
    ...(s.api ? { api: s.api } : {}),
    ...(s.authHost ? { authHost: s.authHost } : {}),
    ...(s.region ? { region: s.region } : {}),
    ...(s.refreshExpiresAt ? { refreshExpiresAt: s.refreshExpiresAt } : {}),
  };
}

/**
 * Loopback OAuth sign-in: opens the realm's authorization page (returned as
 * url for the host to open) and waits for the browser callback on
 * http://127.0.0.1:<port>/authorize carrying userJwt/userInfo.
 */
export function startSignIn(site, { fetchImpl = fetch, timeoutMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const device = newDevice(site);
  const trace = randomUUID();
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
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const html = (ok, title, text) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${ok ? "✓" : "✗"} ${title}</h1><p>${String(text).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c])}</p>`);
    };
    if (url.pathname !== "/authorize") {
      res.writeHead(404).end();
      return;
    }
    if (over) return html(false, "登录已结束", "请在 Magpie 里重新发起登录。");
    const q = url.searchParams;
    if (q.get("error")) {
      finish({ type: "failed", error: q.get("error_description") || q.get("error") });
      return html(false, "登录失败", q.get("error_description") || q.get("error"));
    }
    if (!q.get("userJwt") && !q.get("refreshToken")) return html(false, "没有收到令牌", `${site.webHost} 未返回登录令牌`);
    try {
      const record = await signedIn(q, device, site, { fetchImpl });
      finish({ ...record, type: "success" });
      html(true, "登录成功", `${record.name || record.uid || site.name} 已登录，可以关闭此页面。`);
    } catch (error) {
      finish({ type: "failed", error: error?.message ?? String(error) });
      html(false, "登录失败", error?.message ?? String(error));
    }
  });
  const listening = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const timer = setTimeout(() => finish({ type: "failed", error: "登录超时，请重新发起" }), timeoutMs);
  timer.unref?.();
  let port = 0;
  const ready = listening.then(() => {
    port = server.address().port;
    return port;
  });
  const buildUrl = () => {
    const callback = `http://127.0.0.1:${port}/authorize`;
    const params = new URLSearchParams({
      login_version: "1",
      auth_from: "solo",
      login_channel: "native_ide",
      plugin_version: site.pluginVersion,
      auth_type: "local",
      client_id: site.clientId,
      redirect: "0",
      login_trace_id: trace,
      auth_callback_url: callback,
      machine_id: device.machineId,
      device_id: device.deviceId,
      x_device_id: device.deviceId,
      x_machine_id: device.machineId,
      x_device_brand: site.brand,
      x_device_type: "windows",
      x_os_version: "Windows 10 Pro",
      x_env: "",
      x_app_version: site.ideVersion,
      x_app_type: "stable",
      hide_saas_login: "false",
    });
    return `${site.hosts.web}/authorization?${params}`;
  };
  return {
    device,
    ready,
    url: () => buildUrl(),
    promise: done.then((result) => {
      clearTimeout(timer);
      setTimeout(() => server.close(), 1_000).unref?.();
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

export { parseJSON, isObject, createHash, randomBytes, FUNCTIONS, hostOf };
