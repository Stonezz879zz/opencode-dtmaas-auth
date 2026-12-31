// Shared constants for the Trae (trace) providers: Trae CN (trae.cn) and
// Trae Global (trae.ai). Each realm is a table of hosts, client identities
// and fallback models.

export const NPM = "@ai-sdk/openai-compatible";
export const FREE_TAG = "免费";

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMUMxOTE3Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRUE1ODBDIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzMCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4wOCIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTA4IiByPSIyNCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4xIi8+PHRleHQgeD0iNjQiIHk9IjgyIiBmb250LWZhbWlseT0iU2Vnb2UgVUksQXJpYWwsc2Fucy1zZXJpZiIgZm9udC1zaXplPSI0NiIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI0ZGRURENSI+VFI8L3RleHQ+PC9zdmc+";

export const FUNCTIONS = Object.freeze([
  "chat_v3",
  "solo_work_lite",
  "solo_agent",
  "solo_agent_lite",
  "solo_coder",
  "builder_v3",
  "builder",
]);

export function model(id, name, context = 128_000, output = 0) {
  return { id, name, context, output };
}

export const SITES = Object.freeze({
  "trae-cn": {
    id: "trae-cn",
    name: "Trae CN",
    realm: "Trae CN",
    webHost: "trae.cn",
    hosts: {
      web: "https://www.trae.cn",
      auth: "https://api.trae.cn",
      api: "https://trae-api-cn.mchost.guru",
    },
    clientId: "ono9krqynydwx5",
    appId: "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    ideVersion: "3.3.65",
    ideVersionCode: "20260401",
    clientVersion: "0.1.69",
    clientVersionCode: "20260917",
    pluginVersion: "2.3.24254",
    brand: "ASUS TUF Gaming A15 FA507RM_FA507RM",
    functions: FUNCTIONS,
    deviceExchange: {
      path: "/trae/api/v3/oauth/ExchangeToken",
      as: [
        { clientId: "en1oxy7wnw8j9n", platform: "SOLO_PC", version: "0.1.64" },
        { clientId: "ono9krqynydwx5", platform: "IDE_PC", version: "3.3.99" },
      ],
    },
    checkin: {
      status: "/trae/api/v2/ug/checkin_credits/status",
      claim: "/trae/api/v2/ug/checkin_credits/claim",
    },
    usage: {
      kind: "credits",
      path: "/trae/api/v2/pay/ide_user_ent_usage",
      host: (site) => site.hosts.auth,
      body: { require_usage: true, req_source: 0 },
    },
    plans: [[100, 100], [6, 3], [4, 2], [1, 1], [8, 5], [0, 0]],
    lapsed: [1001, "1001", 401, "401"],
    models: [
      model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 262_144, 32_768),
      model("glm-5.2", "GLM-5.2", 200_000, 32_000),
      model("kimi-k2.6", "Kimi K2.6", 256_000, 0),
      model("qwen-3.7-plus", "Qwen 3.7 Plus", 128_000, 0),
      model("DeepSeek-V4-Pro", "DeepSeek V4 Pro", 128_000, 0),
      model("DeepSeek-V4-Flash", "DeepSeek V4 Flash", 128_000, 0),
      model("glm-5", "GLM-5", 128_000, 0),
    ],
  },
  "trae-global": {
    id: "trae-global",
    name: "Trae Global",
    realm: "Trae Global",
    webHost: "trae.ai",
    hosts: {
      web: "https://www.trae.ai",
      auth: "https://growsg-normal.trae.ai",
      api: "https://coresg-normal.trae.ai",
      us: "https://coreva-normal.trae.ai",
      pay: "https://api-sg-central.trae.ai",
      usPay: "https://api-us-east.trae.ai",
    },
    clientId: "ono9krqynydwx5",
    appId: "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    ideVersion: "3.5.51",
    ideVersionCode: "20260401",
    clientVersion: "0.1.69",
    clientVersionCode: "20260917",
    pluginVersion: "2.3.24254",
    brand: "ASUS TUF Gaming A15 FA507RM_FA507RM",
    functions: FUNCTIONS,
    deviceExchange: null,
    checkin: null,
    usage: {
      kind: "dollar",
      path: "/trae/api/v1/pay/user_current_entitlement_list",
      host: (site, a) =>
        /^US(?:[-_ ]|$)/i.test(String(a?.region ?? ""))
          ? site.hosts.usPay
          : site.hosts.pay,
      body: {},
    },
    plans: null,
    lapsed: [1001, "1001", 401, "401", 20101, "20101"],
    models: [
      model("gemini-3-flash", "Gemini 3 Flash", 1_000_000, 0),
      model("kimi-k2.5", "Kimi K2.5", 256_000, 0),
      model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", 256_000, 0),
      model("glm-5.2", "GLM-5.2", 200_000, 0),
    ],
  },
});

export const DEFAULT_TIMEOUT_MS = 30_000;
export const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
export const EARLY_REFRESH_MS = 2 * 60 * 1000;
export const REFRESH_LEAD_MS = 10 * 60 * 1000;
export const REFUSED_REST_SECONDS = 1800;
export const DEFAULT_OPTIONS = Object.freeze({
  timeoutMs: DEFAULT_TIMEOUT_MS,
  signInTimeoutMs: SIGN_IN_TIMEOUT_MS,
  functionName: "",
  v5: true,
});
