// QwenWork SSE envelope decoder and OpenAI-compatible chunk encoder.
//
// Upstream `agent_chat_generation` returns `text/event-stream` where each
// `data:` frame is an outer envelope:
//   {"headers":{...},"body":"{\"choices\":[{\"delta\":{...}}]}",
//    "statusCodeValue":200,"statusCode":"OK"}
// The `body` string may itself be COSY-encoded. Tool calls arrive as standard
// OpenAI delta fragments, and token usage arrives as `usage` or `raw_usage`.
//
// Adapted from dsh-qwenwork-connect (MIT); see docs/vendors/qwenwork-LICENSE.

import { decodeBody, looksEncoded } from "./cosy.mjs";
import { isObject } from "../../shared/util.mjs";

const MAX_BUFFER = 8 * 1024 * 1024;

export function extractData(line) {
  if (line === "" || line.startsWith(":")) return null;
  if (!line.startsWith("data:")) return null;
  let payload = line.slice(5);
  if (payload.startsWith(" ")) payload = payload.slice(1);
  return payload.trim();
}

export function parseRawUsage(rawUsage) {
  if (!isObject(rawUsage)) return null;
  const data = isObject(rawUsage.data) ? rawUsage.data : rawUsage;
  const count = (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const prompt = count(data.prompt_tokens);
  const completion = count(data.completion_tokens);
  const total = count(data.total_tokens);
  if (prompt === null && completion === null && total === null) return null;
  const usage = {
    prompt_tokens: prompt ?? 0,
    completion_tokens: completion ?? 0,
    total_tokens: total ?? (prompt ?? 0) + (completion ?? 0),
  };
  const cached = count(data.prompt_tokens_details?.cached_tokens);
  if (cached !== null && cached > 0) usage.prompt_tokens_details = { cached_tokens: cached };
  return usage;
}

export function parseFrame(payload) {
  if (typeof payload !== "string") return { kind: "skip" };
  const text = payload.startsWith("data:") ? payload.slice(5).trim() : payload.trim();
  if (!text || text === "[DONE]") return { kind: "skip" };
  let outer;
  try {
    outer = JSON.parse(text);
  } catch {
    return { kind: "skip" };
  }
  if (!isObject(outer)) return { kind: "skip" };

  const status = typeof outer.statusCodeValue === "number" ? outer.statusCodeValue : null;
  if (status !== null && status >= 400) {
    return { kind: "error", error: { status, message: failureMessage(outer.body) } };
  }

  let inner = outer.body;
  if (typeof inner === "string") {
    let decoded = inner;
    if (looksEncoded(decoded)) {
      try {
        decoded = decodeBody(decoded).trim();
      } catch {
        return { kind: "skip" };
      }
    }
    try {
      inner = JSON.parse(decoded);
    } catch {
      return { kind: "skip" };
    }
  }
  if (!isObject(inner)) return { kind: "skip" };

  if (inner.code !== undefined && inner.code !== null && inner.message !== undefined) {
    return {
      kind: "error",
      error: { code: String(inner.code), message: String(inner.message) },
    };
  }

  const rawUsage =
    inner.usage !== undefined && inner.usage !== null && parseRawUsage(inner.usage) !== null
      ? inner.usage
      : inner.raw_usage;
  const usage = parseRawUsage(rawUsage);
  const choice = Array.isArray(inner.choices) ? inner.choices[0] : undefined;
  if (!isObject(choice)) {
    return usage ? { kind: "chunk", delta: {}, finishReason: null, usage } : { kind: "skip" };
  }

  const rawDelta = isObject(choice.delta) ? choice.delta : {};
  const delta = {};
  if (typeof rawDelta.content === "string" && rawDelta.content !== "") delta.content = rawDelta.content;
  if (typeof rawDelta.reasoning_content === "string" && rawDelta.reasoning_content !== "") {
    delta.reasoning = rawDelta.reasoning_content;
  }
  if (Array.isArray(rawDelta.tool_calls) && rawDelta.tool_calls.length > 0) {
    delta.tool_calls = rawDelta.tool_calls;
  }
  return {
    kind: "chunk",
    delta,
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    ...(usage ? { usage } : {}),
  };
}

function failureMessage(body) {
  if (typeof body === "string") {
    try {
      const json = JSON.parse(looksEncoded(body) ? decodeBody(body) : body);
      return String(json?.message ?? json?.error?.message ?? body).slice(0, 500);
    } catch {
      return body.slice(0, 500);
    }
  }
  if (isObject(body)) return String(body.message ?? body.error?.message ?? JSON.stringify(body)).slice(0, 500);
  return "QwenWork 上游请求失败";
}

/** Keeps parallel tool calls from colliding on upstream index 0. */
export function createToolCallIndexNormalizer() {
  const byId = new Map();
  const byUpstreamIndex = new Map();
  let next = 0;
  return function normalize(toolCalls) {
    if (!Array.isArray(toolCalls)) return toolCalls;
    for (const tc of toolCalls) {
      if (!isObject(tc)) continue;
      const upstreamIndex = typeof tc.index === "number" && Number.isFinite(tc.index) ? tc.index : 0;
      const id = typeof tc.id === "string" && tc.id !== "" ? tc.id : null;
      if (id !== null) {
        let normalized = byId.get(id);
        if (normalized === undefined) {
          normalized = next;
          next += 1;
          byId.set(id, normalized);
        }
        byUpstreamIndex.set(upstreamIndex, normalized);
        tc.index = normalized;
      } else {
        tc.index = byUpstreamIndex.get(upstreamIndex) ?? upstreamIndex;
      }
    }
    return toolCalls;
  };
}

export function encodeOpenAiChunk({ id, created, model, delta, finishReason = null, usage }) {
  const out = {};
  if (delta?.content !== undefined) out.content = delta.content;
  if (delta?.reasoning !== undefined) out.reasoning_content = delta.reasoning;
  if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
    out.tool_calls = delta.tool_calls;
  }
  if (Object.keys(out).length === 0 && finishReason === null && !usage) out.role = "assistant";
  const chunk = {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: out, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/**
 * Turns an upstream SSE Response into an OpenAI-compatible SSE Response.
 * Non-stream requests use `aggregateStream` instead.
 */
export async function transformStream(response, { model, id, created, signal }) {
  const normalizeToolCalls = createToolCallIndexNormalizer();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("QwenWork 上游没有返回流式响应体");

  const body = new ReadableStream({
    async start(controller) {
      let buffer = "";
      let emitted = false;
      let ended = false;
      const emit = (text) => {
        emitted = true;
        controller.enqueue(encoder.encode(text));
      };
      const handleLine = (line) => {
        if (ended) return;
        const payload = extractData(line);
        if (payload === null) return;
        if (payload === "[DONE]") {
          ended = true;
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          return;
        }
        const frame = parseFrame(payload);
        if (frame.kind === "error") {
          const err = new Error(frame.error.message || "QwenWork 上游流错误");
          err.status = frame.error.status;
          err.code = frame.error.code;
          throw err;
        }
        if (frame.kind !== "chunk") return;
        const delta = { ...frame.delta };
        if (delta.tool_calls) delta.tool_calls = normalizeToolCalls(delta.tool_calls);
        emit(
          encodeOpenAiChunk({
            id,
            created,
            model,
            delta,
            finishReason: frame.finishReason,
            usage: frame.usage,
          }),
        );
      };
      try {
        while (true) {
          if (signal?.aborted) throw signal.reason ?? new Error("请求已取消");
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > MAX_BUFFER) {
            buffer = "";
            throw new Error("QwenWork 上游 SSE 缓冲超过上限");
          }
          while (true) {
            const nl = buffer.indexOf("\n");
            if (nl === -1) break;
            let line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            if (line.endsWith("\r")) line = line.slice(0, -1);
            handleLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleLine(buffer);
        if (!ended) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        try {
          if (emitted) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  error: { message: String(error?.message ?? error).slice(0, 500), type: "upstream_error" },
                })}\n\ndata: [DONE]\n\n`,
              ),
            );
            controller.close();
          } else {
            controller.error(error);
          }
        } catch {
          /* already closed */
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* ignore */
        }
      }
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

/** Collects an upstream SSE stream into one OpenAI `chat.completion` object. */
export async function aggregateStream(response, { model, id, created }) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("QwenWork 上游没有返回流式响应体");
  const decoder = new TextDecoder("utf-8");
  const normalizeToolCalls = createToolCallIndexNormalizer();
  let buffer = "";
  let content = "";
  let reasoning = "";
  let finishReason = "stop";
  let usage = null;
  const toolCalls = new Map();

  const handleLine = (line) => {
    const payload = extractData(line);
    if (payload === null || payload === "[DONE]") return;
    const frame = parseFrame(payload);
    if (frame.kind === "error") {
      const err = new Error(frame.error.message || "QwenWork 上游流错误");
      err.status = frame.error.status;
      err.code = frame.error.code;
      throw err;
    }
    if (frame.kind !== "chunk") return;
    if (frame.delta?.content) content += frame.delta.content;
    if (frame.delta?.reasoning) reasoning += frame.delta.reasoning;
    if (frame.finishReason) finishReason = frame.finishReason;
    if (frame.usage) usage = frame.usage;
    if (frame.delta?.tool_calls) {
      for (const tc of normalizeToolCalls(frame.delta.tool_calls)) {
        if (!isObject(tc)) continue;
        const index = typeof tc.index === "number" ? tc.index : 0;
        const prev = toolCalls.get(index) ?? { index, id: "", type: "function", function: { name: "", arguments: "" } };
        if (tc.id) prev.id = tc.id;
        if (tc.type) prev.type = tc.type;
        if (tc.function?.name) prev.function.name += tc.function.name;
        if (tc.function?.arguments) prev.function.arguments += tc.function.arguments;
        toolCalls.set(index, prev);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_BUFFER) throw new Error("QwenWork 上游 SSE 缓冲超过上限");
      while (true) {
        const nl = buffer.indexOf("\n");
        if (nl === -1) break;
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        handleLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  const message = { role: "assistant", content: content || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size) message.tool_calls = [...toolCalls.values()].sort((a, b) => a.index - b.index);
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
}
