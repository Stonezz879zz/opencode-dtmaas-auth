// Shared constants for the Tencent Cloud TokenHub provider plugin.

export const ID = "tokenhub";
export const NAME = "腾讯云TokenHub";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT = "magpie-tokenhub/0.1.0";

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+CiAgPGRlZnM+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+CiAgICAgIDxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzAwNDdDNyIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjAuNTUiIHN0b3AtY29sb3I9IiMwMDZFRkYiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDBCOEZGIi8+CiAgICA8L2xpbmVhckdyYWRpZW50PgogIDwvZGVmcz4KICA8cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2JnKSIvPgogIDxjaXJjbGUgY3g9IjEwOCIgY3k9IjE4IiByPSIzNiIgZmlsbD0iI0ZGRkZGRiIgb3BhY2l0eT0iMC4xMCIvPgogIDxjaXJjbGUgY3g9IjE0IiBjeT0iMTE2IiByPSIzMCIgZmlsbD0iIzdDRjdENCIgb3BhY2l0eT0iMC4xNiIvPgogIDxnIHN0cm9rZT0iI0ZGRkZGRiIgc3Ryb2tlLW9wYWNpdHk9IjAuNTUiIHN0cm9rZS13aWR0aD0iNCIgZmlsbD0ibm9uZSI+CiAgICA8cGF0aCBkPSJNMzggNDIgNjQgNjYgOTAgNDJNMzggNDIgMzggOTAgNjQgNjYgOTAgOTAgOTAgNDIiLz4KICA8L2c+CiAgPGcgZmlsbD0iI0ZGRkZGRiI+CiAgICA8Y2lyY2xlIGN4PSIzOCIgY3k9IjQyIiByPSI3Ii8+CiAgICA8Y2lyY2xlIGN4PSI5MCIgY3k9IjQyIiByPSI3Ii8+CiAgICA8Y2lyY2xlIGN4PSIzOCIgY3k9IjkwIiByPSI3Ii8+CiAgICA8Y2lyY2xlIGN4PSI5MCIgY3k9IjkwIiByPSI3Ii8+CiAgICA8Y2lyY2xlIGN4PSI2NCIgY3k9IjY2IiByPSIxMiIvPgogIDwvZz4KICA8Y2lyY2xlIGN4PSI2NCIgY3k9IjY2IiByPSI1IiBmaWxsPSIjMDBCOEZGIi8+CiAgPGNpcmNsZSBjeD0iMTA0IiBjeT0iMTAwIiByPSI2IiBmaWxsPSIjN0NGN0Q0Ii8+Cjwvc3ZnPg==";

export const CLOUD_API_ENDPOINT = "https://tokenhub.tencentcloudapi.com";
export const CLOUD_API_VERSION = "2026-03-22";
export const CAM_API_ENDPOINT = "https://cam.tencentcloudapi.com";
export const CAM_API_VERSION = "2019-01-16";
export const CLOUD_PLATFORM = "maas";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 120_000;

export const DEFAULT_LOGIN_TIMEOUT_MS = 300_000;
export const MIN_LOGIN_TIMEOUT_MS = 30_000;
export const MAX_LOGIN_TIMEOUT_MS = 900_000;

export const OAUTH_CALLBACK_PORT_START = 9000;
export const OAUTH_CALLBACK_PORT_COUNT = 100;

export const CLOUD_REFRESH_SAFE_SECONDS = 20 * 60;
export const OAUTH_ACCESS_REFRESH_SAFE_SECONDS = 5 * 60;

export const MAX_API_KEY_PAGES = 20;
export const API_KEY_PAGE_SIZE = 100;
export const MAX_KEY_CANDIDATES = 12;
export const MAX_CLOUD_MODEL_PAGES = 10;
export const CLOUD_MODEL_PAGE_SIZE = 100;
export const MODEL_CATALOG_TTL_MS = 5 * 60 * 1000;

export const DEFAULT_MODEL_LIMIT = Object.freeze({ context: 128_000, output: 8_192 });
export const MODEL_TAGS = Object.freeze({
  preOffline: "即将下线",
  plan: "Token Plan",
  direct: "原厂直供",
});

export const PERSONAL_PLAN_SERIES = Object.freeze([
  Object.freeze({ key: "common", productType: "personal", label: "通用 Token Plan" }),
  Object.freeze({ key: "hy", productType: "personal-hunyuan", label: "Hy Token Plan" }),
]);

export const PLAN_TIER_LABELS = Object.freeze({
  lite: "Lite",
  standard: "Standard",
  pro: "Pro",
  max: "Max",
});

