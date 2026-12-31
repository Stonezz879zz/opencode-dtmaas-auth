// Shared constants for the SCNet (超算互联网) provider.

export const ID = "scnet";
export const NAME = "超算互联网";
export const NPM = "@ai-sdk/openai-compatible";
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const WWW = "https://www.scnet.cn";
export const ACX = `${WWW}/acx`;
export const BASE = "https://api.scnet.cn/api/llm/v1";
export const WEBSITE = `${WWW}/`;
export const DEFAULT_MODEL_ID = "SCNet-Max";
export const FREE_TAG = "免费";

export const ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMjgiIGhlaWdodD0iMTI4IiB2aWV3Qm94PSIwIDAgMTI4IDEyOCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMEYxQjNEIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMjU2M0VCIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNnKSIvPjxjaXJjbGUgY3g9IjEwNCIgY3k9IjIyIiByPSIzMCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4wOCIvPjxjaXJjbGUgY3g9IjIwIiBjeT0iMTA4IiByPSIyNCIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iMC4xIi8+PHRleHQgeD0iNjQiIHk9IjgyIiBmb250LWZhbWlseT0iU2Vnb2UgVUksQXJpYWwsc2Fucy1zZXJpZiIgZm9udC1zaXplPSI0NiIgZm9udC13ZWlnaHQ9IjcwMCIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iI0RCRUFGRSI+U0M8L3RleHQ+PC9zdmc+";

export const AUTH = Object.freeze({
  sms: `${WWW}/ac/api/auth/sendDesktopClientPhoneCode.action`,
  smsLogin: `${WWW}/ac/api/auth/loginDesktopClientByPhoneCode.action`,
  passwordLogin: `${WWW}/ac/api/auth/loginDesktopClient.action`,
  tokenLogin: `${WWW}/ac/api/auth/loginDesktopClientByToken.action`,
});

export const ACX_PATH = Object.freeze({
  currentUser: "/user/users/current-user-info",
  activityApiKey: "/llm/api-key/createActivityApiKey",
  authorizeService: "/llm/account/config/authorize",
  accountStatus: "/llm/account/config/status",
  groupList: "/user/customer/group/curuser-group-list?start=0&limit=9999",
  clusterUser: "/user/users/cluster-user-detail",
  creditList: "/charge/account/llmapi/resource/list/statistics",
  activities: "/operation/market/activity/published/list",
  redeemStatus: "/market/coupon/redeem-status",
  claim: "/market/coupon/claim-and-redeem",
  redeemCoupon: "/market/coupon/activity/redeem",
});

/** RSA public key of the official desktop client login form (PKCS#1, base64). */
export const RSA_PUBLIC_KEY =
  "MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBALaXEnbjI6fjy+t9W9AiO/KS0q+b/OZFS+7ykinLbiriUx9P8BcuuHnVbXNiZp5jW70eVGBtX4DhGUPzJa1YT/8CAwEAAQ==";

export const KEY_TTL_MS = 6 * 24 * 3600 * 1000;
export const DEFAULT_TIMEOUT_MS = 20_000;
export const USAGE_TTL_MS = 60_000;
export const USAGE_FAILURE_TTL_MS = 15_000;
export const CHECKIN_COOLDOWN_MS = 30 * 60 * 1000;
export const BROWSER_LOGIN_TIMEOUT_MS = 300_000;
export const BROWSER_POLL_MS = 1_000;

export const FREE_CREDIT_EMPTY_CODE = "SCNET_FREE_CREDIT_EMPTY";
export const EMPTY_QUOTA_MESSAGE =
  "超算互联网：该模型没有可用额度（免费额度包未覆盖它或已用尽）。可在 Magpie 用量页签到领取每日礼包，或到 SCNet 控制台充值。";

export const FIXED_COUPONS = Object.freeze([
  { activityCode: "2kFHnfgb", needsSerial: true },
  { activityCode: "4BORvkfC", needsSerial: false },
]);

export const COUPON_AES_KEY = String.fromCharCode(49, 50, 51, 52, 53, 54, 55, 56, 57, 48, 97, 98, 99, 100, 101, 102);
