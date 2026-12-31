// Gateway for WorkBuddy: OpenAI-compatible chat at /v2/chat/completions with
// the desktop CLI's headers, message content parts and sign-in binding.

import { chatHeaders, accessOf } from "./auth.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest } from "../../shared/gateway.mjs";

function contentParts(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === "string") parts.push({ type: "text", text: part });
      else if (part?.type === "text" && typeof part.text === "string") parts.push({ type: "text", text: part.text });
      else if (part?.type === "image_url") parts.push(part);
    }
    return parts.length ? parts : [{ type: "text", text: "" }];
  }
  return [{ type: "text", text: content === undefined || content === null ? "" : JSON.stringify(content) }];
}

export function normalizeChatBody(json, site) {
  if (typeof json.model === "string" && json.model.startsWith(`${site.id}/`)) json.model = json.model.slice(site.id.length + 1);
  if (Array.isArray(json.messages)) {
    json.messages = json.messages.map((message) => {
      if (!isObject(message)) return message;
      if (message.role === "developer") return { ...message, role: "system", content: contentParts(message.content) };
      if (["system", "user"].includes(message.role)) return { ...message, content: contentParts(message.content) };
      if (message.role === "tool") return { ...message, content: typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "") };
      return message;
    });
  }
  return json;
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const message = `${payload?.msg ?? payload?.message ?? payload?.error?.message ?? text ?? ""}`.toLowerCase();
  if (/invalid.*token|unauthori[sz]ed|登录.*(?:失效|过期)/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { site, getAuth, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 WorkBuddy 请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const auth = await getAuth().catch(() => null);
  const token = accessOf(auth);
  if (!auth || !token) {
    return jsonError(401, `${site.name} 未登录，请先完成登录。`, { type: "authentication_error", code: "invalid_token", signIn: "expired" });
  }
  let body = parsed.body;
  if (body) body = mapGatewayBody(body, site.id).body;
  let json;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "WorkBuddy 请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  normalizeChatBody(json, site);
  const headers = chatHeaders(site, auth, json.model || "");
  const targetURL = `${site.endpoint}/v2/chat/completions`;
  const signal = init?.signal ?? parsed.request.signal;
  let response;
  try {
    response = await fetchImpl(targetURL, {
      method: "POST",
      headers,
      body: JSON.stringify(json),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 WorkBuddy 上游：${sanitizeMessage(error?.message ?? error, [token])}`, { type: "api_error", code: "upstream_unreachable" });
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
  return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
}
