// Gateway for PhanthyCode 一体化: Anthropic Messages / OpenAI chat through
// code.phanthy.com with the official phanthy-codeo persona headers (no
// Ed25519 proof path; persona B) and account-level ban/403 classification.

import { CODEO_VERSION, ID } from "./constants.mjs";
import { accessOf, codeoInferenceHeaders, refreshOf } from "./auth.mjs";
import { baseOf } from "./config.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest, stripModelPrefix } from "../../shared/gateway.mjs";

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const message = `${payload?.message ?? payload?.error?.message ?? text ?? ""}`.toLowerCase();
  if (/invalid.*token|unauthori[sz]ed/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export function banOf(payload, text = "") {
  const message = `${payload?.message ?? payload?.error?.message ?? payload?.error?.code ?? text ?? ""}`;
  if (/disabled_account|account_frozen|账号.*(?:封禁|冻结|停用)|account.*(?:suspended|banned|frozen)/i.test(message)) {
    return message.slice(0, 300);
  }
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, refreshAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 PhanthyCode 请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  let auth = await getAuth().catch(() => null);
  let access = accessOf(auth);
  if (!auth || !access) {
    return jsonError(401, "PhanthyCode 未登录，请先完成登录。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });
  }
  const options = readOptions();
  const base = baseOf(auth, options);
  const parsedURL = new URL(parsed.request.url, `${base}/`);
  const isChat = /\/chat\/completions\/?$/.test(parsedURL.pathname);
  const targetPath = isChat ? "/v1/chat/completions" : "/v1/messages";
  const targetURL = `${base.replace(/\/+$/, "")}${targetPath}`;
  let body = parsed.body;
  if (body) body = mapGatewayBody(body, ID).body;
  let json = null;
  try {
    if (body) json = JSON.parse(body);
  } catch {
    json = null;
  }
  if (isObject(json) && typeof json.model === "string") {
    json.model = stripModelPrefix(json.model, ID);
    body = JSON.stringify(json);
  }
  if (isObject(json) && json.stream === undefined && !isChat) {
    // Anthropic messages: keep stream as requested (default non-stream)
  }
  const sessionHeader =
    parsed.request.headers.get("x-phanthy-session") ||
    parsed.request.headers.get("x-magpie-session") ||
    parsed.request.headers.get("x-session-affinity") ||
    parsed.request.headers.get("x-session-id") ||
    `magpie-${auth.accountId || "phanthy"}`;
  const requestId = parsed.request.headers.get("x-phanthy-request") || undefined;
  const send = async (token) => {
    const headers = codeoInferenceHeaders({ access: token, sessionId: sessionHeader, requestId, deviceVersion: CODEO_VERSION });
    if (parsed.request.headers.get("anthropic-beta")) headers["anthropic-beta"] = parsed.request.headers.get("anthropic-beta");
    if (isObject(json) && json.stream === true) headers.accept = "text/event-stream";
    else if (isObject(json)) headers.accept = "application/json";
    return fetchImpl(targetURL, {
      method: parsed.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: init?.signal ?? parsed.request.signal,
      redirect: "error",
    });
  };
  let response;
  try {
    response = await send(access);
  } catch (error) {
    if (init?.signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 PhanthyCode 上游：${sanitizeMessage(error?.message ?? error, [access])}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.status === 401 && refreshOf(auth) && typeof refreshAuth === "function") {
    try {
      auth = await refreshAuth(auth);
      access = accessOf(auth);
      response = await send(access);
    } catch {
      /* keep original 401 */
    }
  }
  if (response.ok) return response;
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const banned = banOf(payload, text);
  if (banned) {
    const out = jsonError(403, `PhanthyCode 账号疑似被封禁或停用：${banned}`, {
      type: "permission_error",
      code: "account_banned",
      signIn: "kept",
    });
    return out;
  }
  if (response.status === 403 && /request_not_authorized/i.test(text)) {
    return jsonError(403, "PhanthyCode 要求设备签名换票（request_not_authorized）：当前实现未启用 Ed25519 设备证明路径，请检查账号登录态或使用官方客户端。", {
      type: "permission_error",
      code: "request_not_authorized",
      signIn: "kept",
    });
  }
  const outHeaders = new Headers(response.headers);
  outHeaders.delete("content-encoding");
  outHeaders.delete("content-length");
  outHeaders.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, payload, text);
  if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
}
