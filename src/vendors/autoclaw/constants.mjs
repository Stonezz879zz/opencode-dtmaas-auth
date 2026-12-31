// Shared constants for the AutoClaw providers (international + China).

import { ICONS } from "../../shared/icons.mjs";

export const NPM = "@ai-sdk/openai-compatible";
export const ICON = ICONS.autoclaw;
export const FREE_TAG = "免费";
export const APP_ID = "100003";
export const APP_KEY = "38d2391985e2369a5fb8227d8e6cd5e5";
export const PRODUCT = "autoclaw";
export const CHANNEL = "AutoClaw4";
export const CLIENT_VERSION = "1.18.1";
export const CN_CHANNEL = "AutoClaw26";
export const CN_CLIENT_VERSION = "2.1.0";
export const OFFICIAL_CHANNEL = "official";
export const OFFICIAL_CLIENT_VERSION = "2.0.3";
export const OFFICIAL_LANG = "en";
export const OPENAI_SDK_VERSION = "6.26.0";
export const OFFICIAL_NODE_VERSION = "v24.18.0";
export const CHECKIN_GLOBAL_VERSION = "2.6.1";
export const CHECKIN_CN_VERSION = "2.6.0";
export const CHECKIN_CHROME = "142.0.7444.175";
export const CHECKIN_ELECTRON = "38.2.0";

export const GLOBAL_HOST = "https://autoglm-api.autoglm.ai";
export const CN_HOST = "https://autoglm-api.zhipuai.cn";
export const MANAGED_HOST = "https://autoglm-acceleration-api.zhipuai.cn";
export const CHAT_PATH = "/autoclaw-proxy/proxy/autoclaw/v1/chat/completions";
export const CN_CHAT_PATH = "/autoclaw-proxy/proxy/autoclaw/chat/completions";
export const WALLETS_PATH = `/agent-assetmgr/api/v2/wallets?biz_app_id=${PRODUCT}`;
export const WALLETS_V1_PATH = "/agent-assetmgr/api/v1/wallet-instances?wallet_type=all&wallet_scope=all";
export const CHECKIN_CARD_PATH = "/asset-operation/api/v1/checkin/card";
export const CHECKIN_CLAIM_PATH = "/asset-operation/api/v1/checkin/claim";
export const MODEL_CONFIG_PATH = "/autoclaw-proxy/proxy/autoclaw-model-config";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const REFRESH_LEAD_MS = 5 * 60 * 1000;

export const SITES = Object.freeze({
  autoclaw: {
    id: "autoclaw",
    name: "AutoClaw",
    cn: false,
    chatHost: GLOBAL_HOST,
    chatPath: CHAT_PATH,
    walletHosts: [GLOBAL_HOST],
    checkinHosts: [GLOBAL_HOST],
    catalogHost: GLOBAL_HOST,
    models: [
      { id: "zai_auto", name: "Z.ai Auto", reasoning: true, multiplier: 1 },
      { id: "zai_auto-fast", name: "Z.ai Auto Fast", reasoning: true, multiplier: 1 },
      { id: "zai_glm-5.3-flash", name: "GLM-5.3 Flash", reasoning: true, multiplier: 1 },
      { id: "zaicoding_glm-5.3", name: "GLM-5.3 Coding", reasoning: true, multiplier: 1 },
    ],
  },
  "autoclaw-cn": {
    id: "autoclaw-cn",
    name: "AutoClaw 国内版",
    cn: true,
    chatHost: CN_HOST,
    chatPath: CN_CHAT_PATH,
    walletHosts: [MANAGED_HOST, CN_HOST],
    checkinHosts: [MANAGED_HOST, CN_HOST],
    catalogHost: MANAGED_HOST,
    models: [
      { id: "zai_auto", name: "Z.ai Auto", reasoning: true, multiplier: 1 },
      { id: "zai_auto-fast", name: "Z.ai Auto Fast", reasoning: true, multiplier: 1 },
      { id: "zai_glm-5.3-flash", name: "GLM-5.3 Flash", reasoning: true, multiplier: 1 },
      { id: "zaicoding_glm-5.3", name: "GLM-5.3 Coding", reasoning: true, multiplier: 1 },
    ],
  },
});
