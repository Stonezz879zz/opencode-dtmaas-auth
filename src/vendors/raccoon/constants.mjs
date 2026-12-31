// Shared constants for the 商汤小浣熊 (SenseTime Raccoon) provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "raccoon";
export const NAME = "商汤小浣熊";
export const NPM = "@ai-sdk/openai-compatible";
export const SITE = "https://www.xiaohuanxiong.com";
export const WEBSITE = `${SITE}/work`;
export const ICON = ICONS.raccoon;
export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 20_000;
export const PASSWORD_PUBLIC_KEY = "senseraccoon2023";
export const CLIENT_APP_VERSION = "1.3.0";
export const CLIENT_PACKAGE = "@raccoon/office-desktop";
export const OPENAI_PYTHON = "2.8.0";
export const CPYTHON = "3.12.13";

export const FALLBACK_MODELS = Object.freeze([
  { id: "sn-sensenova-6-9-flash", name: "SenseNova-6.9-Flash", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-sensenova-6-8-flash-lite", name: "SenseNova-6.8-Flash-Lite", context: 262144, output: 65536, reasoning: true, vision: true },
  { id: "sn-kimi-k3-2-flash", name: "Kimi-K3.2-Flash", context: 512000, output: 100000, reasoning: true, vision: true },
  { id: "sn-deepseek-v4-1-flash-1214", name: "DeepSeek-V4.1-Flash-1214", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-deepseek-v4-1-flash-1017", name: "DeepSeek-V4.1-Flash-1017", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-minimax-m4", name: "MiniMax-M4", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-glm-5-3-flash", name: "GLM-5.3-Flash", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-glm-5-4", name: "GLM-5.4", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-qwen4-max", name: "Qwen4-Max", context: 262144, output: 100000, reasoning: true, vision: true },
  { id: "sn-kimi-k3-1-pro", name: "Kimi-K3.1-Pro", context: 262144, output: 100000, reasoning: true, vision: true },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  site: SITE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
});
