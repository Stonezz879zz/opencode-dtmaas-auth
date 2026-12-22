// Gateway request forwarding for Alibaba Cloud Bailian: URL pinning, Bearer
// auth injection, minimal request mapping, streaming passthrough and sign-in
// error marking for OpenAI-compatible / DashScope errors.

import { ID, USER_AGENT } from "./constants.mjs";
import { keyOf } from "./auth.mjs";
import { baseURLOf, resolveTargetURL } from "./config.mjs";
import {
  isAuthCode,
  isObject,
  jsonError,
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

/**
 * Minimal, transport-safe request body mapping:
 *  - strips the optional "bailian/" provider prefix from model
 *  - maps OpenAI "developer" messages to "system"
 *  - maps max_completion_tokens to max_tokens when max_tokens is absent
 * Everything else (enable_thinking, thinking_budget, tools, response_format,
 * web_search_options, ...) is forwarded untouched.
 */
export function mapGatewayBody(bodyText) {
  return mapSharedGatewayBody(bodyText, ID);
}

/**
 * X-Magpie-Sign-In classification:
 *  - 401 / InvalidApiKey / invalid_api_key / invalid access token -> expired
 *  - 402, 403, 429, Arrearage, AllocationQuota.FreeTierOnly -> kept
 *  - 400 InvalidParameter / DataInspectionFailed, 404, 5xx -> no marking
 */
export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const parsed = parseErrorPayload(payload, text);
  const code = String(parsed.code ?? "").trim();
  if (isAuthCode(code)) return "expired";
  const message = `${parsed.code} ${parsed.message}`.toLowerCase();
  if (/incorrect api key|invalid api[\s_-]?key|invalid access token|token expired|invalidapikey/.test(message)) {
    return "expired";
  }
  if (status === 402 || status === 403 || status === 429) return "kept";
  const lower = code.toLowerCase();
  if (lower === "arrearage" || lower === "allocationquota.freetieronly") return "kept";
  return "";
}

/**
 * Passes successful responses (including SSE streams) through untouched.
 * Non-2xx responses keep Bailian's status/body but gain X-Magpie-Sign-In and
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
 * loader.fetch implementation. Always reads the current account from getAuth()
 * so a switched account or re-login takes effect on the next request.
 */
export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取阿里云百炼请求：${sanitizeMessage(error?.message ?? error)}`, {
      type: "invalid_request_error",
      code: "invalid_request",
    });
  }

  let current;
  try {
    current = await getAuth();
  } catch (error) {
    return jsonError(500, `无法读取阿里云百炼账号：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "auth_unavailable",
    });
  }

  const apiKey = keyOf(current);
  if (current?.type !== "api" || !apiKey) {
    return jsonError(401, "阿里云百炼账号未配置 API Key，请重新登录。", {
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
    return jsonError(500, `阿里云百炼配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "invalid_base_url",
    });
  }

  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) {
    return jsonError(400, "无法解析阿里云百炼请求地址", {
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
    return jsonError(502, `无法连接阿里云百炼上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }

  return handleResponse(response);
}
