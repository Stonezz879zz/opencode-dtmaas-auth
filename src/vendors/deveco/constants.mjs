// Shared constants for the DevEco Code provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "deveco";
export const NAME = "DevEco Code";
export const NPM = "@ai-sdk/openai-compatible";
export const STUDIO = "https://cn.devecostudio.huawei.com";
export const CLIENT_VERSION = "0.3.1-stable";
export const APP_ID = "1008";
export const ACCESS_MS = 30 * 60 * 1000;
export const REFRESH_LEAD_MS = 5 * 60 * 1000;
export const PORTS = Object.freeze([10101, 34567, 34568, 34569, 34570]);
export const ICON = ICONS.deveco;
export const WEBSITE = `${STUDIO}/`;
export const DEFAULT_TIMEOUT_MS = 20_000;

export const AUTH_HEADERS = Object.freeze({
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "zh-CN",
});

export const MESSAGES = Object.freeze({
  MAINLAND_ONLY: "DevEco Code 模型仅在中国大陆时区可用（欧洲时区会被拒绝 451）。",
  CHINA_ACCOUNT_ONLY: "DevEco Code 仅支持中国大陆华为账号。",
  REAL_NAME: "请先完成华为账号实名认证后再登录 DevEco Code。",
  AGREEMENTS: "请先同意 DevEco Code 产品协议（运行 `deveco auth consent --accept`，或在 DevEco Studio 的 DevEco Code 中同意）。",
  SUSPEND_NOTE: "华为已暂停该华为账号使用 DevEco Code 模型，只有华为能解除。在使用该账号重新登录之前不会再发送对话请求。",
});
