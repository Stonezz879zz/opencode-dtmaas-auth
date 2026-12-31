// Gateway forwarding for MegaSeek: URL pinning, Bearer auth injection,
// minimal request mapping, streaming passthrough, quota recording and a
// reset-aware Retry-After for the 429 that means the day's allowance is spent.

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
import { resetInstant } from "./quota.mjs";
import { usageOfResponse } from "./ledger.mjs";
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
 *  - 401 / auth codes / auth-looking messages -> expired
 *  - 402, 403, 429 -> kept
 *  - 400 invalid_request, 404, 5xx -> no marking
 */
export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const parsed = parseErrorPayload(payload, text);
  const code = String(parsed.code ?? "").trim();
  if (isAuthCode(code)) return "expired";
  const message = `${parsed.code} ${parsed.message}`.toLowerCase();
  if (
    /incorrect api key|invalid[\s_-]?api[\s_-]?key|api key (?:is )?(?:invalid|expired|revoked)|invalid token|token expired|unauthorized/.test(
      message,
    )
  ) {
    return "expired";
  }
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

/**
 * Passes successful responses (including SSE streams) through untouched.
 * Non-2xx responses keep MegaSeek's status/body but gain X-Magpie-Sign-In
 * and lose stale encoding/length headers after the error body was buffered.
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
 * The daily allowance is a hard stop until 00:00 UTC, and MegaSeek's
 * insufficient_quota 429 carries no Retry-After (the reset rides in
 * x-quota-reset as Unix seconds). Derive one so Magpie benches this account
 * until the reset and rotates to the next, instead of retrying on a default
 * guess. The other 429, rate_limit_error (10 RPM / concurrency), already
 * carries a short Retry-After and is passed through untouched.
 */
async function rewriteSpentAllowance(response, now = Date.now()) {
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  const error = isObject(payload?.error) ? payload.error : isObject(payload) ? payload : null;
  const spent = error?.type === "insufficient_quota" || error?.code === "insufficient_quota";
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  if (spent && !headers.get("retry-after")) {
    const until = resetInstant(headers.get("x-quota-reset"), now).getTime();
    headers.set("retry-after", String(Math.max(1, Math.ceil((until - now) / 1000))));
  }
  return new Response(text, { status: response.status, statusText: response.statusText, headers });
}

/**
 * loader.fetch implementation. Always reads the current account from
 * getAuth() so a switched account or re-login takes effect on the next
 * request. Every response feeds the local quota ledger (`remember`).
 */
export async function gatewayFetch(
  input,
  init = {},
  { getAuth, readOptions, fetchImpl, remember, now } = {},
) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 MegaSeek 请求：${sanitizeMessage(error?.message ?? error)}`, {
      type: "invalid_request_error",
      code: "invalid_request",
    });
  }

  let current;
  try {
    current = await getAuth();
  } catch (error) {
    return jsonError(500, `无法读取 MegaSeek 账号：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "auth_unavailable",
    });
  }

  const apiKey = keyOf(current);
  if (current?.type !== "api" || !apiKey) {
    return jsonError(401, "MegaSeek 账号未配置 API Key，请重新登录。", {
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
    return jsonError(500, `MegaSeek 配置错误：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "invalid_base_url",
    });
  }

  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) {
    return jsonError(400, "无法解析 MegaSeek 请求地址", {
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
    return jsonError(502, `无法连接 MegaSeek 上游：${sanitizeMessage(error?.message ?? error, [apiKey])}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }

  // Every response refreshes this account's quota window, so usage and
  // routing track spend in real time rather than waiting for a poll.
  remember?.(apiKey, response.headers);

  if (response.ok) {
    // The response body's usage.total_tokens completes the header snapshot
    // (which lags this request) and is the whole count when a response has
    // no quota headers at all. Read from a clone so the reply is never held up.
    usageOfResponse(response)
      .then((total) => {
        if (total !== null) remember?.(apiKey, response.headers, total);
      })
      .catch(() => {});
  }

  if (response.status === 429) {
    response = await rewriteSpentAllowance(response, (now ?? Date.now)());
  }

  return handleResponse(response);
}
