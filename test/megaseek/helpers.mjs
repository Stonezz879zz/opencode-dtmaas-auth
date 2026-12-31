import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MegaseekPlugin } from "../../src/vendors/megaseek/index.mjs";

export const API_BASE = "https://api.megaseek.dev/v1";
export const TEST_KEY = "msk-test-key-123456";
export const TEST_KEY_2 = "ms-live-second-key-abcdef";

// One temp root per test process, removed on exit; each call gets its own ledger file.
let rootDir = "";
let stateSeq = 0;

export function tempStateFile() {
  rootDir ||= mkdtempSync(join(tmpdir(), "megaseek-test-"));
  stateSeq += 1;
  return join(rootDir, `megaseek-usage-${stateSeq}.json`);
}

process.on("exit", () => {
  if (!rootDir) return;
  try {
    rmSync(rootDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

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

export function openAIError(status, code, message, type = "invalid_request_error") {
  return jsonResponse({ error: { message, type, param: null, code } }, status);
}

export function makeAuth({ key = TEST_KEY, accountId = "megaseek-account", metadata = {} } = {}) {
  return {
    type: "api",
    key,
    ...(accountId ? { accountId } : {}),
    metadata: { loginMethod: "api-key", ...metadata },
  };
}

export async function makePlugin(fetchImpl, options = {}, input = {}) {
  const stateFile = options.stateFile ?? tempStateFile();
  return MegaseekPlugin(input, { fetchImpl, ...options, stateFile });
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
