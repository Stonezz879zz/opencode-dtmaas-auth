// Shared constants for the Huawei Cloud CodeArts provider.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "codearts";
export const NAME = "华为云 CodeArts";
export const NPM = "@ai-sdk/openai-compatible";
export const SNAP_HOST = "https://snap-access.cn-north-4.myhuaweicloud.com";
export const CHAT_API_BASE = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2";
export const OPENGW_HOST = "https://opengw.developer.huaweicloud.com";
export const PORTAL = "https://codearts.huaweicloud.com/portal";
export const STS_TOKEN_ENDPOINT = "https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens";
export const MODEL_LIST_URL = `${SNAP_HOST}/v1/model/builtin`;
export const STATISTICS_URL = `${SNAP_HOST}/snap-manager/v1/statistics/plugin`;
export const CREDIT_OVERVIEW_URL = `${SNAP_HOST}/v1/ops/credit/overview`;
export const BENEFIT_CLAIM_URL = `${OPENGW_HOST}/api/v1/benefit/claim`;
export const BENEFIT_BALANCE_URL = `${OPENGW_HOST}/api/v1/user/tokens/balance`;
export const OPS_DELIVERY_URL = `${SNAP_HOST}/v1/ops/delivery?channel=IDE`;
export const OPS_CLAIM_URL = `${SNAP_HOST}/v1/ops/claim`;

export const CLIENT_ID = "codearts-agent";
export const REDIRECT_PATH = "/oauth/callback";
export const CHAT_USER_AGENT = "ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4";
export const REFRESH_LEAD_MS = 30 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const ICON = ICONS.codearts;
export const FREE_TAG = "免费";
export const WEBSITE = PORTAL;

export const FALLBACK_MODELS = Object.freeze([
  { id: "glm-5.3", name: "GLM-5.3", context: 200000, output: 32000, reasoning: true },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 200000, output: 32000, reasoning: true },
  { id: "openPangu-2.0", name: "openPangu 2.0", context: 128000, output: 32000, reasoning: true },
  { id: "qwen3.8-max", name: "Qwen3.8 Max", context: 200000, output: 32000, reasoning: true },
]);
