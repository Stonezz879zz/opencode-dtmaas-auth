// OpenAI-compatible gateway for WPS 灵犀: three-step cowork session / run /
// agent-runtime chat, with SSE frame translation into OpenAI chat chunks.

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";

import {
  AGENT_CHAT_PATH,
  AGENT_RUNS_PATH,
  AGENT_SESSIONS_PATH,
  CLIENT_LANG,
  CLIENT_TYPE,
  ID,
  RUN_TTL_MS,
  USER_AGENT,
} from "./constants.mjs";
import { basicHeaders, cookieRegion, identityOf, requestId, resolveCookie } from "./auth.mjs";
import { baseOf } from "./config.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, stripModelPrefix } from "../../shared/gateway.mjs";
import { readRequest } from "../../shared/gateway.mjs";

const DEVICE_ID = createHash("sha256").update("magpie-lingxi-device").digest("hex");

function envelopeText(payload) {
  const value = payload?.hint ?? payload?.msg ?? payload?.message ?? payload?.error?.message ?? payload?.error;
  return typeof value === "string" ? value.trim() : "";
}

export function isAuditError(payload) {
  return /AuditFailed/i.test(`${payload?.code ?? ""} ${payload?.result ?? ""} ${envelopeText(payload)}`);
}

function envelopeError(payload) {
  if (!isObject(payload)) return "";
  if (typeof payload.result === "string" && payload.result.toLowerCase() !== "ok") {
    return envelopeText(payload) || `result=${payload.result}`;
  }
  if (typeof payload.code === "string" && payload.code.toLowerCase() !== "success") {
    return envelopeText(payload) || `code=${payload.code}`;
  }
  return "";
}

export function wireModel(value) {
  let model = String(value ?? "").trim();
  model = model.replace(/^wps-lingxi\//, "").replace(/^lingxi[/-]/, "");
  return !model || model === "default" ? "deepseek-v4.1-flash" : model;
}

function agentHeaders(cookie, base, extra = {}) {
  const region = cookieRegion(cookie);
  return {
    Cookie: cookie,
    "Content-Type": "application/json",
    "X-Client-Type": CLIENT_TYPE,
    "X-Client-Lang": CLIENT_LANG,
    "X-Cc-Agent-Type": CLIENT_TYPE,
    "X-Request-Id": requestId(),
    ...(region ? { "X-Cc-Region": region } : {}),
    Referer: `${base}/`,
    "User-Agent": USER_AGENT,
    ...extra,
  };
}

async function postJson(url, cookie, base, body, { fetchImpl, timeoutMs, extra = {} } = {}) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: agentHeaders(cookie, base, extra),
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { message: text };
  }
  if (!res.ok) {
    const detail = envelopeError(payload) || envelopeText(payload) || text.slice(0, 200);
    throw Object.assign(new Error(`WPS 灵犀上游返回 ${res.status}${detail ? `：${detail}` : ""}`), {
      status: res.status,
      ...(isAuditError(payload) ? { code: "audit_blocked" } : {}),
    });
  }
  const envelope = envelopeError(payload);
  if (envelope) {
    throw Object.assign(new Error(`WPS 灵犀上游返回错误：${envelope}`), {
      status: res.status,
      ...(isAuditError(payload) ? { code: "audit_blocked" } : {}),
    });
  }
  return payload;
}

export function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content.slice(0, 4000);
    if (Array.isArray(message.content)) {
      const text = message.content
        .map((part) => (typeof part === "string" ? part : part?.type === "text" ? part.text : ""))
        .filter(Boolean)
        .join("\n");
      if (text) return text.slice(0, 4000);
    }
  }
  return "";
}

