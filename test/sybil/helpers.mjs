import { SybilPlugin } from "../../src/vendors/sybil/index.mjs";

export const API_BASE = "https://api.hub.sybil.com/v1";
export const CONSOLE_ORIGIN = "https://sybil.com";
export const TEST_KEY = "sybil-test-key-abc123";
export const TEST_KEY_2 = "sybil-test-key-xyz789";
export const TEST_COOKIE = "sybil_session=session-abc; __Host-sybil=host-value";

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function sseResponse(chunks, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", ...headers },
  });
}

export function openRouterError(status, reason, message, errorType = "rate_limit_exceeded", code = status) {
  return jsonResponse(
    {
      error: {
        code,
        message,
        type: "invalid_request_error",
        param: null,
        metadata: { error_type: errorType, reason },
      },
    },
    status,
  );
}

export function makeAuth({ key = TEST_KEY, accountId = "sybil-account-1", metadata = {} } = {}) {
  return {
    type: "api",
    key,
    ...(accountId ? { accountId } : {}),
    metadata: { loginMethod: "api-key", ...metadata },
  };
}

export async function makePlugin(fetchImpl, options = {}, input = {}) {
  return SybilPlugin(input, { fetchImpl, ...options });
}

export async function makeLoader(fetchImpl, initialAuth = makeAuth(), options = {}, input = {}) {
  const plugin = await makePlugin(fetchImpl, options, input);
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
