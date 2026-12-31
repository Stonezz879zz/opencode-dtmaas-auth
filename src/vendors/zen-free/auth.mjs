// Credential helpers for OpenCode Zen Free: a single shared public credential.

import { PUBLIC_KEY } from "./constants.mjs";

export function keyOf(auth) {
  if (!auth) return "";
  const raw = auth.key ?? auth.access ?? auth.metadata?.apiKey ?? "";
  return typeof raw === "string" && raw.trim() ? raw.trim() : "";
}

export function requirePublic(auth) {
  const key = keyOf(auth);
  return key || PUBLIC_KEY;
}

export function signInRecord(now = Date.now()) {
  return {
    type: "success",
    access: PUBLIC_KEY,
    key: PUBLIC_KEY,
    refresh: "",
    expires: now + 3650 * 24 * 3600 * 1000,
    accountId: PUBLIC_KEY,
    metadata: { loginMethod: "public" },
  };
}
