// Gateway forwarding for SCNet (OpenAI-compatible Chat Completions): URL
// pinning, Bearer auth injection, body normalization, quota mapping and
// sign-in classification.

import { ID, USER_AGENT } from "./constants.mjs";
import { cookiesOf, keyOf } from "./auth.mjs";
import { baseURLOf, resolveTargetURL } from "./config.mjs";
import { isObject, jsonError, readJsonSafe, sanitizeMessage } from "../../shared/util.mjs";
import {
  mapGatewayBody as mapSharedGatewayBody,
  readRequest as readSharedRequest,
  requestHeaders as sharedRequestHeaders,
  stripModelPrefix as stripSharedModelPrefix,
} from "../../shared/gateway.mjs";

const EMPTY_QUOTA_CODE_VALUE = "SCNET_FREE_CREDIT_EMPTY";
const QUOTA_CODES = new Set(["QUOTA", "ACCOUNT_QUOTA", "QUOTA_EXCEEDED", "ACCOUNT_QUOTA_EXCEEDED"]);
const QUOTA_MESSAGE = /insufficient balance|quota exceeded|out of credit|payment required|arrears|余额不足|欠费|免费额度已用尽|额度不足|无可用额度/i;

export function requestHeaders(request, apiKey) {
  return sharedRequestHeaders(request, apiKey, USER_AGENT);
}

export function stripModelPrefix(model) {
  return stripSharedModelPrefix(model, ID);
}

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
  if (json.reasoning_effort === "off") {
    json.reasoning_effort = "none";
    changed = true;
  }
  const cleaned = { ...json };
  delete cleaned.max_completion_tokens;
  return { body: changed ? JSON.stringify(cleaned) : shared.body, changed };
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) {
    const error = isObject(payload?.error) ? payload.error : isObject(payload) ? payload : {};
    const message = `${error.message ?? payload?.message ?? text ?? ""}`;
    // "Authorization格式错误" 是请求头缺失/格式不对（插件宿主重启、代理等），不是令牌被服务端拒绝。
    if (/Authorization格式错误|格式错误/i.test(message)) return "kept";
    return "expired";
  }
  const error = isObject(payload?.error) ? payload.error : isObject(payload) ? payload : {};
  const code = String(error.code ?? payload?.code ?? "").toUpperCase();
  const message = `${code} ${error.message ?? payload?.message ?? text ?? ""}`.toLowerCase();
  if (code === "401" || code === "1015" || /invalid.?token|unauthorized|登录.*(?:失效|过期)/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export function isQuotaFailure(error, status) {
  if (!isObject(error)) return status === 402;
  if (QUOTA_CODES.has(String(error.code ?? "").toUpperCase())) return true;
  if (status === 402 || error.status === 402) return true;
  return QUOTA_MESSAGE.test(String(error.message ?? ""));
}

/**
 * loader.fetch implementation: reads the account's activity API key on every
 * request, pins the target to the SCNet gateway, maps 402/quota failures to
 * 429 insufficient_quota so Magpie rotates accounts, and passes successful
 * responses (including SSE streams) through untouched.
 */
export function createScnetFetch({ getAuth, readOptions, fetchImpl } = {}) {
  return async function scnetFetch(input, init = {}) {
    let parsed;
    try {
      parsed = await readSharedRequest(input, init);
    } catch (error) {
      return jsonError(400, `无法读取 SCNet 请求：${sanitizeMessage(error?.message ?? error)}`, {
        type: "invalid_request_error",
        code: "invalid_request",
      });
    }
    let auth;
    try {
      auth = await getAuth();
    } catch (error) {
      return jsonError(500, `无法读取 SCNet 账号：${sanitizeMessage(error?.message ?? error)}`, {
        type: "api_error",
        code: "auth_unavailable",
      });
    }
    const apiKey = keyOf(auth);
    if (!apiKey) {
      return jsonError(401, "SCNet 账号未配置模型服务 API Key，请重新登录。", {
        type: "authentication_error",
        code: "invalid_api_key",
        signIn: cookiesOf(auth) ? "kept" : "expired",
      });
    }
    const options = readOptions();
    let baseURL;
    try {
      baseURL = baseURLOf(auth, options);
    } catch (error) {
      return jsonError(500, `SCNet 配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
        type: "api_error",
        code: "invalid_base_url",
      });
    }
    const targetURL = resolveTargetURL(parsed.request.url, baseURL);
    if (!targetURL) {
      return jsonError(400, "无法解析 SCNet 请求地址", { type: "invalid_request_error", code: "invalid_url" });
    }
    let body = parsed.body;
    if (body) body = mapGatewayBody(body).body;
    const headers = requestHeaders(parsed.request, apiKey);
    headers.delete("x-magpie-effort");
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
      return jsonError(502, `无法连接 SCNet 上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
        type: "api_error",
        code: "upstream_unreachable",
      });
    }
    if (response.ok) return response;

    const { text, json } = await readJsonSafe(response);
    const err = isObject(json?.error) ? json.error : isObject(json) ? json : {};
    if (response.status !== 401 && isQuotaFailure({ ...err, status: response.status }, response.status)) {
      const out = jsonError(429, "超算互联网：该模型没有可用额度（免费额度包未覆盖它或已用尽）。可在 Magpie 用量页签到领取每日礼包，或到 SCNet 控制台充值。", {
        type: "insufficient_quota",
        code: EMPTY_QUOTA_CODE_VALUE,
        signIn: "kept",
      });
      out.headers.set("x-magpie-sign-in", "kept");
      return out;
    }
    const headers2 = new Headers(response.headers);
    headers2.delete("content-encoding");
    headers2.delete("content-length");
    headers2.delete("transfer-encoding");
    let signIn = classifySignIn(response.status, json, text);
    // 带网页会话的账号由 usage/checkin 负责续期并判断是否真的过期；单次 401（例如活动 API Key 刚被轮换）
    // 不应直接把账号标记为退出登录。
    if (signIn === "expired" && cookiesOf(auth)) signIn = "kept";
    if (signIn) headers2.set("x-magpie-sign-in", signIn);
    return new Response(text, { status: response.status, statusText: response.statusText, headers: headers2 });
  };
}
