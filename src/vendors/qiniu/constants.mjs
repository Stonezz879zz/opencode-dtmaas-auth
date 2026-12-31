// Shared constants for the Qiniu Cloud (七牛云) provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "qiniu";
export const NAME = "七牛云";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-qiniu/0.1.0";
export const BASE = "https://api.qnaigc.com/v1";
export const MARKET_URL = "https://api.modelink.ai/v1/market/models";
export const COST_URL = "https://api.qnaigc.com/v4/stat/usage/apikey/cost";
export const COST_QUERY = "?type=month";
export const BALANCE_URL = "https://api.qiniu.com/billing-api/v1/account/balance-overview";
export const WEBSITE = "https://portal.qiniu.com/ai-inference/api-key";
export const KEYS_URL = WEBSITE;
export const ICON = ICONS.qiniu;
export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 15_000;

export const FALLBACK_MODELS = Object.freeze([
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 200000, output: 32000, reasoning: true, vision: false },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", context: 200000, output: 32000, reasoning: true, vision: false },
  { id: "kimi-k2.5", name: "Kimi K2.5", context: 256000, output: 32000, reasoning: true, vision: false },
  { id: "glm-5.2", name: "GLM-5.2", context: 200000, output: 32000, reasoning: true, vision: false },
  { id: "minimax-m3", name: "MiniMax M3", context: 200000, output: 32000, reasoning: true, vision: false },
  { id: "qwen3.8-max", name: "Qwen3.8 Max", context: 200000, output: 32000, reasoning: true, vision: false },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  marketURL: MARKET_URL,
  costURL: COST_URL,
  timeoutMs: DEFAULT_TIMEOUT_MS,
});
