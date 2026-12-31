// Gateway forwarding for SenseNova: URL pinning, Bearer auth injection,
// minimal request mapping, streaming passthrough and sign-in classification.

import { ID, USER_AGENT } from "./constants.mjs";
import { keyOf } from "./auth.mjs";
import { baseURLOf, resolveTargetURL } from "./config.mjs";
import {
  isObject,
  jsonError,
  readJsonSafe,
  sanitizeMessage,
} from "../../shared/util.mjs";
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

export function parseErrorPayload(payload, text = "") {
  const root = isObject(payload) ? payload : null;
  const error = isObject(root?.error) ? root.error : root;
  const code = String(error?.code ?? root?.code ?? "").trim();
  const message = String(error?.message ?? error?.msg ?? root?.message ?? text ?? "").trim();
  const type = String(error?.type ?? root?.type ?? "").trim();
  return { code, message, type };
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const parsed = parseErrorPayload(payload, text);
  const combined = `${parsed.code} ${parsed.message}`.toLowerCase();
  if (/invalid[\s_-]?api[\s_-]?key|api key (?:is )?(?:invalid|expired|revoked)|unauthorized|token expired/.test(combined)) {
    return "expired";
  }
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function handleResponse(response) {
  if (response.ok) return response;
  const { text, json } = await readJsonSafe(response);
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, json, text);
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  return new Response(text, { status: response.status, statusText: response.statusText, headers });
}

export async function gapFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readSharedRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 SenseNova 请求：${sanitizeMessage(error?.message ?? error)}`, {
      type: "invalid_request_error",
      code: "invalid_request",
    });
  }
  let current;
  try {
    current = await getAuth();
  } catch (error) {
    return jsonError(500, `无法读取 SenseNova 账号：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "auth_unavailable",
    });
  }
  const apiKey = keyOf(current);
  if (!apiKey) {
    return jsonError(401, "SenseNova 账号未配置 API Key，请重新登录。", {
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
    return jsonError(500, `SenseNova 配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "invalid_base_url",
    });
  }
  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) {
    return jsonError(400, "无法解析 SenseNova 请求地址", { type: "invalid_request_error", code: "invalid_url" });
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
    return jsonError(502, `无法连接 SenseNova 上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }
  return handleResponse(response);
}
