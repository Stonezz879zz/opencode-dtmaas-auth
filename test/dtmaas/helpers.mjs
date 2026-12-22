import { DtmaasPlugin } from "../../src/vendors/dtmaas/index.mjs";

export const API_BASE = "https://maas-api.antdigital.com/v1";
export const CONSOLE_BASE = "https://maas.antdigital.com";
export const TEST_KEY = "sk-test-key";

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function textResponse(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
}

export function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

export async function makePlugin(fetchImpl, options = {}) {
  return DtmaasPlugin({}, { fetchImpl, ...options });
}

export async function makeLoader(fetchImpl, initialAuth = { type: "api", key: TEST_KEY }, options = {}) {
  const plugin = await makePlugin(fetchImpl, options);
  let auth = initialAuth;
  const getAuth = async () => auth;
  const loader = await plugin.auth.loader(getAuth);
  return {
    plugin,
    loader,
    getAuth,
    setAuth(next) {
      auth = next;
    },
  };
}

export function authWithConsole({
  key = TEST_KEY,
  tenantId = "tenant-001",
  cookie = "sid=abc123; token=def456",
  metadata = {},
} = {}) {
  return {
    type: "api",
    key,
    accountId: tenantId,
    metadata: { tenantId, consoleCookie: cookie, loginMethod: "browser", ...metadata },
  };
}

export const BROWSER_COOKIE_VALUE = "console-session";
export const BROWSER_COOKIE = Object.freeze({
  name: "sid",
  value: BROWSER_COOKIE_VALUE,
  domain: "maas.antdigital.com",
  path: "/",
  httpOnly: true,
});
export const BROWSER_COOKIE_HEADER = `sid=${BROWSER_COOKIE_VALUE}`;

export function fakeBrowserLauncher(cookies = [BROWSER_COOKIE]) {
  const state = { launches: [], closes: 0, alive: true };
  const launcher = async (args) => {
    state.launches.push(args);
    return {
      async cookies() {
        if (!state.alive) return [];
        return typeof cookies === "function" ? cookies(state) : cookies;
      },
      isAlive: () => state.alive,
      async close() {
        state.closes++;
        state.alive = false;
      },
    };
  };
  launcher.state = state;
  return launcher;
}

export function cookiesForHost(consoleBaseURL, headerValues = {}) {
  let hostname = "maas.antdigital.com";
  try {
    hostname = new URL(consoleBaseURL).hostname;
  } catch {}
  return Object.entries(headerValues).map(([name, value]) => ({
    name,
    value,
    domain: hostname,
    path: "/",
    httpOnly: true,
  }));
}

export function modelItem(id, extra = {}) {
  return {
    id,
    object: "model",
    created: 1_765_000_000,
    owned_by: "system",
    ...extra,
  };
}

export function catalogItem(name, extra = {}) {
  return {
    name,
    displayName: name,
    status: "RELEASED",
    contextLength: "128000",
    maxTokens: 16000,
    minDiscountRate: "1",
    tagList: [
      { type: "MODEL_TYPE", key: "TEXT_GENERATE", value: "文本生成" },
      { type: "INPUT_TYPE", key: "TEXT", value: "文本" },
      { type: "OUTPUT_TYPE", key: "TEXT", value: "文本" },
    ],
    supportedParametersDefaultValue: {
      temperature: { enable: true },
      enable_thinking: { enable: false },
    },
    publishedTime: "2026-10-01 10:00:00",
    ...extra,
  };
}
