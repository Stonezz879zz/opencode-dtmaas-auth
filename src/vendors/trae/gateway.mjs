// Trae chat gateway: OpenAI Chat Completions -> Trae CN agent-v5 (sealed body)
// or the legacy llm_utils_chat entry -> OpenAI SSE chunks / folded completion.
//
// The "non-client platform access rejected" problem (v0.10.0):
//   - Trae CN refuses the legacy entry with 403 `4011 access_rejected [U002]`
//     while catalog/usage/check-in keep working. The refusal is about the agent
//     channel, not the account: the v5 template's `solo_agent` is not entitled
//     for ordinary accounts, `chat_v3` / `solo_work_lite` are.
//   - So Trae CN goes through `POST /api/agent/v5/generate` first (the official
//     3.4.44 client's masticate AES-256-GCM sealed body + harness headers),
//     picking `solo_work_lite` when tools are declared and `chat_v3` otherwise;
//     a refusal falls through to the other channel, and only a missing v5
//     endpoint (404) falls back to the legacy entry.
//   - The legacy path keeps the official client headers/device identity
//     (CN 15-digit id + 64-hex machine id; Global 19 + 32) and maps a residual
//     4011 to 429 with Retry-After plus an explanation instead of `expired`.

import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";

import { FUNCTIONS } from "./constants.mjs";
import { chatDevice } from "./device.mjs";
import { errorOf, freshAuth, ideHeaders, jwtExp, lapsedCode, quotaCode } from "./auth.mjs";
import { hostOf } from "./config.mjs";
import { V5_AGENTS, V5_PATH, isChannelRefusal, isMissingV5, isModelNotOnChannel, v5Body, v5Headers, v5Parts, v5Seal } from "./v5.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";

const ANSWER_EVENTS = new Set(["", "output", "message", "delta", "content", "text", "answer", "chunk", "output_delta", "message_delta"]);

function eventName(raw) {
  return String(raw ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase()
    .replace(/^_|_$/g, "");
}

export class TraeChatError extends Error {
  constructor(message, { status = 0, code = "", extra = null, signIn = "" } = {}) {
    super(message);
    this.name = "TraeChatError";
    this.status = status;
    this.code = String(code ?? "");
    this.extra = extra;
    if (signIn) this.signIn = signIn;
  }
}

function usageOf(raw) {
  if (!isObject(raw)) return null;
  const prompt = Number(raw.prompt_tokens ?? raw.input_tokens ?? 0) || 0;
  const completion = Number(raw.completion_tokens ?? raw.output_tokens ?? 0) || 0;
  if (!prompt && !completion && !raw.total_tokens) return null;
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
  };
  const cached = Number(raw.cache_read_input_tokens ?? raw.prompt_cache_hit_tokens ?? raw.cached_tokens ?? raw.cache_read_tokens ?? 0);
  if (cached > 0) out.prompt_tokens_details = { cached_tokens: cached };
  const reasoning = Number(raw.reasoning_tokens ?? 0);
  if (reasoning > 0) out.completion_tokens_details = { reasoning_tokens: reasoning };
  return out;
}

function finishReason(raw) {
  const value = String(raw ?? "").toLowerCase();
  if (!value || value === "stop" || value === "eos" || value === "end_turn") return "stop";
  if (value === "length" || value === "max_tokens") return "length";
  if (value === "tool_calls" || value === "tool_call") return "tool_calls";
  return value;
}

function normalizeMessages(messages) {
  const out = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isObject(message)) continue;
    const role = message.role === "developer" ? "system" : message.role;
    if (typeof message.content === "string") {
      out.push({ role, content: [{ type: "text", text: message.content }] });
    } else if (Array.isArray(message.content)) {
      const parts = [];
      for (const part of message.content) {
        if (typeof part === "string") parts.push({ type: "text", text: part });
        else if (part?.type === "text" && typeof part.text === "string") parts.push({ type: "text", text: part.text });
      }
      out.push({ role, content: parts });
    } else if (role === "assistant" && Array.isArray(message.tool_calls)) {
      out.push({ role, content: [{ type: "text", text: JSON.stringify(message.tool_calls) }] });
    } else if (role === "tool") {
      out.push({ role: "user", content: [{ type: "text", text: typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "") }] });
    }
  }
  return out;
}

