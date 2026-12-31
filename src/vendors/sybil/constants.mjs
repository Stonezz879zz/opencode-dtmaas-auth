// Shared constants for the Sybil provider.

export const ID = "sybil";
export const NAME = "Sybil";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-sybil/0.1.0";

export const ORIGIN = "https://sybil.com";
export const BASE = "https://api.hub.sybil.com/v1";
export const WEBSITE = `${ORIGIN}/`;
export const KEYS_URL = `${ORIGIN}/keys`;
export const DOCS_URL = `${ORIGIN}/docs`;
export const BROWSER_LOGIN_URL = KEYS_URL;

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+CiAgPGRlZnM+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+CiAgICAgIDxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzBCMTIyMCIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjAuNTUiIHN0b3AtY29sb3I9IiMxMjNCNEEiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMEVBNUE0Ii8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogIDwvZGVmcz4KICA8cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2JnKSIvPgogIDxjaXJjbGUgY3g9IjEwNCIgY3k9IjIwIiByPSIzNCIgZmlsbD0iI0ZGRkZGRiIgb3BhY2l0eT0iMC4wOCIvPgogIDxjaXJjbGUgY3g9IjE4IiBjeT0iMTEwIiByPSIyOCIgZmlsbD0iIzVFRUFENCIgb3BhY2l0eT0iMC4xNiIvPgogIDxwYXRoIGQ9Ik04NCAzOGMtNi02LTE2LTktMjUtOS0xNyAwLTI5IDktMjkgMjMgMCAxMyA5IDE5IDI1IDIzIDE0IDMgMjAgNiAyMCAxMyAwIDctNyAxMS0xNyAxMS0xMCAwLTE5LTQtMjYtMTEiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI0U2RkZGQSIgc3Ryb2tlLXdpZHRoPSIxMSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIi8+CiAgPGNpcmNsZSBjeD0iOTYiIGN5PSI5NCIgcj0iOCIgZmlsbD0iIzVFRUFENCIvPgogIDxjaXJjbGUgY3g9IjM2IiBjeT0iOTQiIHI9IjUiIGZpbGw9IiM5OUY2RTQiIG9wYWNpdHk9IjAuOCIvPgo8L3N2Zz4=";

export const DEFAULT_CONTEXT_TOKENS = 128_000;
export const DEFAULT_OUTPUT_TOKENS = 32_768;
export const FREE_TAG = "免费";
export const FREE_PREVIEW_END = "2027-01-01";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const BROWSER_LOGIN_TIMEOUT_MS = 300_000;
export const BROWSER_POLL_MS = 1_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  consoleOrigin: ORIGIN,
  browserLoginUrl: BROWSER_LOGIN_URL,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  browserPollMs: BROWSER_POLL_MS,
  browserLoginTimeoutMs: BROWSER_LOGIN_TIMEOUT_MS,
  includeNonChat: false,
  validateKeyOnLogin: true,
});

export const AUTH_OPTION_SPECS = Object.freeze([
  {
    key: "include_non_chat",
    label: "列出非对话模型",
    description:
      "同时列出图像、视频等非对话或即将上线的模型；它们不能通过 OpenAI 兼容 Chat Completions 调用。",
    default: false,
    placement: "top",
  },
]);

export const OPTION_KEYS = Object.freeze(AUTH_OPTION_SPECS.map((spec) => spec.key));
