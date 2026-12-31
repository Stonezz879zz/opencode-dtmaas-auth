// Built-in MegaSeek model metadata.
//
// The public catalog lists one chat model: deepseek-v4.1-flash, 200K context.
// Unknown ids returned by GET /v1/models borrow the chat model's shape so a
// model added upstream still appears before the next plugin release.

import { CHAT_CONTEXT, CHAT_MODEL, CHAT_MODEL_NAME, CHAT_OUTPUT } from "./constants.mjs";

function add(id, name, context, output, { reasoning = false, tool = true, structured = false, vision = false } = {}) {
  const spec = Object.freeze({
    id,
    name,
    context: context || 0,
    output: output || 0,
    reasoning,
    tool,
    structured,
    vision,
  });
  MODEL_SPECS.set(id.toLowerCase(), spec);
}

export const MODEL_SPECS = new Map();

add(CHAT_MODEL, CHAT_MODEL_NAME, CHAT_CONTEXT, CHAT_OUTPUT, { tool: true });

export function lookupModelSpec(id) {
  if (typeof id !== "string" || !id.trim()) return undefined;
  return MODEL_SPECS.get(id.trim().toLowerCase());
}

const NON_CHAT_ID_PATTERNS = [/embedding/i, /rerank/i, /-tts(-|$)/i, /-asr(-|$)/i, /speech/i, /audio/i];

/**
 * MegaSeek serves chat models only; these patterns guard against a listing
 * that ever adds a non-chat endpoint. Unknown entries are kept conservatively.
 */
export function isKnownNonChat(item) {
  if (!item || typeof item !== "object") return false;
  const id = String(item.id ?? item.model ?? "").trim();
  return NON_CHAT_ID_PATTERNS.some((pattern) => pattern.test(id));
}
