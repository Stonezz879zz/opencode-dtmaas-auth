// Shared constants for freecode.sh (FreeCode) provider.

export const ID = "freecode";
export const NAME = "FreeCode";
export const NPM = "@ai-sdk/anthropic";
export const USER_AGENT = "opencode/latest/2.5.1/cli";
export const ANTHROPIC_NPM = "@ai-sdk/anthropic";

export const AUTH_ORIGIN = "https://auth.freecode.sh";
export const API_ORIGIN = "https://api.freecode.sh";
export const WEBSITE = "https://freecode.sh/";

export const CLIENT_ID = "freecode-cli";
export const OAUTH_SCOPE = "openid profile email offline_access freecode:inference";
export const PATH_DEVICE_CODE = "/api/auth/device/code";
export const PATH_TOKEN = "/api/auth/oauth2/token";
export const PATH_SESSION = "/api/auth/get-session";
export const PATH_CATALOG = "/api/workspace/funded-models";
export const PATH_MESSAGES = "/api/workspace/inference/v1/messages";
export const PATH_USAGE = "/api/workspace/usage";
export const PATH_VOUCHER_CLAIM = "/api/workspace/model-vouchers/claim";
export const PATH_TURN = "/api/workspace/account-slots/turn";

export const GRANT_DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";
export const GRANT_REFRESH = "refresh_token";

export const CLIENT_VERSION = "0.1.0-rc.2043";
export const ENGINE_VERSION = "2.5.1";
export const DEFAULT_MODEL = "free";
export const FREE_TAG = "免费";

export const KNOWN_MODELS = Object.freeze({
  free: { name: "DeepSeek 4.1 Flash 12-14", limit: { context: 200000, output: 32000 }, tool_call: true, free: true },
  "gemini-neon": { name: "Gemini Helium", limit: { context: 1000000, output: 32000 }, tool_call: true, free: true },
  "muse-ember": { name: "Muse Ember 1.1", limit: { context: 200000, output: 32000 }, tool_call: true, free: true },
  "gpt-astra": { name: "GPT-6.3 Astra", limit: { context: 200000, output: 32000 }, tool_call: true, free: true },
  ergo: { name: "Ergo", limit: { context: 200000, output: 32000 }, tool_call: true, free: true },
});

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMTExODI3Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMTZBMzRBIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzMCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4wOCIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTA4IiByPSIyNCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4xIi8+PHRleHQgeD0iNjQiIHk9IjgyIiBmb250LWZhbWlseT0iU2Vnb2UgVUksQXJpYWwsc2Fucy1zZXJpZiIgZm9udC1zaXplPSI0NiIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI0RDRkNFNyI+RkM8L3RleHQ+PC9zdmc+";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_OPTIONS = Object.freeze({
  apiOrigin: API_ORIGIN,
  authOrigin: AUTH_ORIGIN,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  clientVersion: CLIENT_VERSION,
  engineVersion: ENGINE_VERSION,
});
