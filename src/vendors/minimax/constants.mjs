// Shared constants for the MiniMax Code providers.

import { ICONS } from "../../shared/icons.mjs";

export const NPM = "@ai-sdk/anthropic";
export const ICON = ICONS.minimax;
export const CLIENT_ID = "mcode-public";
export const SCOPE = "agent.default";
export const AUDIENCE = "agent-backend";
export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
export const PLACEHOLDER_KEY = "sk-xxx";
export const SIGN_SECRET = "I*7Cf%WZ#S&%1RlZJ&C2";
export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 20_000;
export const CHECKIN_QUERY = Object.freeze({ device_platform: "web", is_desktop: "1", desktop_version: "0.6.12" });

export const SITES = Object.freeze({
  "minimax-code": {
    id: "minimax-code",
    name: "MiniMax Code",
    realm: "MiniMax Code",
    region: "cn",
    lang: "zh",
    account: "https://account.minimax.cn",
    llm: "https://agent.minimax.cn",
    agent: "https://agent.minimaxi.com",
    agentFallback: "https://agent.minimax.cn",
    platform: "https://www.minimaxi.com",
    models: [
      { id: "MiniMax-M3.1-Flash-Preview", name: "MiniMax-M3.1-Flash-Preview", context: 1_000_000, output: 512_000, vision: true, reasoning: true },
      { id: "MiniMax-M3", name: "MiniMax-M3", context: 1_000_000, output: 512_000, vision: true, reasoning: true },
      { id: "MiniMax-M2.7", name: "MiniMax-M2.7", context: 200_000, output: 128_000, vision: false, reasoning: true },
      { id: "DeepSeek-Flash", name: "DeepSeek-Flash", context: 200_000, output: 64_000, vision: false, reasoning: true },
    ],
  },
  "minimax-code-global": {
    id: "minimax-code-global",
    name: "MiniMax Code (Global)",
    realm: "MiniMax Code (Global)",
    region: "en",
    lang: "en",
    account: "https://account.minimax.io",
    llm: "https://agent.minimax.io",
    agent: "https://agent.minimax.io",
    agentFallback: "",
    platform: "https://platform.minimax.io",
    models: [
      { id: "MiniMax-M3.1-Flash-Preview", name: "MiniMax-M3.1-Flash-Preview", context: 1_000_000, output: 512_000, vision: true, reasoning: true },
      { id: "MiniMax-M3", name: "MiniMax-M3", context: 1_000_000, output: 512_000, vision: true, reasoning: true },
      { id: "MiniMax-M2.7", name: "MiniMax-M2.7", context: 200_000, output: 128_000, vision: false, reasoning: true },
    ],
  },
});
