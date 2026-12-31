// Built-in Bailian model metadata and non-chat filtering.
// The live GET {apiRoot}/api/v1/models response carries authoritative limits
// (model_info.context_window / max_output_tokens) and modalities for standard
// API keys; this catalog enriches Coding Plan / OpenAI-style lists and fills
// gaps when live metadata is missing.

const SPECS = new Map();

function add(id, name, context, output, { reasoning = false, vision = false, structured = true, tool = true } = {}) {
  const spec = Object.freeze({
    id,
    name,
    context: context || 0,
    output: output || 0,
    reasoning,
    vision,
    structured,
    tool,
  });
  SPECS.set(id.toLowerCase(), spec);
}

function alias(aliasId, targetId) {
  const spec = SPECS.get(targetId.toLowerCase());
  if (spec) SPECS.set(aliasId.toLowerCase(), { ...spec, id: aliasId });
}

// Alibaba Qwen
add("qwen4-max", "Qwen4-Max", 1_000_000, 0, { reasoning: true, vision: true });
add("qwen3.8-max", "Qwen3.8-Max", 131_072, 16_384, { reasoning: true });
add("qwen3.8-max-preview", "Qwen3.8-Max Preview", 0, 0, { reasoning: true });
add("qwen3.7-plus", "Qwen3.7-Plus", 1_000_000, 0, { reasoning: true, vision: true });
add("qwen3.6-plus", "Qwen3.6-Plus", 1_000_000, 0, { reasoning: true, vision: true });
add("qwen3.5-plus", "Qwen3.5-Plus", 1_000_000, 0, { reasoning: true, vision: true });
add("qwen3-max", "Qwen3-Max", 0, 0, { reasoning: true });
add("qwen3-max-2026-01-23", "Qwen3-Max (2026-01-23)", 0, 0, { reasoning: true });
add("qwen3-coder-plus", "Qwen3-Coder-Plus", 0, 0, { structured: true });
add("qwen3-coder-next", "Qwen3-Coder-Next", 0, 0, { structured: true });
add("qwen3-coder-flash", "Qwen3-Coder-Flash", 0, 0, { structured: true });
add("qwen-plus", "Qwen-Plus", 0, 0, { reasoning: true });
add("qwen-max", "Qwen-Max", 0, 0, { reasoning: true });
add("qwen-flash", "Qwen-Flash", 0, 0, { reasoning: true });
add("qwen-turbo", "Qwen-Turbo", 0, 0, { structured: false });
add("qwen3-vl-plus", "Qwen3-VL-Plus", 0, 0, { reasoning: true, vision: true });
add("qwen-vl-max", "Qwen-VL-Max", 0, 0, { reasoning: false, vision: true });
add("qwen-vl-plus", "Qwen-VL-Plus", 0, 0, { reasoning: false, vision: true });
add("qwen3.5-omni-plus", "Qwen3.5-Omni-Plus", 0, 0, { reasoning: true, vision: true });
add("qwen3.5-omni-flash", "Qwen3.5-Omni-Flash", 0, 0, { reasoning: true, vision: true });

// Third-party models hosted on Bailian
add("kimi-k2.5", "Kimi K2.5", 256_000, 0, { reasoning: true, vision: true });
add("glm-5", "GLM-5", 0, 0, { reasoning: true });
add("minimax-m2.5", "MiniMax-M2.5", 0, 0, { reasoning: true });
add("deepseek-v3.2", "DeepSeek-V3.2", 0, 0, { reasoning: true });
add("deepseek-v4-pro", "DeepSeek-V4-Pro", 0, 0, { reasoning: true });

// Coding Plan probe models (kept in sync with the live /v1/models list).
alias("qwen3.7-plus", "qwen3.7-plus");

export const MODEL_SPECS = SPECS;

export function lookupModelSpec(id) {
  if (typeof id !== "string" || !id.trim()) return undefined;
  return SPECS.get(id.trim().toLowerCase());
}

const NON_CHAT_PROVIDERS = new Set(["wan", "kling", "vidu", "pixverse", "tripo", "happyhorse", "happywan"]);
const CHAT_CAPABILITIES = new Set(["TG", "Reasoning", "VU", "Realtime-Chatting", "Multimodal-Omni", "Realtime-Omni"]);
const NON_CHAT_ID_PATTERNS = [
  /^wanx/,
  /^wan2/,
  /^wan-/,
  /^qwen-image/,
  /^qwen-audio/,
  /^qwen-tts/,
  /^qwen3-asr/,
  /^qwen3-tts/,
  /^cosyvoice/,
  /^paraformer/,
  /^sensevoice/,
  /^sambert/,
  /embedding/,
  /rerank/,
  /-tts(-|$)/,
  /-asr(-|$)/,
  /(^|[-_./])ocr([-_./]|$)/,
  /(^|[-_./])decision([-_./]|$)/,
];

/**
 * Uses the live capabilities[] / provider / model id to decide whether a model
 * is clearly not a chat model (image/video/3D/audio/embedding/rerank).
 * Unknown entries are kept conservatively.
 */
export function isKnownNonChat(item) {
  if (!item || typeof item !== "object") return false;
  const caps = Array.isArray(item.capabilities) ? item.capabilities.map((cap) => String(cap)) : [];
  if (caps.length && !caps.some((cap) => CHAT_CAPABILITIES.has(cap))) return true;
  const provider = String(item.provider ?? "").trim().toLowerCase();
  if (provider && NON_CHAT_PROVIDERS.has(provider)) return true;
  const id = String(item.model ?? item.id ?? "").trim().toLowerCase();
  return NON_CHAT_ID_PATTERNS.some((pattern) => pattern.test(id));
}
