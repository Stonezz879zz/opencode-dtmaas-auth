// Device identities for Trae realms.
//
// The server tells official clients apart by device shape: Trae CN expects a
// 15-digit device id with a 64-hex machine id, Trae Global a 19-digit id with
// a 32-hex machine id. A mismatched shape gets 4011 "access_rejected" even
// with a valid token, which is the "non-client platform" refusal. The same
// stable device is kept per account and sent on every request.

import { createHash, createSign, generateKeyPairSync, randomInt } from "node:crypto";

const digits = (n) => String(randomInt(0, 9));

function randomDigits(length) {
  let out = String(1 + randomInt(0, 8));
  for (let i = 1; i < length; i += 1) out += digits(1);
  return out;
}

function randomHex(bytes) {
  return createHash("sha256").update(String(Math.random()) + Date.now()).digest("hex").slice(0, bytes * 2);
}

export function newDevice(site) {
  if (site.id === "trae-cn") {
    return { deviceId: randomDigits(15), machineId: createHash("sha256").update(randomHex(16)).digest("hex") };
  }
  return { deviceId: randomDigits(19), machineId: randomHex(16) };
}

/** The 15-digit device id Trae CN's check-in and newer chats accept. */
export function ugDevice(auth) {
  const id = String(auth?.deviceId ?? "");
  if (/^\d{15}$/.test(id)) return id;
  if (!id && !auth?.uid) return id;
  const n = BigInt("0x" + createHash("sha256").update(`trae-cn-device\0${id}\0${auth?.uid ?? ""}`).digest("hex").slice(0, 30));
  return String(100_000_000_000_000n + (n % 900_000_000_000_000n));
}

/** Chat device: 15 digits + 64 hex derived from the stored device on Trae CN. */
export function chatDevice(auth, site) {
  if (site.id !== "trae-cn") return auth;
  const deviceId = ugDevice(auth);
  if (!/^\d{15}$/.test(deviceId)) return auth;
  const mid = String(auth.machineId ?? "");
  const machineId = /^[0-9a-f]{64}$/i.test(mid)
    ? mid
    : createHash("sha256").update(`trae-cn-machine\0${mid}\0${auth.uid ?? ""}`).digest("hex");
  if (deviceId === auth.deviceId && machineId === auth.machineId) return auth;
  return { ...auth, deviceId, machineId };
}

export function newDeviceKey() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    devicePublicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    devicePrivateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** DeviceProof: ECDSA-SHA256 (DER, base64) over method/path/client/refresh/time/nonce. */
export function proofOf(path, clientId, refresh, privateKey, at = Math.floor(Date.now() / 1000), nonce = randomHex(16)) {
  const text = ["POST", path, clientId, refresh, String(at), nonce].join("\n");
  const signature = createSign("sha256").update(text).sign(privateKey, "base64");
  return { Signature: signature, Timestamp: at, Nonce: nonce };
}
