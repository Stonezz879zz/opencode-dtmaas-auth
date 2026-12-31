// Gateway for Qiniu: OpenAI-compatible passthrough with URL pinning, Bearer
// auth injection, body normalization and sign-in classification.

import { ID, USER_AGENT } from "./constants.mjs";
import { keyOf } from "./auth.mjs";
import { baseURLOf, resolveTargetURL } from "./config.mjs";
import { isObject, jsonError, readJsonSafe, sanitizeMessage } from "../../shared/util.mjs";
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

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const message = `${payload?.error?.message ?? payload?.message ?? text ?? ""}`.toLowerCase();
  if (/invalid.*api.?key|invalid.*token|unauthorized/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readSharedRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取七牛云请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const current = await getAuth().catch(() => null);
  const apiKey = keyOf(current);
  if (!current || !apiKey) {
    return jsonError(401, "七牛云账号未配置 API Key，请重新登录。", { type: "authentication_error", code: "invalid_api_key", signIn: "expired" });
  }
  const options = readOptions();
  let baseURL;
  try {
    baseURL = baseURLOf(current, options);
  } catch (error) {
    return jsonError(500, `七牛云配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, { type: "api_error", code: "invalid_base_url" });
  }
  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) return jsonError(400, "无法解析七牛云请求地址", { type: "invalid_request_error", code: "invalid_url" });
  let body = parsed.body;
  if (body) body = mapGatewayBody(body).body;
  const headers = requestHeaders(parsed.request, apiKey);
  if (body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const signal = init?.signal ?? parsed.request.signal;
  let response;
  try {
    response = await fetchImpl(targetURL, { method: parsed.method, headers, ...(body !== undefined ? { body } : {}), signal, redirect: "error" });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接七牛云上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.ok) return response;
  const { text, json } = await readJsonSafe(response);
  const outHeaders = new Headers(response.headers);
  outHeaders.delete("content-encoding");
  outHeaders.delete("content-length");
  outHeaders.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, json, text);
  if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
}

export { isObject };
