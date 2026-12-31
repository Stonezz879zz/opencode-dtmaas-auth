// Shared constants for the PhanthyCode 一体化 provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "phanthycode";
export const NAME = "PhanthyCode 一体化";
export const NPM = "@ai-sdk/anthropic";
export const BASE = "https://code.phanthy.com";
export const WEBSITE = BASE;
export const ICON = ICONS.phanthy;
export const FREE_TAG = "免费";
export const CLIENT_ID = "phanthy-code-cli";
export const SCOPES = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload",
];
export const AUTHORIZE_PATH = "/oauth/authorize";
export const TOKEN_PATH = "/oauth/token";
export const CALLBACK_PATH = "/oauth/callback";
export const PROFILE_PATH = "/api/oauth/profile";
export const USAGE_PATH = "/api/oauth/usage";
export const USAGE_SUMMARY_PATH = "/api/oauth/usage/summary";
export const REWARDS_PATH = "/api/oauth/rewards";
export const CLAIM_PATH = "/api/oauth/activities/daily-login/claim";
export const ACTIVITY_SUMMARY_PATH = "/api/oauth/activities/summary";
export const CATALOG_PATH = "/api/phanthy_code/models";
export const REFRESH_LEAD_MS = 5 * 60 * 1000;
export const CODEO_VERSION = "0.2.23";
export const DEFAULT_TIMEOUT_MS = 20_000;

export const DEFAULT_MODELS = Object.freeze([
  { id: "Phanthy-fast", name: "Phanthy Fast", context: 200000, output: 32000, reasoning: true },
  { id: "Phanthy-pro", name: "Phanthy Pro", context: 200000, output: 32000, reasoning: true },
  { id: "Phanthy-ultra", name: "Phanthy Ultra", context: 200000, output: 32000, reasoning: true },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  base: BASE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  persona: "codeo",
});
