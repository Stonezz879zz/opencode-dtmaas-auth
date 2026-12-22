// Gateway helpers shared by vendor plugins: header hygiene, request-body
// mapping and request reading. Vendors keep their own URL pinning, auth
// injection, error classification and sign-in marking.

import { isObject } from "./util.mjs";

export const STRIP_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "proxy-authorization",
  "host",
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
  "cookie",
  "origin",
  "referer",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "forwarded",
]);

export function requestHeaders(request, apiKey, userAgent) {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (STRIP_HEADERS.has(lower) || lower.startsWith("x-magpie-")) headers.delete(name);
  }
  headers.set("authorization", `Bearer ${apiKey}`);
  if (!headers.has("user-agent")) headers.set("user-agent", userAgent);
  return headers;
}

export function stripModelPrefix(model, providerId) {
  if (typeof model !== "string") return model;
  const trimmed = model.trim();
  if (!trimmed) return trimmed;
  const prefix = `${providerId}/`;
  if (!trimmed.startsWith(prefix)) return trimmed;
  const bare = trimmed.slice(prefix.length);
  return bare || trimmed;
}

/**
 * Minimal, transport-safe request body mapping shared by vendors:
 *  - strips the optional "<provider>/" prefix from model
 *  - maps OpenAI "developer" messages to "system"
 *  - maps max_completion_tokens to max_tokens when max_tokens is absent
 * Everything else is forwarded untouched.
 */
export function mapGatewayBody(bodyText, providerId) {
  if (typeof bodyText !== "string" || !bodyText.trim()) return { body: bodyText, changed: false };
  if (!bodyText.trimStart().startsWith("{")) return { body: bodyText, changed: false };

  let json;
  try {
    json = JSON.parse(bodyText);
  } catch {
    return { body: bodyText, changed: false };
  }
  if (!isObject(json)) return { body: bodyText, changed: false };

  let changed = false;

  if (typeof json.model === "string") {
    const next = stripModelPrefix(json.model, providerId);
    if (next !== json.model) {
      json.model = next;
      changed = true;
    }
  }

  if (Array.isArray(json.messages)) {
    let messagesChanged = false;
    const messages = json.messages.map((message) => {
      if (!isObject(message) || message.role !== "developer") return message;
      messagesChanged = true;
      return { ...message, role: "system" };
    });
    if (messagesChanged) {
      json.messages = messages;
      changed = true;
    }
  }

  if ("max_completion_tokens" in json) {
    if (!("max_tokens" in json) && json.max_completion_tokens !== undefined) {
      json.max_tokens = json.max_completion_tokens;
    }
    delete json.max_completion_tokens;
    changed = true;
  }

  return { body: changed ? JSON.stringify(json) : bodyText, changed };
}

export async function readRequest(input, init) {
  const request = new Request(input, init);
  const method = request.method.toUpperCase();
  let body;
  if (method !== "GET" && method !== "HEAD") {
    body = await request.clone().text();
  }
  return { request, method, body };
}
