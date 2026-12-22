// Small dependency-free helpers shared by every vendor plugin in this package.

const MAX_ERROR_LENGTH = 420;

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function toNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/,/g, "");
    if (trimmed && Number.isFinite(Number(trimmed))) return Number(trimmed);
  }
  return undefined;
}

export function sanitizeMessage(value, secrets = [], maxLength = MAX_ERROR_LENGTH) {
  let text = value === null || value === undefined ? "" : String(value);
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    text = text.split(secret).join("[redacted]");
  }
  text = text.replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, "sk-[redacted]");
  text = text.replace(/\bAKID[A-Za-z0-9]{12,}\b/g, "AKID[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  if (maxLength > 0 && text.length > maxLength) text = `${text.slice(0, maxLength - 1)}…`;
  return text;
}

export function firstDefined(raw, names) {
  for (const name of names) {
    if (raw && raw[name] !== undefined) return raw[name];
  }
  return undefined;
}

export function requestSignal(signal, timeoutMs) {
  if (!timeoutMs || !(timeoutMs > 0)) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  return timeout;
}

export function jsonError(status, message, { type = "api_error", code = "", signIn = "" } = {}) {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  return new Response(
    JSON.stringify({
      error: {
        message,
        type,
        param: null,
        code: code || type,
      },
    }),
    { status, headers },
  );
}

export async function readJsonSafe(response) {
  let text = "";
  try {
    text = await response.text();
  } catch {
    return { text: "", json: null };
  }
  let json = null;
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { text, json };
}