export function buildAgentBody(body, model, { maxPromptKb = 320 } = {}) {
  const out = { stream: true, model, messages: Array.isArray(body.messages) ? body.messages : [] };
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools;
    if (body.tool_choice !== undefined && body.tool_choice !== null) out.tool_choice = body.tool_choice;
  }
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (Number.isInteger(body.max_tokens) && body.max_tokens > 0) out.base_llm_arguments = { max_tokens: body.max_tokens };
  const effort = typeof body.reasoning_effort === "string" ? body.reasoning_effort.trim() : "";
  if (effort) {
    out.reasoning_effort = effort;
    out.llm_arguments = { reasoning_effort: effort };
  }
  const budget = Math.max(32, maxPromptKb) * 1024;
  let size = Buffer.byteLength(JSON.stringify(out.messages), "utf8");
  let dropped = 0;
  while (size > budget) {
    const index = out.messages.findIndex((m) => m?.role !== "system");
    const nonSystem = out.messages.filter((m) => m?.role !== "system").length;
    if (index < 0 || nonSystem <= 1) break;
    out.messages.splice(index, 1);
    dropped += 1;
    size = Buffer.byteLength(JSON.stringify(out.messages), "utf8");
  }
  if (dropped > 0) {
    out.messages.unshift({ role: "user", content: `[历史已压缩：更早的 ${dropped} 条消息因超出提示词预算被省略]` });
  }
  return out;
}

function normalizeUsage(usage) {
  if (!isObject(usage)) return null;
  const prompt = Number(usage.prompt_tokens ?? 0) || 0;
  const completion = Number(usage.completion_tokens ?? 0) || 0;
  const out = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  const cached = Number(usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0);
  if (cached > 0) out.prompt_tokens_details = { cached_tokens: cached };
  const reasoning = Number(usage.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0);
  if (reasoning > 0) out.completion_tokens_details = { reasoning_tokens: reasoning };
  return out;
}

export class LingxiTranslator {
  constructor(model) {
    this.model = model;
    this.created = Math.floor(Date.now() / 1000);
    this.id = `chatcmpl-lingxi-${this.created}`;
    this.buffer = "";
    this.started = false;
    this.sawFinish = false;
    this.finished = false;
    this.finishReason = "";
    this.usage = null;
  }
  frame(value) {
    return `data: ${JSON.stringify(value)}\n\n`;
  }
  delta(delta) {
    return this.frame({
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: null }],
    });
  }
  usageFrame() {
    return this.frame({
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [],
      usage: this.usage,
    });
  }
  start(out) {
    if (this.started) return;
    this.started = true;
    out.push(this.delta({ role: "assistant", content: "" }));
  }
  push(text) {
    const out = [];
    this.buffer += text;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      this.consume(line, out);
      if (this.finished) break;
    }
    return out;
  }
  finish() {
    if (this.finished) return [];
    const out = [];
    if (this.buffer.trim()) {
      this.consume(this.buffer.replace(/\r$/, ""), out);
      this.buffer = "";
    }
    if (this.finished) return out;
    this.finished = true;
    if (!this.sawFinish) throw new Error("灵犀上游流在完成事件之前结束（响应被截断）");
    if (this.usage) out.push(this.usageFrame());
    out.push("data: [DONE]\n\n");
    return out;
  }
  consume(raw, out) {
    if (this.finished) return;
    const line = String(raw).trim();
    if (!line || line.startsWith(":") || line.startsWith("event:")) return;
    const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
    if (!payload) return;
    if (payload === "[DONE]") {
      this.sawFinish = true;
      return;
    }
    let frame;
    try {
      frame = JSON.parse(payload);
    } catch {
      return;
    }
    this.consumeFrame(frame, out);
  }
  consumeFrame(frame, out) {
    if (isAuditError(frame)) {
      this.finished = true;
      throw Object.assign(new Error(`灵犀上游返回 AuditFailed：${envelopeText(frame) || "内容被审核拦截"}`), {
        code: "audit_blocked",
      });
    }
    const code = typeof frame?.code === "string" ? frame.code : "";
    if (code && code.toLowerCase() !== "success") {
      this.finished = true;
      throw new Error(`灵犀上游返回 ${code}：${envelopeText(frame) || "上游错误"}`);
    }
    const usage = normalizeUsage(frame?.usage);
    if (usage) this.usage = usage;
    const choices = Array.isArray(frame?.choices) ? frame.choices : [];
    for (const choice of choices) {
      const text = typeof choice?.text === "string" ? choice.text : "";
      const reasoning = typeof choice?.reasoning_content === "string" ? choice.reasoning_content : "";
      const calls = Array.isArray(choice?.tool_calls) ? choice.tool_calls : [];
      if (text || reasoning || calls.length) {
        this.start(out);
        const delta = {};
        if (text) delta.content = text;
        if (reasoning) delta.reasoning_content = reasoning;
        if (calls.length) {
          delta.tool_calls = calls.map((call, index) => {
            const item = { index: Number.isInteger(call?.index) ? call.index : index };
            if (typeof call?.id === "string" && call.id) {
              item.id = call.id;
              item.type = "function";
            }
            const fn = {};
            if (typeof call?.function?.name === "string" && call.function.name) fn.name = call.function.name;
            if (typeof call?.function?.arguments === "string" && call.function.arguments) fn.arguments = call.function.arguments;
            item.function = fn;
            return item;
          });
        }
        out.push(this.delta(delta));
      }
      const reason = typeof choice?.finish_reason === "string" ? choice.finish_reason.trim() : "";
      if (reason) {
        this.sawFinish = true;
        this.finishReason = reason;
      }
    }
    if (this.sawFinish && !this.finished) {
      this.finished = true;
      out.push(
        this.frame({
          id: this.id,
          object: "chat.completion.chunk",
          created: this.created,
          model: this.model,
          choices: [{ index: 0, delta: {}, finish_reason: this.finishReason || "stop" }],
        }),
      );
      if (this.usage) out.push(this.usageFrame());
      out.push("data: [DONE]\n\n");
    }
  }
}

