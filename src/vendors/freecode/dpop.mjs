// DPoP (RFC 9449) for freecode.sh: a per-account P-256 key and one-shot
// proofs. WebCrypto ECDSA signatures are already raw r||s (JWT ES256 form).

import { createHash, randomUUID } from "node:crypto";

const subtle = globalThis.crypto.subtle;

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

export function validJwk(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256") return false;
  for (const field of [jwk.x, jwk.y, jwk.d]) {
    if (typeof field !== "string" || field.length < 40 || field.length > 90) return false;
    if (/[+/=\n ]/.test(field)) return false;
  }
  return true;
}

export async function generateJwk() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d };
}

export async function dpopProof(jwk, method, url, accessToken = "", nowSec = Math.floor(Date.now() / 1000)) {
  if (!validJwk(jwk)) throw new Error("invalid dpop private key");
  const header = {
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
  };
  const payload = { htm: String(method).toUpperCase(), htu: url, iat: nowSec, jti: randomUUID() };
  if (accessToken) payload.ath = createHash("sha256").update(accessToken).digest("base64url");
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}
