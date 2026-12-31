// Gateway for InkStone: OpenAI-compatible Chat Completions passthrough.

import { ID, USER_AGENT } from "./constants.mjs";
import { apiKeyOf } from "./auth.mjs";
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

/** Maps OpenAI body and strips reasoning knobs the platform ignores. */
export function mapGatewayBody(bodyText) {
  const shared = mapSharedGatewayBody(bodyText, ID);
  if (typeof shared.body !== "string" || !shared.body.trim().startsWith("{")) return shared;
  let json;
  try {
    json = JSON.parse(shared.body);
  } catch {
    return shared;
  }
  if (!isObject(json)) return shared;
  let changed = shared.changed;
  for (const key of ["reasoning_effort", "reasoning", "thinking", "reasoning_options"]) {
    if (key in json) {
      delete json[key];
      changed = true;
    }
  }
  return { body: changed ? JSON.stringify(json) : shared.body, changed };
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const message = `${payload?.error?.message ?? payload?.message ?? text ?? ""}`.toLowerCase();
  if (/invalid.*api.?key|invalid.*token|unauthorized/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl, refreshApiKey } = {}) {
  let parsed;
  try {
    parsed = await readSharedRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取端砚请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const current = await getAuth().catch(() => null);
  let apiKey = apiKeyOf(current);
  if (!apiKey && typeof refreshApiKey === "function") {
    apiKey = await refreshApiKey(false).catch(() => "");
  }
  if (!apiKey) {
    return jsonError(401, "端砚账号缺少 TokenPlan API Key（模型接口只认 sk-… Key，控制台 Cookie 不能直接调用）。请重新登录，浏览器登录会自动创建一把 Magpie 专用 Key；或在控制台「科研模型 → API Key」创建后用「仅 API Key」方式登录。", { type: "authentication_error", code: "invalid_api_key", signIn: "kept" });
  }
  const options = readOptions();
  let baseURL;
  try {
    baseURL = baseURLOf(current, options);
  } catch (error) {
    return jsonError(500, `端砚配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, { type: "api_error", code: "invalid_base_url" });
  }
  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) return jsonError(400, "无法解析端砚请求地址", { type: "invalid_request_error", code: "invalid_url" });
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
    return jsonError(502, `无法连接端砚上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.ok) return response;
  // Key 被撤销/失效时用控制台 Cookie 轮换一把新 Key 重试一次，避免被当成「登录过期」。
  if (response.status === 401 && typeof refreshApiKey === "function") {
    const renewed = await refreshApiKey(true).catch(() => "");
    if (renewed && renewed !== apiKey) {
      try {
        const retryHeaders = new Headers(headers);
        retryHeaders.set("authorization", `Bearer ${renewed}`);
        const retry = await fetchImpl(targetURL, { method: parsed.method, headers: retryHeaders, ...(body !== undefined ? { body } : {}), signal, redirect: "error" });
        if (retry.ok) return retry;
        response = retry;
      } catch {
        /* 重试失败时沿用首次响应 */
      }
    }
  }
  const { text, json } = await readJsonSafe(response);
  const outHeaders = new Headers(response.headers);
  outHeaders.delete("content-encoding");
  outHeaders.delete("content-length");
  outHeaders.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, json, text);
  if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
}
