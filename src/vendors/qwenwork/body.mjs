// Maps an OpenAI chat/completions request onto QwenWork's infer body.
//
// QwenWork's desktop gateway expects a 21-key JSON envelope with `messages`
// at the top level, `business.product: "qoder_work"` (absence causes 503),
// `chat_context.text` mirroring the last user message, and `tools` passed
// through verbatim for native function calling.

import { createHash, randomUUID } from "node:crypto";
import { isObject } from "../../shared/util.mjs";
import { stripModelPrefix } from "../../shared/gateway.mjs";
import { MAX_INPUT_TOKENS, MAX_OUTPUT_TOKENS, SITE_CN } from "./sites.mjs";

export const CLIENT_METADATA = Object.freeze({
  client_type: "6",
  business_product: "qoder_work",
  business_type: "agent",
  scene: "assistant",
});

export function normalizeModelKey(model, providerId, siteId) {
  const bare = stripModelPrefix(model, providerId);
  if (typeof bare !== "string") return bare;
  const key = bare.trim();
  // The .cn catalogue exposes `flash` as upstream key; some clients remember
  // the display alias `qwen3.8-flash`.
  if (siteId === SITE_CN && key === "qwen3.8-flash") return "flash";
  return key;
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => isObject(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

export function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isObject(message) || message.role !== "user") continue;
    const text = textOfContent(message.content);
    if (text) return text;
  }
  return "";
}

export function collectImageUrls(messages) {
  const urls = [];
  if (!Array.isArray(messages)) return urls;
  for (const message of messages) {
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isObject(part)) continue;
      const raw = part.type === "image_url" ? (part.image_url?.url ?? part.image_url) : part.url;
      if (typeof raw === "string" && raw.trim()) urls.push(raw);
    }
  }
  return urls;
}

/** Maps OpenAI messages, preserving multimodal content parts and tools. */
export function mapMessages(body) {
  if (!Array.isArray(body?.messages)) return [];
  return body.messages
    .filter((message) => isObject(message))
    .map((message) => ({
      ...message,
      role: message.role === "developer" ? "system" : message.role,
    }));
}

export function deriveSessionId(body) {
  if (typeof body?.user === "string" && body.user.trim()) {
    return `user-${createHash("sha256").update(body.user).digest("hex").slice(0, 16)}`;
  }
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const seed = messages
    .map((m) => `${isObject(m) ? m.role ?? "" : ""}:${textOfContent(isObject(m) ? m.content : "")}`)
    .join("\n");
  return `sess-${createHash("sha256").update(seed).digest("hex").slice(0, 24)}`;
}

export function buildInferBody({
  body,
  modelKey,
  siteId,
  spec = {},
  requestId,
  sessionId,
} = {}) {
  const messages = mapMessages(body);
  const text = lastUserText(messages);
  const imageUrls = collectImageUrls(messages);
  const id = requestId || randomUUID();
  const maxOutput = Math.min(
    MAX_OUTPUT_TOKENS,
    Math.max(1, Math.trunc(Number(body?.max_tokens ?? body?.max_completion_tokens ?? MAX_OUTPUT_TOKENS) || MAX_OUTPUT_TOKENS)),
  );
  const isVl = spec.vision !== false;
  const isReasoning = spec.reasoning === true;
  const modelFormat =
    typeof spec?.apiFormat === "string" && spec.apiFormat.trim() ? spec.apiFormat.trim() : "openai";
  const contextWindow = Math.min(
    MAX_INPUT_TOKENS,
    Math.max(1, Math.trunc(Number(spec?.limit?.context ?? MAX_INPUT_TOKENS) || MAX_INPUT_TOKENS)),
  );

  return JSON.stringify({
    request_id: id,
    request_set_id: id,
    chat_record_id: id,
    session_id: sessionId || deriveSessionId(body),
    stream: true,
    chat_task: "FREE_INPUT",
    chat_context: {
      text,
      features: [],
      extra: {
        context: [],
        modelConfig: { key: modelKey, source: "system", is_reasoning: isReasoning },
        originalContent: text,
      },
      chatPrompt: "",
      imageUrls: imageUrls.length > 0 ? imageUrls : null,
    },
    is_reply: true,
    is_retry: false,
    source: 1,
    version: "3",
    agent_id: "agent_common",
    task_id: "common",
    session_type: "qoder_work",
    aliyun_user_type: "",
    model_config: {
      key: modelKey,
      display_name: modelKey,
      model: "",
      format: modelFormat,
      is_vl: isVl,
      is_reasoning: isReasoning,
      api_key: "",
      url: "",
      source: "system",
      max_input_tokens: contextWindow,
    },
    system: [],
    messages,
    tools: Array.isArray(body?.tools) ? body.tools : [],
    parameters: {
      enable_thinking: true,
      max_tokens: maxOutput,
      context_length: contextWindow,
    },
    business: {
      product: CLIENT_METADATA.business_product,
      type: CLIENT_METADATA.business_type,
      stage: "init",
    },
  });
}
