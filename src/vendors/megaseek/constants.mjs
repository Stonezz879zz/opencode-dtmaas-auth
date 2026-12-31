// Shared constants for the MegaSeek provider.

export const ID = "megaseek";
export const NAME = "MegaSeek";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-megaseek/0.1.0";

export const ORIGIN = "https://megaseek.dev";
export const BASE = "https://api.megaseek.dev/v1";
export const WEBSITE = `${ORIGIN}/`;
export const KEYS_URL = `${ORIGIN}/dashboard`;

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMEVBNUE0Ii8+PHN0b3Agb2Zmc2V0PSIwLjU1IiBzdG9wLWNvbG9yPSIjMjU2M0VCIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMUUxQjRCIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzNCIgZmlsbD0iI0ZGRkZGRiIgb3BhY2l0eT0iMC4xMCIvPjxjaXJjbGUgY3g9IjE4IiBjeT0iMTEwIiByPSIzMCIgZmlsbD0iIzdERDNGQyIgb3BhY2l0eT0iMC4xNiIvPjxwYXRoIGQ9Ik0zMCA5MlY0NGwzNCAyOCAzNC0yOHY0OCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRkZGRkZGIiBzdHJva2Utd2lkdGg9IjEyIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48Y2lyY2xlIGN4PSI2NCIgY3k9IjcyIiByPSI3IiBmaWxsPSIjN0REM0ZDIi8+PC9zdmc+";

// One chat model on the public catalog (checked 2026-12-22): DeepSeek V4.1
// Flash, 200K context. MegaSeek publishes no output-token cap; 64K matches
// the same model's cap on the sister relay and is used as a ceiling note only.
export const CHAT_MODEL = "deepseek-v4.1-flash";
export const CHAT_MODEL_NAME = "DeepSeek V4.1 Flash";
export const CHAT_CONTEXT = 200_000;
export const CHAT_OUTPUT = 65_536;

// Free plan limits (public catalog): 100M tokens per UTC day, 10 RPM,
// 3 concurrent requests per account.
export const MAX_CONCURRENCY = 3;
export const RPM = 10;
export const BASE_DAILY_TOKENS = 100_000_000;

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  seedUsage: true,
  validateKeyOnLogin: true,
});

export const AUTH_OPTION_SPECS = Object.freeze([
  {
    key: "seed_usage",
    label: "自动探测今日用量",
    description:
      "登录后及每个新 UTC 日首次读取用量时发一条 max_tokens=1 的最小请求，从响应头 x-quota-* 取官方配额快照（约几百 tokens 开销）。关闭后需等首次真实请求才显示用量。",
    default: true,
    placement: "top",
  },
]);

export const OPTION_KEYS = Object.freeze(AUTH_OPTION_SPECS.map((spec) => spec.key));