function normalizeTools(tools) {
  const list = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    const fn = tool?.function ?? tool;
    if (!fn || typeof fn.name !== "string") continue;
    list.push({
      type: "function",
      function: {
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        parameters: typeof fn.parameters === "string" ? fn.parameters : JSON.stringify(fn.parameters ?? { type: "object", properties: {} }),
      },
    });
  }
  return list;
}

export function chatBodyFor(body, model, site, { fn, sessionId, requestId }) {
  const messages = normalizeMessages(body.messages);
  const lastUser = [...(body.messages || [])].reverse().find((m) => m?.role === "user");
  const firstUser = (body.messages || []).find((m) => m?.role === "user");
  const seedText = typeof firstUser?.content === "string" ? firstUser.content : "";
  const conversation = sessionId || `trae-${createHash("sha256").update(String(seedText) + "\0" + String(body.session_id ?? "")).digest("hex").slice(0, 20)}`;
  const payload = {
    function: fn,
    model,
    config_name: model,
    messages,
    session_id: conversation,
    conversation_id: conversation,
    request_id: requestId || randomUUID(),
    stream: true,
  };
  const tools = normalizeTools(body.tools);
  if (tools.length) payload.tools = tools;
  if (typeof body.temperature === "number") payload.temperature = body.temperature;
  if (Number.isInteger(body.max_tokens) && body.max_tokens > 0) payload.max_tokens = body.max_tokens;
  return payload;
}

/** Parses an SSE byte stream into `{event, data}` records. */
export async function* parseSse(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let dataLines = [];
  const flush = function* () {
    if (!dataLines.length) return;
    const raw = dataLines.join("\n").trim();
    dataLines = [];
    const name = event;
    event = "";
    if (!raw) return;
    if (raw === "[DONE]") {
      yield { event: name, data: "[DONE]" };
      return;
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    yield { event: name, data };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        let line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line === "") {
          yield* flush();
        } else if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith("data:")) dataLines.push(buffer.slice(5).trimStart());
    else if (buffer.trim() && buffer.trim() !== "[DONE]") {
      try {
        JSON.parse(buffer);
        dataLines.push(buffer.trim());
      } catch {
        /* partial trailing line ignored */
      }
    }
    yield* flush();
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Reads Trae SSE events and yields answer parts:
 *   {text} | {reasoning} | {usage} | {finish} | {error, code}
 */
export async function* readParts(events) {
  let finish = "";
  const pendingUsage = [];
  for await (const item of events) {
    const name = eventName(item.event);
    const d = isObject(item.data) ? item.data : {};
    if (item.data === "[DONE]") break;
    if (name === "error" || (name !== "output" && d.code && d.message && !d.response && !d.content)) {
      const e = errorOf(d);
      yield { error: e.message || "Trae 返回错误", code: e.code, extra: d.extra ?? null };
      return;
    }
    if (name === "token_usage") {
      const u = usageOf(d.usage ?? d);
      if (u) pendingUsage.push(u);
      continue;
    }
    if (name === "done" || name === "response_done" || name === "stream_done") {
      const u = usageOf(d.usage);
      if (u) pendingUsage.push(u);
      finish = finish || String(d.finish_reason ?? d.stop_reason ?? d.reason ?? "");
      break;
    }
    if (!ANSWER_EVENTS.has(name)) continue;
    const delta = isObject(d.delta) ? d.delta : {};
    const reasoning = [d.reasoning_content, d.reasoning, delta.reasoning_content, delta.reasoning].find((v) => typeof v === "string" && v) ?? "";
    if (reasoning) yield { reasoning };
    let text = typeof d.response === "string"
      ? d.response
      : typeof d.content === "string"
        ? d.content
        : typeof delta.content === "string"
          ? delta.content
          : typeof d.delta === "string"
            ? d.delta
            : "";
    if (/^(Building prompt:|Completed building prompt)/.test(text)) text = "";
    if (text) yield { text };
    for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
      const fn = tc?.function ?? {};
      yield {
        toolCall: {
          id: tc?.id || `call_${randomUUID().slice(0, 8)}`,
          name: String(fn.name ?? tc?.name ?? ""),
          arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? ""),
        },
      };
    }
    const u = usageOf(d.usage);
    if (u) pendingUsage.push(u);
    if (d.finish_reason) finish = finish || String(d.finish_reason);
  }
  for (const u of pendingUsage.slice(-1)) yield { usage: u };
  if (finish) yield { finish: finishReason(finish) };
}

