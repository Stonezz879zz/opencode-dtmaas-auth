// Shared constants for the WorkBuddy providers (China build + WorkBuddy AI).

import { ICONS } from "../../shared/icons.mjs";

export const NPM = "@ai-sdk/openai-compatible";
export const ICON = ICONS.workbuddy;
export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 20_000;
export const OPENAI_SDK = "7.39.0";
export const NODE_VERSION = "v22.21.1";

export const SITES = Object.freeze({
  workbuddy: {
    id: "workbuddy",
    name: "WorkBuddy",
    endpoint: "https://copilot.tencent.com",
    domain: "copilot.tencent.com",
    keysUrl: "https://www.workbuddy.cn/profile/keys",
    app: "5.13.4",
    cli: "2.185.0",
    runtime: "local-agent",
    models: [
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 100000, output: 32000, reasoning: true },
      { id: "glm-5.3", name: "GLM-5.3", context: 200000, output: 32000, reasoning: true },
      { id: "kimi-k2.5", name: "Kimi K2.5", context: 256000, output: 32000, reasoning: true },
      { id: "minimax-m3", name: "MiniMax M3", context: 200000, output: 32000, reasoning: true },
      { id: "hunyuan-t1", name: "Hunyuan T1", context: 128000, output: 32000, reasoning: true },
    ],
  },
  "workbuddy-ai": {
    id: "workbuddy-ai",
    name: "WorkBuddy AI",
    endpoint: "https://www.workbuddy.ai",
    domain: "www.workbuddy.ai",
    keysUrl: "https://www.workbuddy.ai/profile/keys",
    app: "5.13.4",
    cli: "2.185.0",
    runtime: "local-agent",
    models: [
      { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 128000, output: 32000, reasoning: true },
      { id: "glm-5.3", name: "GLM-5.3", context: 200000, output: 32000, reasoning: true },
      { id: "kimi-k2.5", name: "Kimi K2.5", context: 256000, output: 32000, reasoning: true },
    ],
  },
});
