// Gateway forwarding for Sybil: URL pinning, Bearer auth injection, minimal
// request mapping, streaming passthrough and OpenRouter-shaped error
// classification.

import { ID, USER_AGENT } from "./constants.mjs";
import { keyOf } from "./auth.mjs";
import { baseURLOf, resolveTargetURL } from "./config.mjs";
import {
  isObject,
  jsonError,
  looksLikeAuthFailure,
  parseErrorPayload,
  readJsonSafe,
  sanitizeMessage,
} from "./http.mjs";
import {
  mapGatewayBody as mapSharedGatewayBody,
  readRequest as readSharedRequest,
  requestHeaders as sharedRequestHeaders,
  stripModelPrefix as stripSharedModelPrefix,
} from "../../shared/gateway.mjs";

export function requestHeaders(request, apiKey) {
  return sharedRequestHeaders(request, apiKey, USER_AGENT);
}

export function stripModelPrefix(model) {
  return stripSharedModelPrefix(model, ID);
}

export function mapGatewayBody(bodyText) {
  return mapSharedGatewayBody(bodyText, ID);
}

/**
 * X-Magpie-Sign-In classification:
 *  - 401 / invalid_api_key / authentication errors -> expired
 *  - 402 (insufficient_balance, allowance_exhausted), 403 (billing_hold),
 *    429 (rate limits, plan_weekly_limit, ...) -> kept
 *  - 400 invalid_request, 404, 405, 413, 5xx -> no marking
 */
export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const parsed = parseErrorPayload(payload, text);
  if (looksLikeAuthFailure(status, parsed.code, parsed.message, parsed)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

/**
 * Passes successful responses (including SSE streams) through untouched.
 * Non-2xx responses keep Sybil's status/body but gain X-Magpie-Sign-In and
 * lose stale encoding/length headers after the error body was buffered.
 */
export async function handleResponse(response) {
  if (response.ok) return response;

  const { text, json } = await readJsonSafe(response);
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, json, text);
  if (signIn) headers.set("x-magpie-sign-in", signIn);

  return new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function readRequest(input, init) {
  return readSharedRequest(input, init);
}

/**
 * loader.fetch implementation. Always reads the current account from
 * getAuth() so a switched account or re-login takes effect on the next
 * request. Requests are pinned to the configured Sybil base URL and the
 * caller's credentials/cookies/origin headers are stripped.
 */
export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 Sybil 请求：${sanitizeMessage(error?.message ?? error)}`, {
      type: "invalid_request_error",
      code: "invalid_request",
    });
  }

  let current;
  try {
    current = await getAuth();
  } catch (error) {
    return jsonError(500, `无法读取 Sybil 账号：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "auth_unavailable",
    });
  }

  const apiKey = keyOf(current);
  if (current?.type !== "api" || !apiKey) {
    return jsonError(401, "Sybil 账号未配置 API Key，请重新登录。", {
      type: "authentication_error",
      code: "invalid_api_key",
      signIn: "expired",
    });
  }

  const options = readOptions();
  let baseURL;
  try {
    baseURL = baseURLOf(current, options);
  } catch (error) {
    return jsonError(500, `Sybil 配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "invalid_base_url",
    });
  }

  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) {
    return jsonError(400, "无法解析 Sybil 请求地址", {
      type: "invalid_request_error",
      code: "invalid_url",
    });
  }

  let body = parsed.body;
  if (body) body = mapGatewayBody(body).body;

  const headers = requestHeaders(parsed.request, apiKey);
  if (body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (!headers.has("accept")) headers.set("accept", "application/json");

  const signal = init?.signal ?? parsed.request.signal;
  let response;
  try {
    response = await fetchImpl(targetURL, {
      method: parsed.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 Sybil 上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }

  return handleResponse(response);
}
