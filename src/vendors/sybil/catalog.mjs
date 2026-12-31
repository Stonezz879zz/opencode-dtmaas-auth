// Built-in Sybil model metadata and capability heuristics.
//
// GET /v1/models is public and returns only id / owned_by / context_length /
// native_preview / unbilled (plus modality / endpoints / availability for the
// upcoming image & video models). Display names and capability flags for the
// featured models are kept here; unknown ids still appear with heuristic
// capabilities and the live context_length.

import { isObject } from "../../shared/util.mjs";

const RAW_MODEL_SPECS = [
  {
    id: "Qwen/Qwen3-8B",
    name: "Qwen3 8B",
    context: 40_960,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "zai-org/GLM-5.3-Flash",
    name: "GLM 5.3 Flash",
    context: 262_144,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    context: 262_144,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "MiniMaxAI/MiniMax-M3.1-Flash",
    name: "MiniMax M3.1 Flash",
    context: 524_288,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "deepseek-ai/DeepSeek-V4-Flash",
    name: "DeepSeek V4 Flash",
    context: 262_144,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16",
    name: "Nemotron 3.5 Super VL",
    context: 1_048_576,
    reasoning: false,
    tool: true,
    vision: true,
  },
  {
    id: "Qwen/Qwen3.5-35B-A3B-FP8",
    name: "Qwen3.5 35B A3B",
    context: 262_144,
    reasoning: true,
    tool: true,
    vision: false,
  },
  {
    id: "openai/gpt-oss-120b",
    name: "gpt-oss 120B",
    context: 131_072,
    reasoning: true,
    tool: true,
    vision: false,
  },
];

export const MODEL_SPECS = new Map();

for (const raw of RAW_MODEL_SPECS) {
  MODEL_SPECS.set(
    raw.id.toLowerCase(),
    Object.freeze({
      id: raw.id,
      name: raw.name,
      context: raw.context || 0,
      output: raw.output || 0,
      reasoning: Boolean(raw.reasoning),
      tool: raw.tool !== false,
      structured: Boolean(raw.structured),
      vision: Boolean(raw.vision),
    }),
  );
}

export const FEATURED_MODEL_IDS = Object.freeze(RAW_MODEL_SPECS.map((spec) => spec.id));

export function lookupModelSpec(id) {
  if (typeof id !== "string" || !id.trim()) return undefined;
  return MODEL_SPECS.get(id.trim().toLowerCase());
}

const NON_CHAT_ID_PATTERNS = [/embedding/i, /rerank/i, /-tts(-|$)/i, /-asr(-|$)/i, /whisper/i, /speech/i];

function chatEndpoints(endpoints) {
  return endpoints.some((endpoint) => {
    const path = String(endpoint ?? "").trim().toLowerCase();
    return (
      path.endsWith("/chat/completions") ||
      path.endsWith("/completions") ||
      path.endsWith("/responses") ||
      path.endsWith("/messages")
    );
  });
}

/**
 * Non-chat detection from the live /models item:
 *  - modality is present and is not "text" (image / video / audio);
 *  - endpoints is present and none of them is a chat/completion endpoint;
 *  - availability is "coming_soon" (not callable yet);
 *  - id matches a known embedding / rerank / speech pattern.
 * Unknown chat-looking ids are kept conservatively.
 */
export function isKnownNonChat(item) {
  if (!isObject(item)) return false;
  const id = String(item.id ?? item.model ?? "").trim();
  if (NON_CHAT_ID_PATTERNS.some((pattern) => pattern.test(id))) return true;
  const modality = typeof item.modality === "string" ? item.modality.trim().toLowerCase() : "";
  if (modality && modality !== "text") return true;
  const endpoints = Array.isArray(item.endpoints) ? item.endpoints : [];
  if (endpoints.length && !chatEndpoints(endpoints)) return true;
  const availability = typeof item.availability === "string" ? item.availability.trim().toLowerCase() : "";
  if (availability === "coming_soon") return true;
  return false;
}

/** Heuristic capability flags for ids that are not in MODEL_SPECS. */
export function inferCapabilities(id) {
  const text = String(id ?? "");
  const vision = /(?:^|[-_/])(?:vl|vision|ocr)(?:$|[-_/])|gemma-4|ui-tars|paddleocr|dots\.ocr/i.test(text);
  const reasoning =
    /reasoning|thinking|qwq|deepseek-r1|deepseek-v4|glm-5|qwen3|gpt-oss|mimo-v2\.6|nemotron-3\.5|o11y|flint|north-alpha/i.test(
      text,
    );
  const tool = !/ocr/i.test(text);
  return { vision, reasoning, tool };
}

/** Human-readable name: built-in spec first, otherwise a cleaned tail of the model id. */
export function displayNameOf(id) {
  const trimmed = String(id ?? "").trim();
  if (!trimmed) return "";
  const spec = lookupModelSpec(trimmed);
  if (spec?.name) return spec.name;
  const tail = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
  const cleaned = tail.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || trimmed;
}
