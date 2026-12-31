// Credential helpers for the InkStone provider: an optional TokenPlan API Key
// (for model calls) plus an optional console `uaa-token` (for credits and the
// free daily grant).

export function normalizeApiKey(value) {
  let s = String(value ?? "").trim();
  if (/^bearer\s+/i.test(s)) s = s.replace(/^bearer\s+/i, "");
  return s.replace(/^["'`]|["'`]$/g, "").trim();
}

export function normalizeToken(value) {
  let s = String(value ?? "").trim();
  s = s.replace(/^cookie:\s*/i, "");
  s = s.replace(/^["']|["']$/g, "");
  for (const part of s.split(";")) {
    const item = part.trim();
    if (/^uaa-token=/i.test(item)) return item.slice(item.indexOf("=") + 1).trim();
  }
  if (s.includes("=")) return "";
  return s;
}

export function apiKeyOf(auth) {
  if (!auth) return "";
  const raw = auth.key ?? auth.apiKey ?? auth.access ?? auth.metadata?.apiKey ?? "";
  return normalizeApiKey(raw);
}

export function uaaTokenOf(auth) {
  if (!auth) return "";
  const metadata = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const candidates = [metadata.uaaToken, auth.uaaToken, auth.cookie, metadata.cookie];
  for (const candidate of candidates) {
    const token = normalizeToken(candidate);
    if (token) return token;
  }
  return "";
}

export function keyTokenValid(token) {
  return typeof token === "string" && token.length >= 8;
}
