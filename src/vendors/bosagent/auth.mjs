// Credentials, BOS-AUTH-V2 request signing and local credential import for
// BosAgent.
//
// Every request to https://bos-agent-api.bosagent.cn must carry a signed
// envelope. The algorithm (recovered from bos_sdk.dll's request_auth.cpp):
//
//   canonical message (UTF-8, fields joined by "\n"):
//     BOS-AUTH-V2
//     <user_id>
//     <device_id>
//     <timestamp>          // epoch seconds
//     <METHOD>             // upper-case
//     <target>             // request path, e.g. /official/v1/models
//     <sha256(body) hex>   // lower-case hex of the raw request body (""
//                          // hashes to e3b0c442...)
//
//   signature: ECDSA over SHA-256 with the account's P-256 key
//     (PKCS#8 PEM stored in the desktop SDK's meta.db auth_private_key),
//     DER decoded to raw r||s (64 bytes), base64url encoded.
//
//   headers:
//     x-auth-type: ecc_p256_v2
//     x-user-id:   <user_id>
//     x-device-id: <device_id>   (the desktop device_id, not the key's id)
//     x-timestamp: <epoch seconds>
//     x-sign:      <base64url raw r||s>
//     bos-nonce:   <per-request nonce>
//
// The desktop app keeps the credential in
//   %APPDATA%\BosAgent-cn\host\bos-sdk\meta.db   (cache table)
// with keys: device_id, auth_private_key, login (JSON with "id").
// importLocalCredential() reads it (via node:sqlite when available, else a
// raw scan fallback) so the user does not have to copy anything by hand.

import { createHash, createPrivateKey, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUTH_HEADERS, AUTH_SCHEME, PAIR_URL_CN, PAIR_URL_GLOBAL } from "./constants.mjs";

export function regionOf(auth) {
  return String(auth?.metadata?.region ?? auth?.region ?? "cn").toLowerCase();
}

export function pairURLOf(auth) {
  return regionOf(auth) === "global" ? PAIR_URL_GLOBAL : PAIR_URL_CN;
}

function clean(value) {
  return String(value ?? "").trim();
}

