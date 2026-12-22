import { BailianPlugin } from "../../src/vendors/bailian/index.mjs";

export const API_BASE = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const CODING_BASE = "https://coding.dashscope.aliyuncs.com/v1";
export const BSS_ENDPOINT = "https://business.aliyuncs.com";
export const TEST_KEY = "sk-test-key-123";
export const TEST_PLAN_KEY = "sk-sp-owkw-oqb-745";
export const TEST_AK_ID = "test-access-key-id";
export const TEST_AK_SECRET = "test-access-key-secret";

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
  return new Response(stream, { headers: { "content-type": "text/event-stream", ...headers } });
}

export function openAIError(status, code, message, type = "invalid_request_error") {
  return jsonResponse({ error: { message, type, param: null, code } }, status);
}

export function dashScopeError(status, code, message) {
  return jsonResponse({ code, message, request_id: "dashscope-req-test" }, status);
}

export function makeAuth({ key = TEST_KEY, metadata = {}, accountId = "bailian-account" } = {}) {
  const apiKeyType = /^sk-sp-/i.test(key) ? "coding_plan" : /^st-/i.test(key) ? "temporary" : "api_key";
  return {
    type: "api",
    key,
    ...(accountId ? { accountId } : {}),
    metadata: {
      loginMethod: "api-key",
      apiKeyType,
      site: "cn",
      region: "beijing",
      ...metadata,
    },
  };
}

export async function makePlugin(fetchImpl, options = {}, input = {}) {
  return BailianPlugin(input, { fetchImpl, ...options });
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
