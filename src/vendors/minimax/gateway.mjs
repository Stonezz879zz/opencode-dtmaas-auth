// Gateway for MiniMax Code: Anthropic Messages passthrough with MiniMax
// Code's client headers, session id, Bearer access token and 401 renewal.

import { PLACEHOLDER_KEY } from "./constants.mjs";
import { accessOf, refreshOf } from "./auth.mjs";
import { resolveTargetURL } from "./config.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { readRequest, stripModelPrefix } from "../../shared/gateway.mjs";

function errorResponse(status, message, code = "", signIn = "") {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  return new Response(JSON.stringify({ error: { message, type: "api_error", code: code || "api_error" } }), { status, headers });
}

export function mavisHeaders(auth, site, incoming, sessionId) {
  const tz = -new Date().getTimezoneOffset() * 60;
  return {
    "content-type": "application/json",
    authorization: `Bearer ${accessOf(auth)}`,
    "x-api-key": PLACEHOLDER_KEY,
    "user-agent": "MiniMaxAgent",
    "x-mavis-agent-id": "main",
    "x-mavis-timezone-offset": String(tz),
    "x-mavis-session-id": sessionId,
    "accept-encoding": "identity",
    accept: incoming?.get?.("accept") || "application/json",
  };
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const message = `${payload?.error?.message ?? payload?.message ?? payload?.base_resp?.status_msg ?? text ?? ""}`.toLowerCase();
  if (/invalid.*token|unauthori[sz]ed|signed out/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export function createMiniMaxFetch({ site, getAuth, refreshAuth, fetchImpl, readOptions }) {
  return async function minimaxFetch(input, init = {}) {
    let parsed;
    try {
      parsed = await readRequest(input, init);
    } catch (error) {
      return errorResponse(400, `无法读取 ${site.name} 请求：${sanitizeMessage(error?.message ?? error)}`, "invalid_request");
    }
    let auth = await getAuth().catch(() => null);
    if (!auth || !accessOf(auth)) {
      return errorResponse(401, `${site.name} 未登录，请先完成登录。`, "invalid_token", "expired");
    }
    const options = readOptions();
    const baseURL = `${site.llm.replace(/\/+$/, "")}/mavis/api/v1/llm/v1`;
    const targetURL = resolveTargetURL(parsed.request.url, baseURL);
    if (!targetURL) return errorResponse(400, `无法解析 ${site.name} 请求地址`, "invalid_url");
    let body = parsed.body;
    if (body) {
      try {
        const json = JSON.parse(body);
        if (isObject(json) && typeof json.model === "string") {
          const stripped = stripModelPrefix(stripModelPrefix(json.model, "minimax-code"), "minimax-code-global");
          if (stripped !== json.model) {
            json.model = stripped;
            body = JSON.stringify(json);
          }
        }
      } catch {
        /* pass raw body */
      }
    }
    const sessionHeader = parsed.request.headers.get("x-magpie-session") || parsed.request.headers.get("x-session-affinity") || parsed.request.headers.get("x-session-id");
    const sessionId = sessionHeader || `magpie-${auth.realUserID || auth.uid || "mcode"}-default`;
    const send = async (current, payload) => {
      const headers = mavisHeaders(current, site, parsed.request.headers, sessionId);
      const signal = init?.signal ?? parsed.request.signal;
      try {
        return await fetchImpl(payload.url, {
          method: parsed.method,
          headers,
          ...(parsed.method === "GET" || parsed.method === "HEAD" ? {} : { body: payload.body }),
          signal,
          redirect: "error",
        });
      } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") throw error;
        return errorResponse(502, `无法连接 ${site.name} 上游：${sanitizeMessage(error?.message ?? error, [accessOf(current)])}`, "upstream_unreachable");
      }
    };
    let response = await send(auth, { url: targetURL, body });
    if (response.status === 401 && refreshOf(auth) && typeof refreshAuth === "function") {
      try {
        auth = await refreshAuth(auth);
        response = await send(auth, { url: targetURL, body });
      } catch {
        /* fall through with the 401 response */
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
    const outHeaders = new Headers(response.headers);
    outHeaders.delete("content-encoding");
    outHeaders.delete("content-length");
    outHeaders.delete("transfer-encoding");
    const signIn = classifySignIn(response.status, payload, text);
    if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
    if (response.status === 401) outHeaders.set("x-magpie-sign-in", "expired");
    return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
  };
}