/** Pull the durable identity fields out of a pasted credential envelope. */
export function parseCredentialInput(raw) {
  if (raw && typeof raw === "object") {
    // Already a record (e.g. reloaded auth metadata).
    const userId = clean(raw.userId ?? raw.user_id ?? raw.id);
    const deviceId = clean(raw.deviceId ?? raw.device_id);
    const privateKey = clean(raw.privateKey ?? raw.private_key ?? raw.auth_private_key);
    if (userId && deviceId && privateKey) {
      return { userId, deviceId, privateKey, region: String(raw.region ?? "cn").toLowerCase() };
    }
    return null;
  }
  const text = clean(raw);
  if (!text) return null;
  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text);
      const userId = clean(json.userId ?? json.user_id ?? json.id);
      const deviceId = clean(json.deviceId ?? json.device_id ?? json.x_device_id);
      const privateKey = clean(json.privateKey ?? json.private_key ?? json.auth_private_key);
      if (userId && deviceId && privateKey) {
        return {
          userId,
          deviceId,
          privateKey: privateKey.replace(/\\n/g, "\n"),
          region: String(json.region ?? "cn").toLowerCase(),
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** Validate a pasted credential string or auth record. */
export function credentialProblem(auth) {
  const raw = typeof auth === "string"
    ? auth
    : auth?.metadata?.credential ?? auth?.credential ?? auth?.access ?? "";
  const c = parseCredentialInput(raw);
  if (!c) return "需要 JSON 凭据：{\"userId\":\"...\",\"deviceId\":\"...\",\"privateKey\":\"...\"}";
  try {
    const key = createPrivateKey(c.privateKey);
    if (key.asymmetricKeyType !== "ec") return "privateKey 不是 EC 私钥（需要 P-256）";
  } catch {
    return "privateKey 不是有效的 PEM 私钥";
  }
  return "";
}

/** True when the auth record carries a usable credential. */
export function isSignedIn(auth) {
  if (!auth) return false;
  const stored = auth?.metadata?.credential ?? auth?.credential ?? auth?.access ?? "";
  return Boolean(parseCredentialInput(stored));
}

/** Read the credential out of an auth record (metadata.credential). */
export function credentialOf(auth) {
  if (!auth) return null;
  const raw = auth?.metadata?.credential ?? auth?.credential ?? auth?.access ?? "";
  return parseCredentialInput(raw);
}

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

/** Decode a DER ECDSA signature into raw fixed-width r||s (64 bytes for P-256). */
export function derToRawSignature(der) {
  const bytes = Buffer.from(der);
  let off = 0;
  if (bytes[off++] !== 0x30) throw new Error("不是有效的 ECDSA DER 签名");
  let seqLen = bytes[off++];
  if (seqLen & 0x80) off += seqLen & 0x7f;
  if (bytes[off++] !== 0x02) throw new Error("ECSA DER 缺少 r");
  const rlen = bytes[off++];
  let r = bytes.slice(off, off + rlen);
  off += rlen;
  if (bytes[off++] !== 0x02) throw new Error("ECSA DER 缺少 s");
  const slen = bytes[off++];
  let s = bytes.slice(off, off + slen);
  if (r.length > 32) r = r.slice(r.length - 32);
  if (s.length > 32) s = s.slice(s.length - 32);
  const out = Buffer.alloc(64);
  r.copy(out, 32 - r.length);
  s.copy(out, 32 + (32 - s.length));
  return out;
}

/** Build the canonical BOS-AUTH-V2 message that gets signed. */
export function canonicalMessage({ userId, deviceId, timestamp, method, target, bodyHash }) {
  return [
    AUTH_SCHEME,
    userId,
    deviceId,
    String(timestamp),
    String(method || "GET").toUpperCase(),
    String(target || "/"),
    String(bodyHash ?? ""),
  ].join("\n");
}

/** Sign a request with the BOS-AUTH-V2 scheme and return request headers. */
export function signRequest(credential, { method = "GET", target = "/", body = "", timestamp, nonce } = {}) {
  const c = parseCredentialInput(credential);
  if (!c) throw new Error("BosAgent 凭据不完整（需要 userId / deviceId / privateKey）");
  const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Math.floor(Date.now() / 1000);
  const bodyHash = createHash("sha256").update(body ?? "").digest("hex");
  const message = canonicalMessage({
    userId: c.userId,
    deviceId: c.deviceId,
    timestamp: ts,
    method,
    target,
    bodyHash,
  });
  const der = sign("sha256", Buffer.from(message, "utf8"), createPrivateKey(c.privateKey));
  const sig = base64url(derToRawSignature(der));
  return {
    "x-auth-type": "ecc_p256_v2",
    "x-user-id": c.userId,
    "x-device-id": c.deviceId,
    "x-timestamp": String(ts),
    "x-sign": sig,
    "bos-nonce": String(nonce ?? randomNonce()),
  };
}

function randomNonce() {
  return `n${Math.random().toString(36).slice(2, 12)}`;
}

/** Build the BOS-AUTH-V2 header set (compatibility helper). */
export function authHeaders(credential, body, targetURL, { method = "GET", target } = {}) {
  const c = parseCredentialInput(credential);
  if (!c) {
    const headers = {};
    for (const name of AUTH_HEADERS) headers[name] = "";
    headers["content-type"] = "application/json";
    return headers;
  }
  let path = target;
  if (!path && targetURL) {
    try {
      path = new URL(targetURL).pathname + new URL(targetURL).search;
    } catch {
      path = String(targetURL);
    }
  }
  const headers = signRequest(c, { method, target: path || "/", body });
  headers["content-type"] = "application/json";
  return headers;
}

/** Magpie sign-in record shape. */
export function signInRecord(credential, now = Date.now()) {
  const c = parseCredentialInput(credential);
  const stamp = Number.isFinite(Number(now)) ? Number(now) : 0;
  return {
    type: "success",
    provider: "bosagent",
    key: `bosagent-${c?.userId ?? ""}`,
    access: JSON.stringify(c ?? {}),
    metadata: {
      region: c?.region ?? "cn",
      userId: c?.userId ?? "",
      deviceId: c?.deviceId ?? "",
      credential: JSON.stringify(c ?? {}),
      pairedAt: stamp,
    },
    createdAt: stamp,
  };
}

// ---------------------------------------------------------------------------
// Local BosAgent credential import
// ---------------------------------------------------------------------------

function candidateMetaPaths() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const appData = process.env.APPDATA || (home ? join(home, "AppData", "Roaming") : "");
  const out = [];
  if (appData) {
    for (const dir of ["BosAgent-cn", "BosAgent", "bosagent", "bosagent-cn"]) {
      out.push(join(appData, dir, "host", "bos-sdk", "meta.db"));
    }
  }
  if (home) {
    out.push(join(home, ".config", "BosAgent-cn", "host", "bos-sdk", "meta.db"));
    out.push(join(home, ".config", "bosagent", "host", "bos-sdk", "meta.db"));
  }
  return out;
}

async function readCacheViaSqlite(metaPath) {
  let sqlite;
  try {
    sqlite = await import("node:sqlite");
  } catch {
    return null;
  }
  const DatabaseSync = sqlite.DatabaseSync ?? sqlite.default?.DatabaseSync;
  if (typeof DatabaseSync !== "function") return null;
  // Copy db+wal+shm to a temp dir so a running BosAgent keeps its locks.
  const tmp = mkdtempSync(join(tmpdir(), "magpie-bos-"));
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = metaPath + suffix;
      if (existsSync(src)) copyFileSync(src, join(tmp, "meta.db" + suffix));
    }
    const db = new DatabaseSync(join(tmp, "meta.db"), { readOnly: true });
    try {
      const stmt = db.prepare("SELECT name, value FROM cache WHERE name IN ('auth_private_key','device_id','login')");
      const rows = stmt.all();
      const map = {};
      for (const row of rows) map[row.name] = String(row.value ?? "");
      return map;
    } finally {
      db.close?.();
    }
  } catch {
    return null;
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function readCacheRawScan(metaPath) {
  let blob = "";
  for (const suffix of ["", "-wal"]) {
    const src = metaPath + suffix;
    if (existsSync(src)) {
      try {
        blob += readFileSync(src).toString("latin1");
      } catch {
        /* ignore */
      }
    }
  }
  if (!blob) return null;
  const pemMatch = blob.match(/-----BEGIN PRIVATE KEY-----[\s\S]{40,1200}?-----END PRIVATE KEY-----/);
  if (!pemMatch) return null;
  const privateKey = pemMatch[0];
  // login JSON carries the user id.
  const loginIdx = blob.indexOf('{"auth_type"');
  let userId = "";
  if (loginIdx >= 0) {
    const slice = blob.slice(loginIdx, loginIdx + 4000);
    const idMatch = slice.match(/"id"\s*:\s*"(\d+)"/);
    if (idMatch) userId = idMatch[1];
  }
  // device_id cache row is a plain 19-digit number stored next to its key.
  let deviceId = "";
  const devIdx = blob.indexOf("device_id");
  if (devIdx >= 0) {
    const slice = blob.slice(devIdx, devIdx + 400);
    const num = slice.match(/"?(\d{15,22})"?/);
    if (num) deviceId = num[1];
  }
  if (!userId || !deviceId || !privateKey) return null;
  return { auth_private_key: privateKey, device_id: deviceId, login: JSON.stringify({ id: userId }) };
}

/** Read the locally installed BosAgent credential (desktop app). */
export async function importLocalCredential() {
  for (const metaPath of candidateMetaPaths()) {
    if (!existsSync(metaPath)) continue;
    let map = await readCacheViaSqlite(metaPath);
    if (!map || !map.auth_private_key) map = readCacheRawScan(metaPath);
    if (!map?.auth_private_key) continue;
    let userId = "";
    try {
      const login = JSON.parse(map.login ?? "{}");
      userId = clean(login.id ?? login.user_id ?? login.uid ?? "");
    } catch {
      userId = "";
    }
    const deviceId = clean(map.device_id);
    const privateKey = String(map.auth_private_key ?? "").replace(/\\n/g, "\n").trim();
    if (!userId || !deviceId || !privateKey) continue;
    const conn = { userId, deviceId, privateKey, region: "cn" };
    if (credentialProblem(JSON.stringify(conn))) continue;
    return conn;
  }
  return null;
}

export { AUTH_SCHEME, AUTH_HEADERS, pairURLOf as pairURL, regionOf as region };