export function foldFrames(frames, model = "") {
  let content = "";
  let reasoning = "";
  let finish = "stop";
  let usage = null;
  const calls = new Map();
  for (const raw of frames) {
    const text = String(raw).replace(/^data:\s*/, "").trim();
    if (!text || text === "[DONE]") continue;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    if (value?.error) throw new Error(value.error.message || "灵犀上游错误");
    const normalized = normalizeUsage(value?.usage);
    if (normalized) usage = normalized;
    const choice = value?.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta || {};
    if (typeof delta.content === "string") content += delta.content;
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const index = Number.isInteger(call.index) ? call.index : 0;
      const current = calls.get(index) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.function.name = call.function.name;
      if (call.function?.arguments) current.function.arguments += call.function.arguments;
      calls.set(index, current);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  const message = { role: "assistant", content };
  if (reasoning) message.reasoning_content = reasoning;
  if (calls.size) message.tool_calls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
  const result = {
    id: `chatcmpl-lingxi-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finish }],
  };
  if (usage) result.usage = usage;
  return result;
}

function looksLikeStaleRun(message) {
  return /SQLNoRows|会话不存在|session not found|session_id/i.test(String(message ?? ""));
}

export function createLingxiClient({ getAuth, readOptions, fetchImpl, now = () => Date.now() }) {
  const runs = new Map();
  async function ensureRun(cookie, base, key, model, title, signal) {
    const hit = runs.get(key);
    if (hit && now() - hit.at < RUN_TTL_MS) return hit;
    const options = readOptions();
    const sessionPayload = await postJson(
      `${base}${AGENT_SESSIONS_PATH}`,
      cookie,
      base,
      {
        session_type: "cowork_client",
        agent_version: 2,
        env: { device_id: DEVICE_ID, device_name: "magpie", work_space_dir: tmpdir() },
      },
      { fetchImpl, timeoutMs: options.timeoutMs },
    );
    const sessionId = String(sessionPayload?.data?.session_id ?? "").trim();
    if (!sessionId) throw new Error("灵犀未返回 session_id");
    const runPayload = await postJson(
      `${base}${AGENT_RUNS_PATH}`,
      cookie,
      base,
      {
        client_request_id: String(now()),
        session_id: sessionId,
        model_provider: "lingxi",
        model_id: model,
        agent_input: {
          text: title || "hi",
          files: [],
          file_ids: [],
          expect_model: model,
          refs: [],
          permission_mode: "default",
          current_mode: "agent",
          browser_plugin_enabled: false,
        },
      },
      { fetchImpl, timeoutMs: options.timeoutMs },
    );
    const runId = String(runPayload?.data?.run_id ?? "").trim();
    if (!runId) throw new Error("灵犀未返回 run_id");
    const run = { base, sessionId, runId, at: now() };
    runs.set(key, run);
    return run;
  }

  async function requestAgent(cookie, base, run, payload, signal) {
    const options = readOptions();
    const res = await fetchImpl(`${base}${AGENT_CHAT_PATH}`, {
      method: "POST",
      headers: agentHeaders(cookie, base, {
        "x-cc-session-id": run.sessionId,
        "x-cc-run-id": run.runId,
      }),
      body: JSON.stringify(payload),
      signal: signal ?? AbortSignal.timeout(options.timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      throw Object.assign(new Error(`WPS 灵犀上游返回 ${res.status}${text ? `：${text.slice(0, 200)}` : ""}`), {
        status: res.status,
        ...(isAuditError(parsed) ? { code: "audit_blocked" } : {}),
      });
    }
    if (!res.body) throw new Error("WPS 灵犀上游没有返回响应体");
    return res;
  }

  function errorStatus(error) {
    if (isAuditError(error) || error?.code === "audit_blocked") return 400;
    const status = Number(error?.status) || 0;
    const text = String(error?.message || "");
    if (status === 401 || status === 403) {
      return /unauthor|登录|凭据|credential|cookie|sid|失效/i.test(text) ? 401 : 404;
    }
    if (status === 400 || status === 404 || status === 422) return 404;
    return status >= 500 ? status : 502;
  }

  async function fetch(input, init = {}) {
    const parsed = await readRequest(input, init);
    const auth = await getAuth();
    const cookie = resolveCookie(auth);
    if (!cookie) {
      return jsonError(401, "WPS 灵犀未登录：请先完成浏览器登录或粘贴 Cookie", {
        type: "authentication_error",
        code: "sign_in_required",
        signIn: "expired",
      });
    }
    const options = readOptions();
    const base = baseOf(auth, options);
    let body = {};
    try {
      body = parsed.body ? JSON.parse(mapGatewayBody(parsed.body).body) : {};
    } catch {
      return jsonError(400, "WPS 灵犀请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
    }
    const requestedModel = wireModel(stripModelPrefix(body.model, ID));
    const stream = body.stream !== false;
    const payload = buildAgentBody(body, requestedModel, { maxPromptKb: options.maxPromptKb });
    const signal = init?.signal ?? parsed.request.signal;
    const key = `${identityOf(cookie)}|${requestedModel}`;
    try {
      let run = await ensureRun(cookie, base, key, requestedModel, lastUserText(body.messages), signal);
      let response;
      try {
        response = await requestAgent(cookie, base, run, payload, signal);
      } catch (error) {
        if (error?.code === "audit_blocked" || !looksLikeStaleRun(error?.message)) throw error;
        runs.delete(key);
        run = await ensureRun(cookie, base, key, requestedModel, lastUserText(body.messages), signal);
        response = await requestAgent(cookie, base, run, payload, signal);
      }
      const translator = new LingxiTranslator(requestedModel);
      if (!stream) {
        const frames = [];
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          frames.push(...translator.push(decoder.decode(value, { stream: true })));
        }
        frames.push(...translator.push(decoder.decode()));
        frames.push(...translator.finish());
        const folded = foldFrames(frames, requestedModel);
        return new Response(JSON.stringify(folded), { headers: { "Content-Type": "application/json; charset=utf-8" } });
      }
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      const transform = new TransformStream({
        transform(chunk, controller) {
          try {
            for (const frame of translator.push(decoder.decode(chunk, { stream: true }))) {
              controller.enqueue(encoder.encode(frame));
            }
          } catch (error) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: error.message, type: "upstream_error" } })}\n\n`));
          }
        },
        flush(controller) {
          try {
            if (!translator.finished) {
              for (const frame of translator.finish()) controller.enqueue(encoder.encode(frame));
            }
          } catch (error) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: error.message, type: "upstream_error" } })}\n\n`));
          }
        },
      });
      return new Response(response.body.pipeThrough(transform), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const status = errorStatus(error);
      return jsonError(status, sanitizeMessage(error?.message ?? error, [cookie], 500), {
        type: status === 401 ? "authentication_error" : "upstream_error",
        code: error?.code === "audit_blocked" ? "audit_blocked" : status === 401 ? "invalid_token" : "upstream_error",
        ...(status === 401 ? { signIn: "expired" } : {}),
      });
    }
  }

  return { fetch, ensureRun, requestAgent };
}

export { basicHeaders };
