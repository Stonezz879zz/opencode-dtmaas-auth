// COSY envelope signing for QwenWork's desktop model gateway.
//
// Every /algo request carries `Authorization: Bearer COSY.<payload>.<sig>`:
//   1. Account info is packed into JSON, encrypted with a one-shot AES-128-CBC
//      key (key === IV) -> `info`; that key is RSA-wrapped -> `key`.
//   2. payload = base64(JSON{v1, requestId, info, cosyVersion, ideVersion:""})
//   3. sig = md5(`${payload}\n${key}\n${ts}\n${wireBody}\n${signedPath}`)
//
// Request bodies are encoded with a custom 64-char alphabet and a three-way
// segment swap (`Encode=1`); the signature covers the encoded wire body.
// Responses may use the same encoding.
//
// Adapted from dsh-qwenwork-connect (MIT, based on
// @magpie-community/opencode-qoder-auth, MIT); see docs/vendors/qwenwork-LICENSE.

import {
  constants,
  createCipheriv,
  createHash,
  publicEncrypt,
  randomBytes,
  randomUUID,
} from "node:crypto";

export const COSY_RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`;

const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!";
const PAD = "$";

export function encodeBody(text) {
  return swapThirds(segmentEncode(new TextEncoder().encode(text)));
}

export function decodeBody(wire) {
  const s = swapThirds(String(wire ?? ""));
  const out = [];
  for (let g = 0; g + 4 <= s.length; g += 4) {
    const vals = [...s.slice(g, g + 4)]
      .filter((c) => c !== PAD)
      .map((c) => ALPHABET.indexOf(c));
    if (vals.some((v) => v < 0)) {
      throw new Error("qwenwork: body 不是合法的 COSY 编码");
    }
    let x = 0;
    for (const v of vals) x = x * 64 + v;
    const n = Math.floor((6 * vals.length) / 8);
    for (let k = 0; k < n; k++) {
      out.push(Math.floor(x / 2 ** (6 * vals.length - 8 * (k + 1))) & 255);
    }
  }
  return new TextDecoder().decode(new Uint8Array(out));
}

export function looksEncoded(text) {
  const t = String(text ?? "").trim();
  if (t === "" || t.startsWith("{") || t.startsWith("[")) return false;
  return [...t].every((c) => c === PAD || ALPHABET.includes(c));
}

/**
 * Builds the COSY headers for one request.
 * `credential` needs `token` and `user.{id|uid}`; `machineId` must match the
 * one used during device-flow login or the gateway rejects with 403.
 */
export function buildCosyHeaders({
  url,
  credential,
  machineId,
  cosyVersion,
  body = "",
  mode = "json",
  modelKey = "",
  nowSeconds,
}) {
  const cred = credential ?? {};
  const user = cred.user ?? {};
  const uid = String(user.uid ?? user.id ?? "");
  const token = typeof cred.token === "string" ? cred.token : "";
  if (!uid || !token) throw new Error("qwenwork: COSY 签名缺少 uid 或 token");
  const machine = String(machineId ?? "");
  if (!machine) throw new Error("qwenwork: COSY 签名缺少 machineId");

  const { info, key } = buildUserBlob({ uid, user, token });
  const payload = Buffer.from(
    JSON.stringify({
      version: "v1",
      requestId: randomUUID(),
      info,
      cosyVersion,
      ideVersion: "",
    }),
  ).toString("base64");

  const path = signedPath(url);
  const ts = nowSeconds ?? Math.floor(Date.now() / 1000);
  const signature = createHash("md5")
    .update(`${payload}\n${key}\n${ts}\n${body}\n${path}`)
    .digest("hex");

  const headers = {
    Accept: mode === "chat" ? "text/event-stream" : "application/json",
    "Content-Type": "application/json",
    Authorization: `Bearer COSY.${payload}.${signature}`,
    "Cosy-Business-Product": "qoder_work",
    "Cosy-Business-Type": "agent",
    "Cosy-ClientType": "6",
    "Cosy-Data-Policy": user.data_policy_agreed === false ? "disagree" : "agree",
    "Cosy-Date": String(ts),
    "Cosy-Key": key,
    "Cosy-MachineId": machine,
    "Cosy-MachineToken": machine,
    "Cosy-MachineType": "5",
    "Cosy-Scene": "assistant",
    "Cosy-User": uid,
    "Cosy-Version": cosyVersion,
    "Login-Version": "v2",
  };
  if (typeof user.organization_id === "string" && user.organization_id !== "") {
    headers["Cosy-Organization-Id"] = user.organization_id;
  }
  if (mode === "chat") {
    headers["Cache-Control"] = "no-cache";
    headers.Connection = "keep-alive";
    if (modelKey) headers["X-Model-Key"] = modelKey;
  }
  return { headers, payload, signature };
}

function buildUserBlob({ uid, user, token }) {
  const raw = JSON.stringify({
    uid,
    aid: "",
    name: typeof user.name === "string" ? user.name : "",
    email: typeof user.email === "string" ? user.email : "",
    security_oauth_token: token,
  });
  const key = Buffer.from(randomBytes(8).toString("hex").slice(0, 16));
  const cipher = createCipheriv("aes-128-cbc", key, key);
  const info = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]).toString("base64");
  const wrapped = publicEncrypt(
    { key: COSY_RSA_PUBLIC_KEY, padding: constants.RSA_PKCS1_PADDING },
    key,
  ).toString("base64");
  return { info, key: wrapped };
}

/** Signature path strips the `/algo` prefix and ignores query parameters. */
function signedPath(url) {
  let path = new URL(url).pathname;
  if (path.startsWith("/algo")) path = path.slice(5);
  return path;
}

function segmentEncode(bytes) {
  let s = "";
  let acc = 0;
  let nb = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffffff;
    nb += 8;
    while (nb >= 6) {
      nb -= 6;
      s += ALPHABET[(acc >> nb) & 63];
    }
  }
  if (nb > 0) s += ALPHABET[(acc << (6 - nb)) & 63];
  while (s.length % 4) s += PAD;
  return s;
}

function swapThirds(s) {
  const t = Math.floor(s.length / 3);
  return t ? s.slice(s.length - t) + s.slice(t, s.length - t) + s.slice(0, t) : s;
}
