import { TokenhubPlugin } from "../../src/vendors/tokenhub/index.mjs";

export const API_BASE = "https://tokenhub.tencentmaas.com/v1";
export const PLAN_BASE = "https://tokenhub.tencentmaas.com/plan/v3";
export const CLOUD_ENDPOINT = "https://tokenhub.tencentcloudapi.com";
export const TEST_KEY = "sk-test-key-123";
export const TEST_PLAN_KEY = "sk-tp-lsxa-joc-944";
export const FUTURE = 4_102_444_800; // 2100-01-01T00:00:00Z (seconds)

export const TEST_OAUTH = Object.freeze({
  openId: "oid-test-123",
  accessToken: "oauth-access-token-123456",
  refreshToken: "oauth-refresh-token-123456",
  expiresAt: FUTURE,
});

export const TEST_CLOUD = Object.freeze({
  secretId: "AKIDtesttempcredential000001",
  secretKey: "temp-secret-key-123456",
  token: "temp-session-token-123456",
  expiresAt: FUTURE,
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
  return new Response(stream, { headers: { "content-type": "text/event-stream", ...headers } });
}

export function tokenhubError(status, code, message, extra = {}) {
  return jsonResponse(
    {
      error: {
        type: status === 401 ? "authentication_error" : "api_error",
        code: String(code),
        message,
        message_zh: extra.message_zh ?? message,
        source: "gateway",
        request_id: "req-test",
      },
    },
    status,
  );
}

export function cloudEnvelope(result = {}) {
  return { Response: { ...result, RequestId: "cloud-request-id" } };
}

export function cloudError(code, message = "error") {
  return { Response: { Error: { Code: code, Message: message }, RequestId: "cloud-request-id" } };
}

export function makeAuth({
  key = TEST_KEY,
  accountId = "100012345678",
  metadata = {},
  apiKeyType,
} = {}) {
  const type = apiKeyType ?? (/^sk-tp-/i.test(key) ? "personal_plan" : "api_key");
  return {
    type: "api",
    key,
    accountId,
    metadata: {
      loginMethod: "browser",
      site: "cn",
      region: "gz",
      uin: "100012345678",
      appId: "1250000000",
      oauth: { ...TEST_OAUTH },
      cloud: { ...TEST_CLOUD },
      ...(type === "api_key" ? { apiKeyId: "key-magpie-001", apiKeyName: "magpie-key" } : {}),
      apiKeyType: type,
      ...metadata,
    },
  };
}

export async function makePlugin(fetchImpl, options = {}, input = {}) {
  return TokenhubPlugin(input, { fetchImpl, ...options });
}

export async function makeLoader(
  fetchImpl,
  initialAuth = makeAuth(),
  options = {},
  input = {},
) {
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
