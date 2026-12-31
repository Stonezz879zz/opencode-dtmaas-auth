// Built-in TokenHub language-model metadata and non-chat filtering.
// Values follow the official TokenHub model list (context / max output tokens,
// reasoning and image-input support). The live /v1/models call remains the
// source of truth for which models exist; this catalog enriches display fields
// when the control-plane DescribeModelList cannot be used (e.g. API-key-only).

const SPECS = new Map();

function add(id, name, context, output, { reasoning = false, vision = false, structured = false, tool = true } = {}) {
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
  return spec;
}

function alias(aliasId, targetId) {
  const spec = SPECS.get(targetId.toLowerCase());
  if (spec) SPECS.set(aliasId.toLowerCase(), { ...spec, id: aliasId });
}

// Tencent Hunyuan
add("hy4-flash", "Hy4 flash", 1_000_000, 64_000, { reasoning: true, vision: true, structured: true });
add("hy4", "Hy4", 1_000_000, 64_000, { reasoning: true, vision: true, structured: true });
add("hy4-preview", "Hy4 preview", 1_000_000, 64_000, { reasoning: true, structured: true });
add("hy3", "Hy3", 256_000, 128_000, { reasoning: true, structured: true });
alias("hy3-preview", "hy3");
alias("hy3-202608", "hy3");
add("hy-mt3-pro", "Hy-MT3-Pro", 8_000, 4_000);
add("hy-mt3-plus", "Hy-MT3-Plus", 8_000, 4_000);
add("hy-mt3-lite", "Hy-MT3-Lite", 8_000, 4_000);
alias("hy-mt2-pro", "hy-mt3-pro");
alias("hy-mt2-plus", "hy-mt3-plus");
alias("hy-mt2-lite", "hy-mt3-lite");
add("hunyuan-role-latest", "Hy-Role-Latest", 32_000, 4_000);
add("hy-role", "Hy-Role", 32_000, 4_000);

// DeepSeek
add("deepseek-v4.1-flash-economy", "DeepSeek V4.1 Flash 经济版", 1_000_000, 384_000, {
  reasoning: true,
  vision: true,
  structured: true,
});
add("deepseek/deepseek-flash", "DeepSeek-V4.1-Flash 原厂直供", 1_000_000, 384_000, {
  reasoning: true,
  vision: true,
  structured: true,
});
for (const id of ["deepseek-v4-flash-202605", "deepseek/deepseek-v4-flash-0731", "deepseek/deepseek-v4-flash"]) {
  add(id, "DeepSeek-V4-Flash 原厂直供", 1_000_000, 384_000, { reasoning: true, vision: true, structured: true });
}
for (const id of ["deepseek-v4-pro-202606", "deepseek/deepseek-v4-pro-0813", "deepseek/deepseek-v4-pro"]) {
  add(id, "DeepSeek-V4-Pro 原厂直供", 1_000_000, 384_000, { reasoning: true, structured: true });
}
add("deepseek/deepseek-v4-flash-vision-exp", "DeepSeek-V4-Flash-Vision-Exp 原厂直供", 1_000_000, 384_000, {
  reasoning: true,
  vision: true,
  structured: true,
});
for (const id of ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1017", "deepseek-v4.1-flash"]) {
  add(id, "DeepSeek-V4.1-Flash", 1_000_000, 384_000, { reasoning: true, vision: true, structured: true });
}
for (const id of ["deepseek-v4-pro-0813", "deepseek-v4-pro"]) {
  add(id, "DeepSeek-V4-Pro", 1_000_000, 384_000, { reasoning: true, structured: true });
}
alias("deepseek-v4-flash-0731", "deepseek/deepseek-v4-flash");
alias("deepseek-v4-flash", "deepseek/deepseek-v4-flash");
alias("deepseek-v4-pro-202606", "deepseek/deepseek-v4-pro");
alias("deepseek-v4-pro-0813", "deepseek/deepseek-v4-pro");

// Zhipu GLM
add("glm-5.4", "GLM-5.4", 1_000_000, 128_000, { reasoning: true, vision: true, structured: true });
add("glm-5.3-flash", "GLM-5.3-Flash", 1_000_000, 128_000, { reasoning: true, vision: true, structured: true });
add("glm-5.3-flashx", "GLM-5.3-FlashX", 1_000_000, 128_000, { reasoning: true, vision: true, structured: true });
add("glm-5.3", "GLM-5.3", 1_000_000, 128_000, { reasoning: true, structured: true });
add("glm-5.2", "GLM-5.2", 1_000_000, 128_000, { reasoning: true, structured: true });
alias("glm-5-3", "glm-5.3");
alias("glm-5-2", "glm-5.2");

