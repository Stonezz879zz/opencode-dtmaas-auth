// Shared constants for the WPS 灵犀 (lingxi.wps.cn) provider.

export const ID = "wps-lingxi";
export const NAME = "WPS 灵犀";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const BASE = "https://lingxi.wps.cn";
export const KDOCS_BASE = "https://lingxi.kdocs.cn";
export const WEBSITE = "https://lingxi.wps.cn/";
export const LOGIN_URL = "https://lingxi.wps.cn/";
export const FREE_TAG = "免费";

export const AGENT_SESSIONS_PATH = "/api/aioffice/v1/cowork/sessions";
export const AGENT_RUNS_PATH = "/api/public/v1/credits/runs";
export const AGENT_CHAT_PATH = "/api/public/v1/agent-runtime/chat/completions";
export const TASKS_PATH = "/api/public/v1/tasks";
export const BALANCE_PATH = "/api/public/v1/credits/balance";
export const PLANS_PATH = "/api/aioffice/v1/sessions/plans";
export const PROFILE_PATH = "/api/public/v1/account/profile";

export const CLIENT_TYPE = "lingxi_claw";
export const CLIENT_LANG = "zh-CN";
export const RUN_TTL_MS = 60 * 60 * 1000;
export const TEMP_CREDIT_WINDOW_MS = 15 * 24 * 3600 * 1000;
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_TIMEOUT_LONG_MS = 240_000;

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIj4gPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjM0IwNzY0Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjOTMzM0VBIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzMCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4wOCIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTA4IiByPSIyNCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4xIi8+PHRleHQgeD0iNjQiIHk9IjgyIiBmb250LWZhbWlseT0iU2Vnb2UgVUksQXJpYWwsc2Fucy1zZXJpZiIgZm9udC1zaXplPSI0NiIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI0YzRThGRiI+TFg8L3RleHQ+PC9zdmc+";

export const DEFAULT_MODELS = Object.freeze([
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 1048576, multiplier: "0.12x", reasoning: true, vision: true },
  { id: "deepseek-v4-flash-0731", name: "DeepSeek V4 Flash", context: 1048576, multiplier: "0.09x", reasoning: true, vision: false },
  { id: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro", context: 1048576, multiplier: "0.40x", reasoning: true, vision: false },
  { id: "kimi-k3", name: "Kimi-K3", context: 1048576, multiplier: "1.60x", reasoning: true, vision: true },
  { id: "GLM-5.3", name: "GLM-5.3", context: 1048576, multiplier: "0.75x", reasoning: true, vision: false },
  { id: "GLM-5.3-Flash", name: "GLM-5.3-Flash", context: 1048576, multiplier: "0.11x", reasoning: true, vision: true },
  { id: "qwen3.8_max", name: "Qwen3.8-Max", context: 1048576, multiplier: "0.80x", reasoning: true, vision: true },
  { id: "qwen3.8_flash", name: "Qwen3.8-Flash", context: 1048576, multiplier: "0.08x", reasoning: true, vision: true },
  { id: "minimax_m3", name: "MiniMax-M3", context: 1048576, multiplier: "0.20x", reasoning: false, vision: true },
  { id: "doubao_seed_2_1_pro_260628", name: "Doubao-Seed-2.1 Pro", context: 262144, multiplier: "0.50x", reasoning: true, vision: true },
  { id: "mimo-v2.6-pro", name: "Xiaomi MiMo-V2.6 Pro", context: 1048576, multiplier: "0.10x", reasoning: false, vision: true },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  browserPath: "",
  browserPollMs: 1_000,
  browserLoginTimeoutMs: 300_000,
});