export function respondError(error, site) {
  if (error instanceof TraeChatError) {
    const code = String(error.code ?? "");
    const message = String(error.message ?? "");
    if (error.signIn === "expired" || error.status === 401 || lapsedCode(code, site)) {
      const out = jsonError(401, `${site.realm}: ${message || "登录已失效，请重新登录"}`, {
        type: "authentication_error",
        code: code || "invalid_token",
        signIn: "expired",
      });
      return out;
    }
    if (code === "4011") {
      const rejected = /access_rejected|非客户端|not\s+(?:from|a)\s+(?:the\s+)?(?:official|its own)\s+app/i.test(message);
      const text = rejected
        ? `${site.realm} 拒绝了非官方客户端的请求（4011 access_rejected）：服务端只接受 Trae 桌面客户端形态的访问。插件已模拟官方客户端请求头与设备指纹；如仍被拒，通常是上游对该账号或 IP 的风控策略，请稍后重试、切换网络或更换账号，重新登录/更换账号通常无效。`
        : `${site.realm} 返回 4011（${message || "请求被限制"}）：已模拟官方客户端请求头与设备身份仍被拒，这不是普通限流，已暂停该账号 30 分钟。`;
      const out = jsonError(429, text, { type: "rate_limit_error", code: "4011", signIn: "kept" });
      out.headers.set("retry-after", "1800");
      return out;
    }
    if (quotaCode(code) || error.status === 429) {
      const out = jsonError(429, `${site.realm}: ${message || "额度或频率限制"}${code ? ` (code ${code})` : ""}`, {
        type: "insufficient_quota",
        code: code || "quota",
        signIn: "kept",
      });
      out.headers.set("retry-after", "1800");
      return out;
    }
    if (error.status === 403 && /plan|套餐|额度/i.test(message)) {
      return jsonError(403, `${site.realm}: ${message}${code ? ` (code ${code})` : ""}`, {
        type: "permission_error",
        code: code || "plan_restricted",
        signIn: "kept",
      });
    }
    const status = error.status >= 400 && error.status < 600 ? error.status : 502;
    return jsonError(status, `${site.realm}: ${message}${code ? ` (code ${code})` : ""}`, {
      type: "upstream_error",
      code: code || "upstream_error",
      signIn: "kept",
    });
  }
  return jsonError(502, `${site.realm}: ${sanitizeMessage(error?.message ?? error, [], 400)}`, {
    type: "upstream_error",
    code: "upstream_error",
    signIn: "kept",
  });
}

