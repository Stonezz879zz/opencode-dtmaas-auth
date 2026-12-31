// BosAgent gateway: forwards OpenAI-shaped requests to the official channel
// at https://bos-agent-api.bosagent.cn/official/v1/... with a BOS-AUTH-V2
// signed envelope on every request (see auth.mjs).

import { randomUUID } from "node:crypto";

import { AUTH_SCHEME } from "./constants.mjs";
import { credentialOf, parseCredentialInput, signRequest } from "./auth.mjs";
import { resolveTargetURL } from "../../shared/url.mjs";
import { jsonError, readJsonSafe, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest } from "../../shared/gateway.mjs";

export const PROVIDER_ID = "bosagent";

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const code = String(payload?.error?.code ?? payload?.code ?? payload?.error?.type ?? "").toLowerCase();
  if (/invalid.*key|unauthorized|token expired|signature/.test(`${code} ${payload?.error?.message ?? ""}`.toLowerCase())) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export function signedIn(auth) {
  return Boolean(credentialOf(auth) || parseCredentialInput(auth?.metadata?.credential ?? ""));
}

export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl, now } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 BosAgent 请求：${sanitizeMessage(error?.message ?? error)}`, {
      type: "invalid_request_error",
      code: "invalid_request",
    });
  }
  const auth = await getAuth().catch(() => null);
  const credential = credentialOf(auth);
  if (!credential) {
    return jsonError(401, "BosAgent 尚未登录（需要 userId / deviceId / privateKey 凭据）。", {
      type: "authentication_error",
      code: "invalid_token",
      signIn: "expired",
    });
  }
  const options = readOptions();
  const baseURL = options.baseURL;
  const incoming = parsed.request.url;
  const targetURL = resolveTargetURL(incoming, baseURL, { extraPrefixes: ["/official/v1"] });
  if (!targetURL) {
    return jsonError(400, "无法解析 BosAgent 请求地址", { type: "invalid_request_error", code: "invalid_url" });
  }
  // The official channel mounts its OpenAI-compatible surface under
  // /official/v1; clients send the bare /chat/completions path.
  const urlObject = new URL(targetURL);
  if (!urlObject.pathname.startsWith("/official/v1")) {
    urlObject.pathname = `/official/v1${urlObject.pathname.replace(/\/+$/, "") || "/chat/completions"}`;
    urlObject.hash = "";
  }
  const finalTargetURL = urlObject.href;
  let body = parsed.body || "";
  if (body) body = mapGatewayBody(body, PROVIDER_ID).body;
  let json;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "BosAgent 请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  if (json.model && typeof json.model === "string") json.model = json.model.replace(/^bosagent\//, "");
  const requestBody = parsed.method === "GET" || parsed.method === "HEAD" ? "" : JSON.stringify(json);
  const target = `${urlObject.pathname}${urlObject.search || ""}`;
  const signedHeaders = signRequest(credential, {
    method: parsed.method,
    target,
    body: requestBody,
    timestamp: now ? Math.floor(Number(now()) / 1000) : undefined,
  });
  const headers = new Headers(signedHeaders);
  headers.set("content-type", "application/json");
  headers.set("accept", "text/event-stream, application/json");
  headers.set("x-magpie-provider", PROVIDER_ID);
  // The official chat completions endpoint rejects requests without a
  // per-request Idempotency-Key (400 IDEMPOTENCY_KEY_REQUIRED).
  if (parsed.method === "POST") {
    headers.set("idempotency-key", randomUUID());
  }
  const signal = init?.signal ?? parsed.request.signal;
  let response;
  try {
    response = await fetchImpl(finalTargetURL, {
      method: parsed.method,
      headers,
      ...(parsed.method === "GET" || parsed.method === "HEAD" ? {} : { body: requestBody }),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 BosAgent 上游：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }
  if (!response.ok) {
    const { text, json: errorJson } = await readJsonSafe(response);
    const outHeaders = new Headers(response.headers);
    outHeaders.delete("content-encoding");
    outHeaders.delete("content-length");
    outHeaders.delete("transfer-encoding");
    const signIn = classifySignIn(response.status, errorJson, text);
    if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
    return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
  }
  const contentType = response.headers.get("content-type") || "";
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: { "content-type": contentType || "application/json" },
  });
}

export { AUTH_SCHEME };