// Site -> portal, console and data-plane host facts (mirrors TencentCloud/THCLI).
// The default OAuth portal is TokenHub CLI's open-source public OAuth app; a
// user can point every field at a private OAuth app with the oauth_* options.
export const SITES = Object.freeze({
  cn: Object.freeze({
    label: "中国站",
    consoleBaseURL: "https://console.cloud.tencent.com",
    website: "https://cloud.tencent.com/product/tokenhub",
    defaultRegion: "gz",
    portal: Object.freeze({
      appId: 100052648675,
      authUrl: "https://cloud.tencent.com/open/authorize",
      authBackend: "https://thcli-cn.tencentmaas.com",
      callbackPath: "/cli/auth",
      tokenPathPrefix: "/cli",
      lang: "zh-CN",
      landingUrl: "https://cloud.tencent.com",
    }),
    regions: Object.freeze({
      gz: Object.freeze({ label: "广州", cloudRegion: "ap-guangzhou", chatHost: "tokenhub.tencentmaas.com" }),
      sg: Object.freeze({ label: "新加坡", cloudRegion: "ap-singapore", chatHost: "tokenhub-intl.tencentmaas.com" }),
    }),
  }),
  intl: Object.freeze({
    label: "国际站",
    consoleBaseURL: "https://console.tencentcloud.com",
    website: "https://www.tencentcloud.com/document/product/1300",
    defaultRegion: "sg",
    portal: Object.freeze({
      appId: 200052672966,
      authUrl: "https://www.tencentcloud.com/account/open/authorize",
      authBackend: "https://thcli-intl.tencentmaas.com",
      callbackPath: "/cli/auth",
      tokenPathPrefix: "/cli",
      lang: "en-US",
      landingUrl: "https://www.tencentcloud.com",
    }),
    regions: Object.freeze({
      gz: Object.freeze({ label: "广州", cloudRegion: "ap-guangzhou", chatHost: "tokenhub.tencentcloudmaas.com" }),
      sg: Object.freeze({ label: "新加坡", cloudRegion: "ap-singapore", chatHost: "tokenhub-intl.tencentcloudmaas.com" }),
      us: Object.freeze({ label: "硅谷", cloudRegion: "na-siliconvalley", chatHost: "tokenhub-us.tencentcloudmaas.com" }),
    }),
  }),
});

export const KEYS_PATH = "/tokenhub/apikey";

export const DEFAULT_OPTIONS = Object.freeze({
  site: "cn",
  region: "gz",
  baseURL: "https://tokenhub.tencentmaas.com/v1",
  planBaseURL: "https://tokenhub.tencentmaas.com/plan/v3",
  consoleBaseURL: "https://console.cloud.tencent.com",
  keysUrl: "https://console.cloud.tencent.com/tokenhub/apikey",
  website: "https://cloud.tencent.com/product/tokenhub",
  apiEndpoint: CLOUD_API_ENDPOINT,
  apiVersion: CLOUD_API_VERSION,
  apiRegion: "ap-guangzhou",
  camEndpoint: CAM_API_ENDPOINT,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  loginTimeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
  useControlPlaneModels: true,
  showUsageStats: true,
  includePreOffline: true,
  includeNonChat: false,
  preferPlanKey: true,
});

// Provider switches declared to Magpie (also the defaults in package.json).
export const AUTH_OPTION_SPECS = Object.freeze([
  {
    key: "use_control_plane_models",
    label: "用管控面补全模型目录",
    description: "浏览器登录后通过 TokenHub 管控面 DescribeModelList 补全上下文、输出上限、显示名和标签。",
    default: true,
    placement: "top",
  },
  {
    key: "show_usage_stats",
    label: "显示近 30 天 Token 用量",
    description: "在额度卡片里展示近 30 天输入、输出、缓存与总 Token 用量（仅展示，不参与路由）。",
    default: true,
    placement: "top",
  },
  {
    key: "include_pre_offline",
    label: "列出即将下线的模型",
    description: "/v1/models 中状态为 pre-offline 的模型仍列出并标注“即将下线”。",
    default: true,
    placement: "top",
  },
  {
    key: "include_non_chat",
    label: "列出非对话模型",
    description: "同时列出 Embedding、图像、视频、语音等非对话模型；它们不能通过 Chat Completions 调用。",
    default: false,
    placement: "top",
  },
]);

export const OPTION_KEYS = Object.freeze(AUTH_OPTION_SPECS.map((spec) => spec.key));

export const MISSING_CONTROL_HELP =
  "当前账号只保存了 TokenHub API Key（仅模型与推理），没有浏览器登录态，无法读取 Token Plan 积分、API Key 限额与 Token 用量。" +
  "请重新登录并选择“浏览器登录（自动发现 API Key）”或“浏览器登录 + 手动 API Key”。";