export function createTraeGateway({ site, getAuth, readOptions, fetchImpl, now = () => Date.now(), refreshAuth = null }) {
  const fnCache = new Map();

  function candidateFunctions(model) {
    const options = readOptions();
    const preferred = [options.functionName, fnCache.get(model)].filter((v) => typeof v === "string" && v);
    const list = [];
    for (const fn of [...preferred, ...site.functions]) {
      if (typeof fn === "string" && fn && !list.includes(fn)) list.push(fn);
    }
    return list;
  }

  async function sendChat(auth, model, payload, fn, signal, timeoutMs) {
    const base = hostOf(auth, site, readOptions());
    const chatAuth = chatDevice(auth, site);
    const headers = ideHeaders(chatAuth, site, { Accept: "text/event-stream" });
    const body = { ...payload, function: fn };
    let res;
    try {
      res = await fetchImpl(`${base}/api/agent/v3/llm_utils_chat`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") throw error;
      throw new TraeChatError(`无法连接 ${site.realm} 上游：${error?.message ?? error}`, { status: 502 });
    }
    return res;
  }

  async function readFailure(res) {
    const text = await res.text().catch(() => "");
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    const e = errorOf(payload ?? text);
    return new TraeChatError(e.message || `HTTP ${res.status}`, { status: res.status, code: e.code, extra: payload?.extra ?? null });
  }

  async function respondFromParts(parts, model, requestedStream) {
    if (!requestedStream) {
      const content = [];
      const reasoning = [];
      const calls = [];
      let usage = null;
      let finish = "stop";
      let failure = null;
      for await (const part of parts) {
        if (part.error) {
          failure = new TraeChatError(part.error, { code: part.code });
          break;
        }
        if (part.text) content.push(part.text);
        if (part.reasoning) reasoning.push(part.reasoning);
        if (part.toolCall) calls.push(part.toolCall);
        if (part.usage) usage = part.usage;
        if (part.finish) finish = part.finish;
      }
      if (failure) return respondError(failure, site);
      const message = { role: "assistant", content: content.join("") };
      if (reasoning.length) message.reasoning_content = reasoning.join("");
      if (calls.length) {
        message.tool_calls = calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }));
        if (!message.content) message.content = "";
      }
      const out = { id: `chatcmpl-trae-${randomUUID().slice(0, 8)}`, object: "chat.completion", created: Math.floor(now() / 1000), model, choices: [{ index: 0, message, finish_reason: finish }] };
      if (usage) out.usage = usage;
      return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    return streamOpenAI(parts, model, now);
  }

  /**
   * Trae CN 主对话：v5 密封通道。
   *
   * 旧入口 llm_utils_chat 从 2026-12-26 起对插件请求稳定回 4011 access_rejected
   * [U002]；v5 同一 token/设备/出口可用。通道（agent_type）按有没有工具选，
   * 被拒就换另一个，再不行才回落到旧入口。
   */
  async function v5Chat(auth, body, model, requestedStream, signal, options) {
    const base = hostOf(auth, site, options);
    const url = `${base}${V5_PATH}`;
    const device = chatDevice(auth, site);
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const agents = tools.length ? [V5_AGENTS.tools, V5_AGENTS.chat] : [V5_AGENTS.chat, V5_AGENTS.tools];
    let lastError = null;
    for (const agentType of agents) {
      let sealed;
      try {
        const payload = v5Body({
          messages: body.messages,
          model,
          tools,
          agentType,
          deviceId: device.deviceId ?? "",
          effort: body.reasoning_effort ?? body.reasoning_effort_level ?? "",
        });
        sealed = v5Seal(JSON.stringify(payload));
      } catch (error) {
        return { response: respondError(new TraeChatError(`Trae CN v5 请求体加密失败：${error?.message ?? error}`, { status: 502 }), site) };
      }
      let res;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: v5Headers(device, site, sealed, { url, now }),
          body: sealed.body,
          signal: signal ?? AbortSignal.timeout(options.timeoutMs),
        });
      } catch (error) {
        if (signal?.aborted || error?.name === "AbortError") throw error;
        return { response: respondError(new TraeChatError(`无法连接 ${site.realm} 上游：${error?.message ?? error}`, { status: 502 }), site) };
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok || contentType.includes("json")) {
        const err = await readFailure(res);
        lastError = err;
        if (isMissingV5(res.status)) return { fallback: true };
        if (isChannelRefusal(res.status, err.code, err.message) || isModelNotOnChannel(err.code) || ["4001", "4023", "1005"].includes(String(err.code))) continue;
        return { response: respondError(err, site) };
      }
      if (!res.body) {
        return { response: respondError(new TraeChatError("Trae CN v5 上游没有返回响应体", { status: 502 }), site) };
      }
      const parts = v5Parts(parseSse(res.body));
      return { response: await respondFromParts(parts, model, requestedStream) };
    }
    return { refused: lastError };
  }

  async function fetch(input, init = {}) {
    let parsed;
    try {
      const request = new Request(input, init);
      const method = request.method.toUpperCase();
      const bodyText = method === "GET" || method === "HEAD" ? "" : await request.clone().text();
      parsed = { request, method, bodyText, signal: request.signal };
    } catch (error) {
      return jsonError(400, `${site.realm} 请求无法读取：${sanitizeMessage(error?.message ?? error)}`, {
        type: "invalid_request_error",
        code: "invalid_request",
      });
    }
    let auth;
    try {
      auth = await getAuth();
      if (!auth?.access && !auth?.refresh) {
        return jsonError(401, `${site.name} 未登录，请先完成浏览器登录。`, {
          type: "authentication_error",
          code: "invalid_token",
          signIn: "expired",
        });
      }
      const needsRefresh =
        !auth.access ||
        (Number(auth.expires || jwtExp(auth.access)) - now() < 2 * 60 * 1000 && Boolean(auth.refresh));
      if (needsRefresh && auth.refresh) {
        auth =
          typeof refreshAuth === "function"
            ? await refreshAuth(auth)
            : await freshAuth(auth, site, { fetchImpl, timeoutMs: readOptions().timeoutMs });
      }
    } catch (error) {
      if (error?.signIn === "expired") {
        return jsonError(401, `${site.realm}: ${error.message}`, { type: "authentication_error", code: "invalid_token", signIn: "expired" });
      }
      return respondError(error, site);
    }
    const options = readOptions();
    let body = {};
    try {
      if (parsed.bodyText) body = JSON.parse(parsed.bodyText);
    } catch {
      return jsonError(400, `${site.realm} 请求体不是有效的 JSON`, { type: "invalid_request_error", code: "invalid_request" });
    }
    if (!isObject(body)) body = {};
    if (typeof body.model === "string") {
      const prefix = `${site.id}/`;
      if (body.model.startsWith(prefix)) body.model = body.model.slice(prefix.length);
      body.model = body.model.trim();
    }
    const model = typeof body.model === "string" && body.model ? body.model : "deepseek-v4.1-flash";
    const requestedStream = body.stream !== false;
    const signal = init?.signal ?? parsed.signal;
    if (site.id === "trae-cn" && options.v5 !== false) {
      let attempt;
      try {
        attempt = await v5Chat(auth, body, model, requestedStream, signal, options);
      } catch (error) {
        return respondError(error, site);
      }
      if (attempt?.response) return attempt.response;
      if (attempt?.refused) {
        const err = attempt.refused;
        return jsonError(
          429,
          `${site.realm} 拒绝了当前账号的对话通道（${err?.code || "4011"} ${err?.message || "access_rejected"}）：v5 的 chat_v3 与 solo_work_lite、旧入口 llm_utils_chat 均被上游拒绝。模型目录、用量与签到仍正常，说明是对话通道的授权/风控，不是登录失效；请在 Trae CN 客户端确认该账号能正常对话，或稍后重试。`,
          { type: "rate_limit_error", code: String(err?.code || "4011"), signIn: "kept" },
        );
      }
      /* 404 / 5900000：该主机没有 v5，继续走旧入口 */
    }
    const functions = candidateFunctions(model);
    let lastError = null;
    for (let i = 0; i < functions.length; i += 1) {
      const fn = functions[i];
      const payload = chatBodyFor(body, model, site, {
        fn,
        sessionId: parsed.request.headers.get("x-magpie-session") || undefined,
      });
      let res;
      try {
        res = await sendChat(auth, model, payload, fn, init?.signal ?? parsed.signal, options.timeoutMs);
      } catch (error) {
        return respondError(error, site);
      }
      if (!res.ok) {
        const err = await readFailure(res);
        lastError = err;
        if (err.code === "4011" || lapsedCode(err.code, site) || err.status === 401) break;
        if (["4001", "4023", "1005"].includes(String(err.code)) && i + 1 < functions.length) {
          continue;
        }
        return respondError(err, site);
      }
      fnCache.set(model, fn);
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("text/event-stream")) {
        const text = await res.text().catch(() => "");
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        const parsedErr = errorOf(json ?? text);
        const hasError = isObject(json) && (json.error !== undefined || (json.code !== undefined && String(json.code) !== "0" && String(json.code) !== "200" && String(json.code) !== ""));
        if (hasError || (parsedErr.code && String(parsedErr.code) !== "0")) {
          return respondError(new TraeChatError(parsedErr.message || "Trae 返回错误", { status: res.status, code: parsedErr.code }), site);
        }
      }
      if (!requestedStream && !contentType.includes("text/event-stream")) {
        const text = await res.text().catch(() => "");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        if (json && !json.error) {
          const out = { id: `chatcmpl-trae-${randomUUID().slice(0, 8)}`, object: "chat.completion", created: Math.floor(now() / 1000), model, choices: [{ index: 0, message: { role: "assistant", content: String(json.response ?? json.content ?? json.message ?? "") }, finish_reason: "stop" }] };
          return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json; charset=utf-8" } });
        }
        return respondError(new TraeChatError(errorOf(json ?? text).message || `HTTP ${res.status}`, { status: res.status, code: errorOf(json ?? text).code }), site);
      }
      if (!res.body) {
        return respondError(new TraeChatError("Trae 上游没有返回响应体", { status: 502 }), site);
      }
      const parts = readParts(parseSse(res.body));
      if (!requestedStream) {
        const content = [];
        const reasoning = [];
        const calls = [];
        let usage = null;
        let finish = "stop";
        let failure = null;
        for await (const part of parts) {
          if (part.error) {
            failure = new TraeChatError(part.error, { code: part.code });
            break;
          }
          if (part.text) content.push(part.text);
          if (part.reasoning) reasoning.push(part.reasoning);
          if (part.toolCall) calls.push(part.toolCall);
          if (part.usage) usage = part.usage;
          if (part.finish) finish = part.finish;
        }
        if (failure) return respondError(failure, site);
        const message = { role: "assistant", content: content.join("") };
        if (reasoning.length) message.reasoning_content = reasoning.join("");
        if (calls.length) {
          message.tool_calls = calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }));
          if (!message.content) message.content = "";
        }
        const out = { id: `chatcmpl-trae-${randomUUID().slice(0, 8)}`, object: "chat.completion", created: Math.floor(now() / 1000), model, choices: [{ index: 0, message, finish_reason: finish }] };
        if (usage) out.usage = usage;
        return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json; charset=utf-8" } });
      }
      return streamOpenAI(parts, model, now);
    }
    return respondError(lastError ?? new TraeChatError("没有可用的 Trae 函数", { status: 502 }), site);
  }

  return { fetch };
}

