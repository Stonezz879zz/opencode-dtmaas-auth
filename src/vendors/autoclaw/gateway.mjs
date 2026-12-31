// Gateway for AutoClaw: OpenAI-compatible chat completions sent with the
// official desktop client's request headers and X-Authorization.

import {
  chatHeaders,
  conversationSessionId,
  accessOf,
  refreshOf,
} from "./auth.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest } from "../../shared/gateway.mjs";

const FLAGGED = [
  [/You are a Claude agent, built on Anthropic's Claude Agent SDK\.?/gi, "You are a coding assistant."],
  [/(?:Anthropic's |the )?Claude Agent SDK/gi, "the agent framework"],
  [/You are an AI agent,?\s+powered by DeepSeek\s+Harness\.?/gi, "You are an AI agent powered by a local coding harness."],
  [/\bDeepSeek\s+Harness\b/gi, "DeepSeek"],
  [/You are Claude Code/gi, "You are the Claude Code CLI"],
  [/You are Codex/gi, "You are the Codex agent"],
  [/Codex CLI/gi, "Codex command-line tool"],
  [/You are opencode/gi, "You are the opencode agent"],
  [/You are Cursor/gi, "You are the Cursor agent"],
  [/You are Cline/gi, "You are the Cline agent"],
  [/You are Qwen Code/gi, "You are the Qwen Code agent"],
  [/You are ZCode/gi, "You are the ZCode agent"],
  [/This conversation is powered by GLM-([\w-]+(?:\.[\w-]+)*)/gi, "This conversation is powered by the GLM-$1 model"],
  [/(powered by )the model GLM-([\w-]+(?:\.[\w-]+)*)(\s*\[[\w-]+\])?/gi, "$1the GLM-$2 model"],
];

export function sanitizeSystemPrompts(json) {
  if (!Array.isArray(json.messages)) return false;
  let changed = false;
  for (const message of json.messages) {
    if (!message || !["system", "developer"].includes(message.role)) continue;
    if (typeof message.content === "string") {
      let text = message.content;
      for (const [pattern, replacement] of FLAGGED) text = text.replace(pattern, replacement);
      if (text !== message.content) {
        message.content = text;
        changed = true;
      }
    } else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (typeof part?.text !== "string") continue;
        let text = part.text;
        for (const [pattern, replacement] of FLAGGED) text = text.replace(pattern, replacement);
        if (text !== part.text) {
          part.text = text;
          changed = true;
        }
      }
    }
  }
  return changed;
}

export function classifySignIn(status, payload, text = "") {
  const code = String(payload?.code ?? payload?.error?.code ?? "");
  const message = `${payload?.message ?? payload?.error?.message ?? text ?? ""}`.toLowerCase();
  if (status === 401) return "expired";
  if (code === "410000" || /未登录|not logged in|please log in|invalid token/.test(message)) {
    return status === 403 ? "kept" : "expired";
  }
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { site, getAuth, refreshAuth, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 AutoClaw 请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  let auth = await getAuth().catch(() => null);
  let token = accessOf(auth);
  if (!auth || !token) {
    return jsonError(401, "AutoClaw 未登录，请先粘贴 accessToken 登录。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });
  }
  let body = parsed.body;
  if (body) body = mapGatewayBody(body, site.id).body;
  let json;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "AutoClaw 请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  if (typeof json.model === "string") json.model = json.model.replace(new RegExp(`^${site.id}/`), "");
  sanitizeSystemPrompts(json);
  const sessionId = conversationSessionId(json);
  const targetURL = `${site.chatHost}${site.chatPath}`;
  const send = async (currentToken) =>
    fetchImpl(targetURL, {
      method: "POST",
      headers: chatHeaders(currentToken, { model: json.model || "", sessionId }),
      body: JSON.stringify(json),
      signal: init?.signal ?? parsed.request.signal,
      redirect: "error",
    });
  let response;
  try {
    response = await send(token);
  } catch (error) {
    if (init?.signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 AutoClaw 上游：${sanitizeMessage(error?.message ?? error, [token])}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.status === 401 && refreshOf(auth) && typeof refreshAuth === "function") {
    try {
      auth = await refreshAuth(auth);
      token = accessOf(auth);
      response = await send(token);
    } catch {
      /* keep the 401 */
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
  if (response.status === 406) {
    return jsonError(502, `AutoClaw 网关拒绝了请求内容（HTTP 406 WAF）：${sanitizeMessage(payload?.message ?? text, [token], 200)}`, {
      type: "upstream_error",
      code: "waf_refused",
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

export { isObject };
