// Gateway for CodeArts: signed requests (SDK-HMAC-SHA256) to snap-access
// chat completions with the CodeArts Agent's chat user agent and session id.

import { createHash } from "node:crypto";

import { CHAT_API_BASE, CHAT_USER_AGENT } from "./constants.mjs";
import { credentialOf, signRequestHuawei } from "./auth.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest } from "../../shared/gateway.mjs";

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const code = String(payload?.code ?? payload?.error_code ?? payload?.error?.code ?? "");
  if (/^(APIG\.0613|DEV\.0000000[123])$/.test(code)) return "expired";
  if (/TM\.00001021|TM\.00020025|TM\.00020007|TM\.00001005|TM\.00001041|quota|limit/i.test(`${code} ${payload?.message ?? payload?.error_msg ?? text ?? ""}`)) return "kept";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, fetchImpl, readOptions } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 CodeArts 请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const auth = await getAuth().catch(() => null);
  const cred = credentialOf(auth);
  if (!cred) {
    return jsonError(401, "CodeArts 未登录：请先粘贴华为云凭据或完成浏览器登录。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });
  }
  let body = parsed.body;
  if (body) body = mapGatewayBody(body, "codearts").body;
  let json = null;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "CodeArts 请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  if (isObject(json) && typeof json.model === "string") json.model = json.model.replace(/^codearts\//, "");
  const turnKey = `${cap(parsed.request, "x-ot-session-id")}|${JSON.stringify(json.messages?.slice?.(-1))}`;
  const sessionId = createHash("sha256").update(`codearts-session:${cap(parsed.request, "x-magpie-session") || cred.session_id || cred.access_key_id}`).digest("hex").slice(0, 32);
  const turnId = createHash("sha256").update(`codearts-turn:${turnKey}`).digest("hex").slice(0, 32);
  const options = readOptions();
  const targetURL = `${CHAT_API_BASE}/chat/completions`;
  let response;
  try {
    const signedHeaders = await signRequestHuawei(cred, "POST", targetURL, JSON.stringify(json), { "x-ot-session-id": sessionId, "x-ot-turn-id": turnId });
    const headers = { ...signedHeaders, "Agent-Type": "PromptCenter", "X-Language": "zh-cn", "user-agent": CHAT_USER_AGENT, accept: json.stream === true ? "text/event-stream" : "application/json" };
    response = await fetchImpl(targetURL, {
      method: "POST",
      headers,
      body: JSON.stringify(json),
      signal: init?.signal ?? parsed.request.signal,
      redirect: "error",
    });
  } catch (error) {
    if (init?.signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接 CodeArts 上游：${sanitizeMessage(error?.message ?? error)}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.ok) {
    const contentType = response.headers.get("content-type") || "";
    // A gateway may report a quota/model error inside a 200 JSON body.
    if (!contentType.includes("text/event-stream") && contentType.includes("json") && json.stream !== true) {
      const text = await response.text().catch(() => "");
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      const isErr = payload && (payload.error || (payload.code && String(payload.code) !== "0000" && String(payload.code) !== "0" && !Array.isArray(payload.choices)));
      if (isErr) {
        const code = String(payload.code ?? payload.error_code ?? payload.error?.code ?? "");
        const message = String(payload.message ?? payload.error_msg ?? payload.error?.message ?? text).slice(0, 300);
        const quota = /TM\.00001021|TM\.00020025|TM\.00020007|TM\.00001041|quota|limit/i.test(`${code} ${message}`);
        const out = jsonError(quota ? 429 : 502, `CodeArts：${message}${code ? ` (${code})` : ""}`, {
          type: quota ? "insufficient_quota" : "upstream_error",
          code: code || "upstream_error",
          signIn: "kept",
        });
        return out;
      }
      return new Response(text, { status: response.status, headers: { "content-type": contentType || "application/json" } });
    }
    return response;
  }
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const code = String(payload?.code ?? payload?.error_code ?? payload?.error?.code ?? "");
  if (code === "TM.00000001") {
    return jsonError(403, `华为云网关 WAF 拒绝了这次请求（TM.00000001）：${sanitizeMessage(payload?.message ?? text, [], 160)}`, {
      type: "permission_error",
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

function cap(request, name) {
  return request.headers.get(name) || request.headers.get(name.toLowerCase()) || "";
}
