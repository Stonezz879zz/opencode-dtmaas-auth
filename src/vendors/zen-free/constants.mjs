// Shared constants for the OpenCode Zen Free provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "opencode-zen-free";
export const NAME = "OpenCode Zen Free";
export const NPM = "@ai-sdk/openai-compatible";
export const BASE = "https://opencode.ai/inference/openai/v1";
export const MODELS_URL = "https://opencode.ai/inference/v1/models";
export const WEBSITE = "https://opencode.ai/";
export const PUBLIC_KEY = "public";
export const USER_AGENT = "opencode/latest/2.2.5/cli";
export const ICON = ICONS.zen;

export const OPCODE_TOOLS = Object.freeze([
  "edit",
  "glob",
  "grep",
  "question",
  "read",
  "shell",
  "skill",
  "subagent",
  "webfetch",
  "websearch",
  "write",
  "execute",
]);
export const CORE_TOOLS = Object.freeze(["edit", "glob", "grep", "read", "shell"]);
export const CORE_PARAMETER = Object.freeze({
  edit: "path",
  glob: "pattern",
  grep: "pattern",
  read: "path",
  shell: "command",
});

export const FREE_TAG = "免费";
export const DEFAULT_TIMEOUT_MS = 20_000;

export const FALLBACK_MODELS = Object.freeze([
  { id: "big-pickle", name: "Big Pickle", context: 200_000, output: 32_000, reasoning: true },
  { id: "deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free", context: 258_624, output: 32_000, reasoning: true },
  { id: "flint-40b-free", name: "Flint 40B Free", context: 200_000, output: 32_000, reasoning: true },
  { id: "hy4-flash-free", name: "HY4 Flash Free", context: 200_000, output: 32_000, reasoning: true },
  { id: "iceman-free", name: "Iceman Free", context: 200_000, output: 32_000, reasoning: true },
  { id: "mimo-v2.6-flash-free", name: "MiMo V2.6 Flash Free", context: 200_000, output: 32_000, reasoning: false },
  { id: "nemotron-3.5-lightning-free", name: "Nemotron 3.5 Lightning Free", context: 200_000, output: 32_000, reasoning: true },
  { id: "nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL Free", context: 200_000, output: 32_000, reasoning: true },
  { id: "seaglass-alpha-free", name: "Seaglass Alpha Free", context: 200_000, output: 32_000, reasoning: true },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  modelsURL: MODELS_URL,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  clientVersion: "2.2.5",
});
