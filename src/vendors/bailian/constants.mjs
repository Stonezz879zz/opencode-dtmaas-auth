// Shared constants for the Alibaba Cloud Model Studio (百炼 / Bailian) provider.

export const ID = "bailian";
export const NAME = "阿里云百炼";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-bailian/0.1.0";

export const BASE = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const CODING_BASE = "https://coding.dashscope.aliyuncs.com/v1";
export const BSS_ENDPOINT = "https://business.aliyuncs.com";
export const BSS_VERSION = "2017-12-14";

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+CiAgPGRlZnM+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+CiAgICAgIDxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI0ZGNkEwMCIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjAuNTUiIHN0b3AtY29sb3I9IiNGRjhBMUYiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRkZCODREIi8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogIDwvZGVmcz4KICA8cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2JnKSIvPgogIDxjaXJjbGUgY3g9IjEwOCIgY3k9IjE4IiByPSIzNiIgZmlsbD0iI0ZGRkZGRiIgb3BhY2l0eT0iMC4xMiIvPgogIDxjaXJjbGUgY3g9IjE0IiBjeT0iMTE2IiByPSIzMCIgZmlsbD0iI0ZGRTJBOCIgb3BhY2l0eT0iMC4yMCIvPgogIDxwYXRoIGQ9Ik02NCAyMmM0IDIwIDEyIDI4IDMyIDMyLTIwIDQtMjggMTItMzIgMzItNC0yMC0xMi0yOC0zMi0zMiAyMC00IDI4LTEyIDMyLTMyeiIgZmlsbD0iI0ZGRkZGRiIvPgogIDxjaXJjbGUgY3g9Ijk0IiBjeT0iODgiIHI9IjEwIiBmaWxsPSIjRkZGRkZGIiBvcGFjaXR5PSIwLjkyIi8+CiAgPGNpcmNsZSBjeD0iMzYiIGN5PSI5NCIgcj0iNiIgZmlsbD0iI0ZGRkZGRiIgb3BhY2l0eT0iMC43MiIvPgogIDxwYXRoIGQ9Ik00MiAzNGg0NCIgc3Ryb2tlPSIjRkZGRkZGIiBzdHJva2Utb3BhY2l0eT0iMC41NSIgc3Ryb2tlLXdpZHRoPSI1IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KPC9zdmc+";

// site -> console / coding-plan host / BSS endpoint
export const SITES = Object.freeze({
  cn: Object.freeze({
    label: "中国站",
    consoleBaseURL: "https://bailian.console.aliyun.com",
    website: "https://bailian.console.aliyun.com/",
    keysUrl: "https://bailian.console.aliyun.com/",
    codingHost: "coding.dashscope.aliyuncs.com",
    bssEndpoint: "https://business.aliyuncs.com",
    defaultRegion: "beijing",
  }),
  intl: Object.freeze({
    label: "国际站",
    consoleBaseURL: "https://modelstudio.console.alibabacloud.com",
    website: "https://www.alibabacloud.com/help/model-studio",
    keysUrl: "https://modelstudio.console.alibabacloud.com/",
    codingHost: "coding-intl.dashscope.aliyuncs.com",
    bssEndpoint: "https://business.ap-southeast-1.aliyuncs.com",
    defaultRegion: "singapore",
  }),
});

// region -> cloud region code, legacy public data-plane host (empty means a
// workspace-specific domain is required), label.
export const REGIONS = Object.freeze({
  beijing: Object.freeze({ label: "华北2（北京）", code: "cn-beijing", legacyHost: "dashscope.aliyuncs.com" }),
  singapore: Object.freeze({ label: "新加坡", code: "ap-southeast-1", legacyHost: "dashscope-intl.aliyuncs.com" }),
  hongkong: Object.freeze({ label: "中国香港", code: "cn-hongkong", legacyHost: "cn-hongkong.dashscope.aliyuncs.com" }),
  virginia: Object.freeze({ label: "美国（弗吉尼亚）", code: "us-east-1", legacyHost: "dashscope-us.aliyuncs.com" }),
  tokyo: Object.freeze({ label: "日本（东京）", code: "ap-northeast-1", legacyHost: "" }),
  frankfurt: Object.freeze({ label: "德国（法兰克福）", code: "eu-central-1", legacyHost: "" }),
});

export const DEFAULT_TIMEOUT_MS = 20_000;
export const BROWSER_LOGIN_TIMEOUT_MS = 300_000;
export const BROWSER_POLL_MS = 1_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

export const MODEL_PAGE_SIZE = 50;
export const MAX_MODEL_PAGES = 20;
export const DEFAULT_MODEL_LIMIT = Object.freeze({ context: 128_000, output: 8_192 });
export const CODING_PLAN_TAG = "Coding Plan";

export const CODING_PLAN_LIMITS = Object.freeze({
  fiveHourRequests: 6_000,
  weeklyRequests: 45_000,
  monthlyRequests: 90_000,
});

export const DEFAULT_OPTIONS = Object.freeze({
  site: "cn",
  region: "beijing",
  baseURL: BASE,
  codingBaseURL: CODING_BASE,
  bssEndpoint: BSS_ENDPOINT,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  includeNonChat: false,
  validateKeyOnLogin: true,
});

export const AUTH_OPTION_SPECS = Object.freeze([
  {
    key: "include_non_chat",
    label: "列出非对话模型",
    description: "同时列出图像、视频、语音、向量等非对话模型；它们不能通过 OpenAI 兼容 Chat Completions 调用。",
    default: false,
    placement: "top",
  },
]);

export const OPTION_KEYS = Object.freeze(AUTH_OPTION_SPECS.map((spec) => spec.key));

export const NO_QUOTA_HELP =
  "阿里云百炼 API Key 不提供余额/额度查询接口。如需在额度卡片显示阿里云账户余额，请重新登录并选择“百炼 API Key + 阿里云 AccessKey”" +
  "（AccessKey 需要 bss:DescribeAcccount 只读权限，建议只授予 AliyunBSSReadOnlyAccess）。";
