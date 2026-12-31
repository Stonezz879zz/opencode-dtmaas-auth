// Shared constants for the SenseNova (商汤日日新 Token Plan) provider.

export const ID = "sensenova";
export const NAME = "SenseNova";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-sensenova/0.1.0";

export const ORIGIN = "https://platform.sensenova.cn";
export const BASE = "https://token.sensenova.cn/v1";
export const WEBSITE = `${ORIGIN}/`;
export const KEYS_URL = `${ORIGIN}/console/api-key`;
export const CONSOLE_CLIENT_ID = "nova";
export const IAM_BY_HOST = Object.freeze({
  "platform.sensenova.cn": "https://iam.sensecoreapi.cn/iam/authn",
  "nova.sensecore.tech": "https://iam.sensecoreapi.tech/iam/authn",
});

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMEIyNTQ1Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMUU4OEU1Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzMCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4wOCIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTA4IiByPSIyNCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4xIi8+PHRleHQgeD0iNjQiIHk9IjgyIiBmb250LWZhbWlseT0iU2Vnb2UgVUksQXJpYWwsc2Fucy1zZXJpZiIgZm9udC1zaXplPSI0NiIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI0UzRjJGRCI+U048L3RleHQ+PC9zdmc+";

export const DEFAULT_CONTEXT = 131_072;
export const DEFAULT_OUTPUT = 32_768;
export const FREE_TAG = "免费";

// Measured output ceilings (the catalogue under-reports some of them).
export const MEASURED_OUTPUT_LIMITS = Object.freeze({
  "deepseek-flash": 393216,
  "deepseek-v4.1-flash": 393216,
  "deepseek-v4-flash": 384000,
  "glm-5.2": 131072,
  "sensenova-6.8-flash-lite": 65536,
});

export const FALLBACK_MODELS = Object.freeze([
  { id: "sensenova-6.8-flash-lite", name: "SenseNova 6.8 Flash Lite", contextLength: 262144, maxOutput: 65536, input: ["text", "image"], tools: true, reasoning: true },
  { id: "deepseek-flash", name: "DeepSeek Flash", contextLength: 1048576, maxOutput: 393216, input: ["text"], tools: true, reasoning: true },
  { id: "glm-5.2", name: "GLM 5.2", contextLength: 1048576, maxOutput: 131072, input: ["text"], tools: true, reasoning: true },
  { id: "kimi-k3", name: "Kimi K3", contextLength: 1048576, maxOutput: 65536, input: ["text"], tools: true, reasoning: true },
]);

export const DEFAULT_TIMEOUT_MS = 20_000;
export const QUOTA_TTL_MS = 60_000;
export const BROWSER_LOGIN_TIMEOUT_MS = 300_000;
export const BROWSER_POLL_MS = 1_000;

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  consoleOrigin: ORIGIN,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  quotaTtlMs: QUOTA_TTL_MS,
  browserPollMs: BROWSER_POLL_MS,
  browserLoginTimeoutMs: BROWSER_LOGIN_TIMEOUT_MS,
});