// Moonshot Kimi
for (const id of ["kimi-k3.1-pro-highspeed", "kimi-k3.1-pro", "kimi-k3", "kimi-k2.8-preview"]) {
  add(id, id.startsWith("kimi-k2.8") ? "Kimi K2.8 Preview" : id.startsWith("kimi-k3.1-pro-highspeed") ? "Kimi K3.1 Pro HighSpeed" : id === "kimi-k3.1-pro" ? "Kimi K3.1 Pro" : "Kimi K3", 1_000_000, 1_000_000, {
    reasoning: true,
    vision: true,
    structured: true,
  });
}
for (const id of ["kimi-k2.7-code-highspeed", "kimi-k2.7-code"]) {
  add(id, id.endsWith("highspeed") ? "Kimi K2.7 Code HighSpeed" : "Kimi K2.7 Code", 256_000, 256_000, {
    reasoning: true,
    vision: true,
    structured: true,
  });
}
add("kimi-k2.6", "Kimi-K2.6", 256_000, 256_000, { reasoning: true, vision: true, structured: true });
add("kimi-k2.5", "Kimi-K2.5", 256_000, 256_000, { reasoning: true, vision: true, structured: true });

// MiniMax
add("minimax-m4-highspeed", "MiniMax-M4-Highspeed", 1_000_000, 256_000, { reasoning: true, vision: true });
add("minimax-m4", "MiniMax-M4", 1_000_000, 256_000, { reasoning: true, vision: true });
add("minimax-m3.1-flash", "MiniMax-M3.1-Flash", 1_000_000, 512_000, { reasoning: true, vision: true });
add("minimax-m3", "MiniMax-M3", 1_000_000, 512_000, { reasoning: true, vision: true });
alias("minimax-m-3-0", "minimax-m3");

// Xiaomi MiMo / StepFun
add("mimo-v2.6-pro", "MiMo-V2.6-Pro", 1_000_000, 128_000, { reasoning: true, vision: true, structured: true });
add("mimo-v2.6-flash", "MiMo-V2.6-Flash", 1_000_000, 128_000, { reasoning: true, vision: true, structured: true });
add("step-5", "Step 5", 1_000_000, 64_000, { reasoning: true, vision: true, structured: true });
add("step-5-preview", "Step 5 Preview", 1_000_000, 64_000, { reasoning: true, vision: true, structured: true });

// Token Plan Auto router (limits are resolved by the live catalog).
add("tc-code-latest", "Auto（Token Plan 智能路由）", 0, 0, { reasoning: true, tool: true });

export const MODEL_SPECS = SPECS;

export function lookupModelSpec(id) {
  if (typeof id !== "string" || !id.trim()) return undefined;
  return SPECS.get(id.trim().toLowerCase());
}

export function parseTokenCount(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/,/g, "");
  if (!text) return undefined;
  const match = /^([\d.]+)\s*([kKmM])$/.exec(text);
  if (match) {
    const base = Number(match[1]);
    if (!Number.isFinite(base) || base <= 0) return undefined;
    const multiplier = match[2].toLowerCase() === "m" ? 1_000_000 : 1_000;
    return Math.round(base * multiplier);
  }
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric);
  return undefined;
}

// Generation / embedding / audio model families cannot be called through Chat Completions.
const NON_CHAT_ID_PATTERNS = [
  /^kinfra-.*embedding/i,
  /(^|[-_/])embedding([-_/]|$)/i,
  /^hy-image/i,
  /^hy-3d/i,
  /^hy-video/i,
  /^hy-world/i,
  /^hy-asr/i,
  /^hy-tts/i,
  /^seedream-image/i,
  /^hidream-image/i,
  /^kling-image/i,
  /^kling-video/i,
  /^vidu-image/i,
  /^vidu-video/i,
  /^minimax-image/i,
  /^minimax-video/i,
  /^minimax-speech/i,
  /^minimax-music/i,
  /^pixverse-video/i,
  /^magi-video/i,
  /^yt-video/i,
  /^wand-vega-/i,
  /^(kl|vd)-video-/i,
  /-vision-video([-_.]|$)/i,
  /(^|[-_/])(decision|ocr)([-_/]|$)/i,
  /(^|[-_/])(text-to-speech|speech|tts|asr|music-generation|voice-clone)([-_/]|$)/i,
];

export function isKnownNonChat(id, cloudInfo) {
  const lower = String(id ?? "").toLowerCase();
  if (NON_CHAT_ID_PATTERNS.some((pattern) => pattern.test(lower))) return true;
  const type = String(cloudInfo?.ModelType ?? cloudInfo?.type ?? "").toLowerCase();
  if (type === "embedding" || type === "speech") return true;
  return false;
}

export function reasoningHeuristic(id) {
  const lower = String(id ?? "").toLowerCase();
  return /hy[34]|deepseek-v[34]|glm-5|kimi-k[23]|minimax-m[34]|mimo-v2|step-5|thinking|reasoner|qwq/.test(lower);
}
