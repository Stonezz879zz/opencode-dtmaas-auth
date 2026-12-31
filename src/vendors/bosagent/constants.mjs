// Shared constants for the BosAgent (博思智能体) provider.
//
// Provider id: bosagent -> model ids look like bosagent/DeepSeek-V4.1-Flash.
//
// BosAgent (https://bosagent.cn / https://bosagent.ai, repo
// github.com/varium-ai/bos-agent-ai) is a local AI agent workspace whose
// official channel ("bos-official") is served by BosAgent's own hosted API.
// The channel is billed in Credits / points and is *not* a plain
// OpenAI-compatible service: every request must carry a BOS-AUTH-V2 signed
// request envelope (see auth.mjs).
//
// The host, endpoints and model catalog below were reverse-engineered from
// the shipped native SDK (bos_sdk.dll) and the local desktop.json auth
// catalog. See docs/vendors/bosagent.md for the full record.

import { ICONS } from "../../shared/icons.mjs";

export const ID = "bosagent";
export const NAME = "BosAgent";
export const NPM = "@ai-sdk/openai-compatible";
export const WEBSITE = "https://bosagent.cn/";
export const ICON = ICONS.zen;

// Official hosted API. Confirmed from the native SDK string table; the
// /official/v1/models endpoint returns 401 without a signed envelope.
export const BASE = "https://bos-agent-api.bosagent.cn";
export const MODELS_URL = `${BASE}/official/v1/models`;
export const CHAT_URL = `${BASE}/official/v1/chat/completions`;
export const OPERATIONS_URL = `${BASE}/official/v1/operations`;

// Growth / credits / check-in endpoints (all under the same signed host).
export const GROWTH_BASE = `${BASE}/user/growth`;
export const CHECKIN_URL = `${GROWTH_BASE}/checkin`;
export const CHECKINS_URL = `${GROWTH_BASE}/checkins`;
export const USAGE_URL = `${GROWTH_BASE}/usage`;
export const REWARDS_URL = `${GROWTH_BASE}/rewards`;
export const GIFTS_URL = `${GROWTH_BASE}/gifts`;
export const GIFTS_CLAIM_URL = `${GROWTH_BASE}/gifts/claim`;
export const REDEEM_URL = `${GROWTH_BASE}/redeem`;
export const BILLING_ENTITLEMENT_URL = `${BASE}/user/billing/entitlement`;
export const BILLING_PLANS_URL = `${BASE}/public/billing/plans`;
export const BILLING_CREDIT_PACKS_URL = `${BASE}/public/billing/credit-packs`;

// PC pairing (E2EE) login pages. Region defaults to cn.
export const PAIR_URL_CN = "https://bosagent.cn/pair";
export const PAIR_URL_GLOBAL = "https://bosagent.ai/pair";

// BOS-AUTH-V2 request signature scheme. The native SDK signs with a
// client-side key derived from the local keystore; the scheme name and the
// exact header set are confirmed, the key material is not.
export const AUTH_SCHEME = "BOS-AUTH-V2";
export const AUTH_HEADERS = Object.freeze([
  "x-user-id",
  "x-device-id",
  "x-timestamp",
  "x-sign",
  "bos-nonce",
]);

export const DEFAULT_TIMEOUT_MS = 20_000;
export const FREE_TAG = "免费";

// Catalog snapshot captured from the local desktop.json authCatalogs
// (region cn, environment prod). pointsMultiplier is the Credits-per-token
// factor advertised by the official channel.
export const FALLBACK_MODELS = Object.freeze([
  { id: "DeepSeek-V4.1-Flash", name: "BosAgent · DeepSeek-V4.1-Flash", pointsMultiplier: "1.00" },
  { id: "GLM-5.3-Flash", name: "BosAgent · GLM-5.3-Flash", pointsMultiplier: "1.00" },
  { id: "gpt-6-luna", name: "BosAgent · gpt-6-luna", pointsMultiplier: "1.71" },
  { id: "gpt-6.2-astra", name: "BosAgent · gpt-6.2-astra", pointsMultiplier: "51.23" },
  { id: "gpt-6.2-sol", name: "BosAgent · gpt-6.2-sol", pointsMultiplier: "13.71" },
  { id: "gpt-6.3-astra", name: "BosAgent · gpt-6.3-astra", pointsMultiplier: "51.23" },
]);

export const DEFAULT_OPTIONS = Object.freeze({
  baseURL: BASE,
  modelsURL: MODELS_URL,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  region: "cn",
});