export function streamOpenAI(parts, model, now = () => Date.now()) {
  const encoder = new TextEncoder();
  const id = `chatcmpl-trae-${randomUUID().slice(0, 8)}`;
  const created = Math.floor(now() / 1000);
  const frame = (value) => encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
  const delta = (d, finish = null) => frame({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: d, finish_reason: finish }] });
  let started = false;
  let toolIndex = 0;
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const part of parts) {
          if (!started && (part.text || part.reasoning || part.toolCall || part.finish)) {
            started = true;
            controller.enqueue(delta({ role: "assistant", content: "" }));
          }
          if (part.error) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: part.error, type: "upstream_error", code: part.code || "" } })}\n\n`));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            return;
          }
          if (part.reasoning) controller.enqueue(delta({ reasoning_content: part.reasoning }));
          if (part.text) controller.enqueue(delta({ content: part.text }));
          if (part.toolCall) {
            controller.enqueue(
              delta({
                tool_calls: [
                  {
                    index: toolIndex++,
                    id: part.toolCall.id,
                    type: "function",
                    function: { name: part.toolCall.name, arguments: part.toolCall.arguments },
                  },
                ],
              }),
            );
          }
          if (part.usage) {
            controller.enqueue(frame({ id, object: "chat.completion.chunk", created, model, choices: [], usage: part.usage }));
          }
          if (part.finish) {
            controller.enqueue(delta({}, part.finish));
          }
        }
        if (!started) {
          controller.enqueue(delta({ role: "assistant", content: "" }));
          controller.enqueue(delta({}, "stop"));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: error?.message ?? String(error), type: "upstream_error", code: "" } })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
