// AutoClaw credentials, client headers and token refresh.

import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  APP_ID,
  APP_KEY,
  CHANNEL,
  CHECKIN_CHROME,
  CHECKIN_CN_VERSION,
  CHECKIN_ELECTRON,
  CHECKIN_GLOBAL_VERSION,
  CLIENT_VERSION,
  CN_CHANNEL,
  CN_CLIENT_VERSION,
  OFFICIAL_CHANNEL,
  OFFICIAL_CLIENT_VERSION,
  OFFICIAL_LANG,
  OFFICIAL_NODE_VERSION,
  OPENAI_SDK_VERSION,
  PRODUCT,
} from "./constants.mjs";

export const md5Hex = (text) => createHash("md5").update(String(text)).digest("hex");
export const randomHex = (bytes) => randomBytes(bytes).toString("hex");

export function bareToken(value) {
  let t = String(value ?? "").trim();
  while (t.toLowerCase().startsWith("bearer ")) t = t.slice(7).trim();
  return t;
}

export function accessOf(auth) {
  if (!auth) return "";
  return bareToken(auth.access ?? auth.key ?? auth.metadata?.accessToken ?? "");
}

export function refreshOf(auth) {
  return bareToken(auth?.refresh ?? auth?.metadata?.refreshToken ?? "");
}

export function jwtClaim(token, key) {
  try {
    const part = String(token).split(".")[1] ?? "";
    const json = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return json && typeof json === "object" ? (key ? json[key] : json) : undefined;
  } catch {
    return undefined;
  }
}

export function jwtExpiry(token) {
  const exp = Number(jwtClaim(token, "exp"));
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
}

const platformTm = (platform = process.platform) => (platform === "darwin" ? "mac" : platform === "win32" ? "win" : platform);

export function bizHeaders(accessToken, { cn = false, platform = process.platform, arch = process.arch, now = Date.now() } = {}) {
  const ts = String(Math.floor(now / 1000));
  const headers = {
    "Content-Type": "application/json",
    Accept: "*/*",
    "User-Agent": `AutoClaw/${CLIENT_VERSION} (${platformTm(platform)}-${arch})`,
    "X-Version": CLIENT_VERSION,
    "X-Tm": platformTm(platform),
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Trace-Id": randomHex(16),
    "X-Lang": "zh-CN",
    "X-Channel": cn ? CN_CHANNEL : CHANNEL,
    Origin: "http://localhost:18432",
    Referer: "http://localhost:18432/",
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

function zworkUserAgent(version, platform = process.platform) {
  const os = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) zwork/${version} Chrome/${CHECKIN_CHROME} Electron/${CHECKIN_ELECTRON} Safari/537.36`;
}

export function checkinHeaders(accessToken, cn, { now = Date.now(), platform = process.platform } = {}) {
  const version = cn ? CHECKIN_CN_VERSION : CHECKIN_GLOBAL_VERSION;
  const ts = String(Math.floor(now / 1000));
  const headers = {
    Accept: "application/json",
    "User-Agent": zworkUserAgent(version, platform),
    "X-Version": version,
    "X-Tm": platformTm(platform),
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Lang": "zh-CN",
    "X-Channel": OFFICIAL_CHANNEL,
    "X-Request-ID": randomUUID(),
    "x-trace-id": randomUUID(),
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

function stainlessOs(platform = process.platform) {
  return platform === "darwin" ? "MacOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : `Other:${platform}`;
}
function stainlessArch(arch = process.arch) {
  return arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : arch === "arm" ? "arm" : `other:${arch}`;
}

export function conversationSessionId(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const first = messages.find((m) => m && m.role !== "system");
  if (!first) return randomUUID();
  const h = createHash("sha256").update(JSON.stringify([first.role, first.content ?? null])).digest("hex");
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Official desktop chat headers (OpenAI SDK + managed client identity). */
export function chatHeaders(accessToken, { model = "", sessionId = "", platform = process.platform, arch = process.arch, now = Date.now() } = {}) {
  const ts = String(Math.floor(Number(now) / 1000));
  const rid = randomUUID();
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": `OpenAI/JS ${OPENAI_SDK_VERSION}`,
    "X-Stainless-Retry-Count": "0",
    "X-Stainless-Timeout": "600",
    "X-Stainless-Lang": "js",
    "X-Stainless-Package-Version": OPENAI_SDK_VERSION,
    "X-Stainless-OS": stainlessOs(platform),
    "X-Stainless-Arch": stainlessArch(arch),
    "X-Stainless-Runtime": "node",
    "X-Stainless-Runtime-Version": OFFICIAL_NODE_VERSION,
    "X-Version": OFFICIAL_CLIENT_VERSION,
    "X-Product": PRODUCT,
    "X-Auth-Appid": APP_ID,
    "X-Auth-TimeStamp": ts,
    "X-Auth-Sign": md5Hex(`${APP_ID}&${ts}&${APP_KEY}`),
    "X-Lang": OFFICIAL_LANG,
    "X-Channel": OFFICIAL_CHANNEL,
    "X-Trace-Id": rid,
    "X-Request-Id": rid,
    "X-Client-Type": "pc",
    x_trace_id: "autoclaw-desktop",
    "X-Session-Id": sessionId,
    "X-Authorization": `Bearer ${accessToken}`,
  };
  if (platform !== "linux") headers["X-Tm"] = platformTm(platform);
  if (model) headers["X-Request-Model"] = model;
  return headers;
}

export async function refreshTokens({ refreshToken, site, fetchImpl, timeoutMs = 20_000 }) {
  const deviceId = String(jwtClaim(refreshToken, "device_id") ?? "");
  const body = JSON.stringify({ source_id: PRODUCT, device_id: deviceId, refresh_token: refreshToken });
  const hosts = [...new Set([site.chatHost, ...site.walletHosts])];
  let lastError;
  for (const host of hosts) {
    for (const suffix of ["/userapi/v1/refresh", "/userapi/v1/agent-refresh"]) {
      try {
        const res = await fetchImpl(`${host}${suffix}`, {
          method: "POST",
          headers: bizHeaders("", { cn: site.cn }),
          body,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
        const text = await res.text().catch(() => "");
        let payload = null;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch {
          payload = null;
        }
        const code = Number(payload?.code);
        if (res.status === 401 || res.status === 403 || code === 410000) {
          throw Object.assign(new Error(payload?.message || "AutoClaw 登录已失效"), { signIn: "expired", fatal: true });
        }
        if (!res.ok || !payload || typeof payload.code !== "number") {
          lastError = new Error(`AutoClaw 刷新失败（HTTP ${res.status}）`);
          break;
        }
        if (code === 400002 || code === 400000) {
          lastError = new Error(payload.message || `AutoClaw 刷新失败（${code}）`);
          continue;
        }
        if (code !== 0) throw Object.assign(new Error(payload.message || `AutoClaw 刷新失败（${code}）`), { signIn: "kept" });
        const data = payload.data ?? {};
        const access = bareToken(data.access_token ?? data.accessToken ?? "");
        if (!access) {
          lastError = new Error("AutoClaw 刷新未返回 access_token");
          break;
        }
        const refresh = bareToken(data.refresh_token ?? data.refreshToken ?? refreshToken) || refreshToken;
        const expires = jwtExpiry(access) || (Number(data.expires_in) > 0 ? Date.now() + Number(data.expires_in) * 1000 : Date.now() + 5 * 3600_000);
        return { access, refresh, expires };
      } catch (error) {
        if (error?.fatal) throw error;
        lastError = error;
      }
    }
  }
  throw lastError ?? new Error("AutoClaw 刷新失败");
}
