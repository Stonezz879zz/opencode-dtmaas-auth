// Shared constants for the 书生·端砚 (Intern InkStone) provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "inkstone";
export const NAME = "书生·端砚";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
export const BASE = "https://discovery-api.intern-ai.org.cn/v1";
export const CONSOLE = "https://discovery.intern-ai.org.cn";
export const CONSOLE_API = "/api/tokenplan/v1";
export const PUBLIC_MODELS_PATH = `${CONSOLE_API}/public/models`;
export const WEBSITE = `${CONSOLE}/token-plan/home`;
export const KEYS_URL = WEBSITE;
export const ICON = ICONS.inkstone;
export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DECISION_MODEL_ID = "intern-decision-4b";

export const BOOT_MODELS = Object.freeze({
  "Agents-A1": { context: 262_144, reasoning: false, tool: true, image: true },
  "Atria-Dawn": { context: 524_288, reasoning: false, tool: false, image: false },
  "Sage-A1.5": { context: 524_288, reasoning: false, tool: true, image: true },
  "intern-s2": { context: 262_144, reasoning: false, tool: true, image: true },
  "deepseek-v4.1-flash-1017": { context: 1_048_576, reasoning: true, tool: true, image: true },
  "glm-5.3": { context: 1_048_576, reasoning: true, tool: true, image: false },
  "minimax-m3": { context: 1_048_576, reasoning: true, tool: true, image: false },
  "qwen3.8-27b": { context: 262_144, reasoning: true, tool: true, image: true },
});

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  consoleOrigin: CONSOLE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  browserPath: "",
  browserPollMs: 1_000,
  browserLoginTimeoutMs: 300_000,
});
