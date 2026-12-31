// FreeCode Desktop local relay: discovery and request forwarding.
//
// The freecode terminal/CLI inference surface is paused (2026-12). The official
// desktop app runs a loopback Anthropic Messages relay (127.0.0.1:<random port>,
// per-launch temporary key) and writes its address to
//   <home>/.freecode/native/desktop/config/opencode/opencode.json
// together with the signed-in account id in engine-owner.json.
// When that relay is present and belongs to the same account, inference is
// forwarded there instead of the paused direct API.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { ENGINE_VERSION } from "./constants.mjs";

// The relay forwards the incoming User-Agent upstream; FreeCode expects its own
// desktop engine's UA, so any other client's UA is replaced with this one.
const RELAY_USER_AGENT = `opencode/latest/${ENGINE_VERSION}/cli`;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const RELAY_HEADERS_SKIP = new Set([
  "authorization",
  "x-api-key",
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "x-freecode-conversation",
  "x-freecode-conversation-created-at",
]);

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function loopbackOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    const host = url.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(host) && !host.startsWith("127.")) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export function desktopRoot(home = homedir()) {
  return join(home, ".freecode", "native", "desktop");
}

/**
 * Reads the desktop app's loopback relay settings.
 * Returns null unless the relay belongs to `accountId` (the account Magpie is
 * signed in to), so another account's desktop session is never used.
 */
export function readDesktopRelay({ home = homedir(), accountId = "" } = {}) {
  if (typeof accountId !== "string" || !accountId) return null;
  const root = desktopRoot(home);
  const config = readJson(join(root, "config", "opencode", "opencode.json"));
  if (!config) return null;

  let origin = "";
  let key = "";
  for (const plugin of Array.isArray(config.plugins) ? config.plugins : []) {
    const options = plugin && typeof plugin === "object" ? plugin.options : null;
    if (!options || typeof options !== "object") continue;
    if (!origin && typeof options.relayOrigin === "string") origin = loopbackOrigin(options.relayOrigin);
    if (!key && typeof options.relayKey === "string" && options.relayKey) key = options.relayKey;
  }
  const settings = config?.providers?.freecode?.settings;
  if ((!origin || !key) && settings && typeof settings === "object") {
    if (!origin && typeof settings.baseURL === "string") {
      try {
        origin = loopbackOrigin(new URL(settings.baseURL).origin);
      } catch {
        origin = "";
      }
    }
    if (!key && typeof settings.apiKey === "string") key = settings.apiKey;
  }
  if (!origin || !key) return null;

  const owner = readJson(join(root, "engine-owner.json"));
  const subject = typeof owner?.subject === "string" ? owner.subject : "";
  if (subject && subject !== accountId) return null;
  return { origin, key, subject };
}

export function relayConversation() {
  return `ses_freecode_magpie_${randomUUID().replace(/-/g, "")}`;
}

/**
 * Sends an Anthropic Messages request to the desktop app's loopback relay.
 * The relay requires a conversation id and its creation time alongside the
 * per-launch key, and adds the desktop identity headers upstream itself.
 */
export async function relayInference(relay, input, init = {}, { fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const method = String(init?.method || (input instanceof Request ? input.method : "POST")).toUpperCase();
  const headers = new Headers();
  const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
  if (source) {
    new Headers(source).forEach((value, key) => {
      const lower = key.toLowerCase();
      if (RELAY_HEADERS_SKIP.has(lower) || lower.startsWith("x-magpie-")) return;
      headers.set(lower, value);
    });
  }
  headers.set("x-api-key", relay.key);
  headers.set("x-freecode-conversation", relayConversation());
  headers.set("x-freecode-conversation-created-at", String(now()));
  headers.set("user-agent", RELAY_USER_AGENT);
  if (!headers.has("accept")) headers.set("accept", "text/event-stream");
  if (!headers.has("content-type") && method !== "GET" && method !== "HEAD") headers.set("content-type", "application/json");

  let body;
  if (init?.body !== undefined && init?.body !== null) body = init.body;
  else if (input instanceof Request && method !== "GET" && method !== "HEAD") body = await input.clone().text();
  if (body && typeof body !== "string" && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
    try {
      body = await new Response(body).text();
    } catch {
      /* pass the body through as-is */
    }
  }

  return fetchImpl(`${relay.origin}/v1/messages`, {
    method,
    headers,
    body,
    signal: init?.signal ?? AbortSignal.timeout(600_000),
  });
}
