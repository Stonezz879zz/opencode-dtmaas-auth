// Shared constants for the Ant Digital DTMaaS provider plugin.

export const ID = "dtmaas";
export const NAME = "蚂蚁数科 DTMaaS";
export const BASE = "https://maas-api.antdigital.com/v1";
export const CONSOLE_BASE = "https://maas.antdigital.com";
export const NPM = "@ai-sdk/openai-compatible";
export const WEBSITE = "https://maas.antdigital.com/";
export const KEYS_URL = "https://maas.antdigital.com/console/apiKey";
export const CONSOLE_PLAN_PATH = "/console/token-plan";

const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2D4FFF"/><path d="M14 47V17h9l9 13 9-13h9v30h-8V30L32 44 22 30v17z" fill="#fff"/></svg>';
export const ICON = `data:image/svg+xml;base64,${Buffer.from(ICON_SVG).toString("base64")}`;

export const USER_AGENT = "magpie-dtmaas/0.1.0";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

export const DEFAULT_BROWSER_LOGIN_TIMEOUT_MS = 300_000;
export const MIN_BROWSER_LOGIN_TIMEOUT_MS = 30_000;
export const MAX_BROWSER_LOGIN_TIMEOUT_MS = 900_000;
export const DEFAULT_BROWSER_POLL_MS = 1_000;
export const MIN_BROWSER_POLL_MS = 250;
export const MAX_BROWSER_POLL_MS = 10_000;
export const DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS = 15_000;
export const DEFAULT_BROWSER_VALIDATE_INTERVAL_MS = 5_000;

export const MODEL_PAGE_LIMIT = 100;
export const MAX_MODEL_PAGES = 50;
export const CATALOG_PAGE_SIZE = 100;
export const MAX_CATALOG_PAGES = 20;

export const DEFAULT_MODEL_LIMIT = Object.freeze({ context: 128_000, output: 8_192 });
export const MODALITY_KEYS = Object.freeze(["text", "image", "audio", "video", "pdf"]);
export const FREE_TAG = "限时免费";

export const OPENAI_MODEL_PATH = "/compatible-mode/v1/models";
export const ANTHROPIC_MODEL_PATH = "/v1/models";

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  consoleBaseURL: CONSOLE_BASE,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  includeFreeTag: true,
  usePublicCatalog: true,
  includeNonChat: false,
  browserPath: "",
  browserLoginTimeoutMs: DEFAULT_BROWSER_LOGIN_TIMEOUT_MS,
  browserPollMs: DEFAULT_BROWSER_POLL_MS,
});

// Provider switches declared to Magpie. Magpie renders these as Off/On toggles
// in the provider editor; the keys are also the defaults in package.json.
export const AUTH_OPTION_SPECS = Object.freeze([
  {
    key: "include_free_tag",
    label: "标记免费模型",
    description: "把 DTMaaS 模型市场标记为免费的模型标为 free，并显示“限时免费”标签。",
    default: true,
    placement: "top",
  },
  {
    key: "use_public_catalog",
    label: "使用公开模型目录",
    description: "读取 DTMaaS 模型市场公开目录，补全上下文长度、模态与能力，并过滤非对话模型。",
    default: true,
    placement: "top",
  },
  {
    key: "include_non_chat",
    label: "列出非对话模型",
    description: "同时列出图像、视频、音频等非对话模型；它们不保证能通过 Chat Completions 调用。",
    default: false,
    placement: "top",
  },
]);
