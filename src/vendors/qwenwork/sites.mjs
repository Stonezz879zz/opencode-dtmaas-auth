// QwenWork (千问办公) site presets.
//
// The domestic (.cn) and international (.ai) sites speak the same protocol but
// are separate deployments: different gateway host, OAuth client id, device
// deeplink scheme, client version and model keys. Accounts and credits are not
// shared, so each site is exposed as its own Magpie provider and keeps its own
// credentials. That is what lets a domestic account and an international
// account stay signed in at the same time instead of overwriting each other.

export const SITE_CN = "cn";
export const SITE_INTL = "intl";
export const NPM = "@ai-sdk/openai-compatible";

export const MAX_INPUT_TOKENS = 1_000_000;
export const MAX_OUTPUT_TOKENS = 32_000;

export const ICON =
  "data:image/svg+xml;base64," +
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0B4FD8"/>
      <stop offset="1" stop-color="#22B8F0"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#bg)"/>
  <circle cx="64" cy="64" r="30" fill="none" stroke="#FFFFFF" stroke-width="10"/>
  <path d="M84 84 L104 104" stroke="#FFFFFF" stroke-width="12" stroke-linecap="round"/>
  <circle cx="64" cy="64" r="7" fill="#FFFFFF"/>
</svg>`,
  ).toString("base64");

const CN_MODELS = Object.freeze([
  Object.freeze({
    key: "pro",
    name: "千问办公 高级（Pro）",
    rate: 1,
    vision: true,
    reasoning: false,
    tools: true,
    isDefault: true,
  }),
  Object.freeze({
    key: "flash",
    name: "千问办公 标准（Qwen3.8-Flash）",
    rate: 0.1,
    vision: true,
    reasoning: false,
    tools: true,
  }),
  Object.freeze({
    key: "frontier-1",
    name: "千问办公 Qwen4-Max 预览",
    rate: 0.4,
    vision: true,
    reasoning: false,
    tools: true,
  }),
  Object.freeze({
    key: "qwen3.8-max-preview",
    name: "千问办公 Qwen3.8-Max",
    rate: 1.1,
    vision: true,
    reasoning: false,
    tools: true,
  }),
]);

const INTL_MODELS = Object.freeze([
  Object.freeze({
    key: "qwork-advanced",
    name: "QwenWork Pro",
    rate: 1,
    vision: true,
    reasoning: false,
    tools: true,
    isDefault: true,
  }),
  Object.freeze({
    key: "qwork-auto",
    name: "QwenWork Standard（Qwen3.8-Flash）",
    rate: 0.1,
    vision: true,
    reasoning: false,
    tools: true,
  }),
  Object.freeze({
    key: "qwork-ultimate",
    name: "QwenWork Flagship",
    rate: 1,
    vision: true,
    reasoning: false,
    tools: true,
  }),
]);

export const SITES = Object.freeze({
  [SITE_CN]: Object.freeze({
    id: SITE_CN,
    provider: "qwenwork",
    name: "QwenWork 千问办公（国内版）",
    shortName: "千问办公",
    gateway: "https://gateway.qwenwork.cn",
    website: "https://qwenwork.cn",
    loginUrl: "https://qwenwork.cn/app",
    clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb",
    redirectUri: "qwenwork-cn://",
    cosyVersion: "1.1.32",
    appVersion: "1.5.0",
    appReleaseVersion: "1.5.0-26110306",
    appBuild: "26110306",
    channel: "stable",
    wallets: true,
    fallbackModels: CN_MODELS,
  }),
  [SITE_INTL]: Object.freeze({
    id: SITE_INTL,
    provider: "qwenwork-intl",
    name: "QwenWork Global（国际版）",
    shortName: "QwenWork Global",
    gateway: "https://gateway.qwenwork.ai",
    website: "https://qwenwork.ai",
    loginUrl: "https://qwenwork.ai/signin",
    clientId: "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a",
    redirectUri: "qwenwork://",
    cosyVersion: "1.1.71",
    appVersion: "1.4.1",
    appReleaseVersion: "1.4.1-26111002",
    appBuild: "26111002",
    channel: "stable",
    wallets: false,
    fallbackModels: INTL_MODELS,
  }),
});

export const SITE_IDS = Object.freeze([SITE_CN, SITE_INTL]);
export const DEFAULT_SITE_ID = SITE_CN;

/** Accepts cn/intl/global/ai/provider ids; unknown values fall back to .cn. */
export function normalizeSiteId(value) {
  if (typeof value !== "string") return DEFAULT_SITE_ID;
  const raw = value.trim().toLowerCase();
  if (
    raw === SITE_INTL ||
    raw === "global" ||
    raw === "ai" ||
    raw === "international" ||
    raw === "qwenwork-intl" ||
    raw === "qwenwork-global"
  ) {
    return SITE_INTL;
  }
  return SITE_CN;
}

export function isKnownSite(value) {
  if (typeof value !== "string") return false;
  const raw = value.trim().toLowerCase();
  return (
    raw === SITE_CN ||
    raw === SITE_INTL ||
    raw === "global" ||
    raw === "ai" ||
    raw === "international" ||
    raw === "qwenwork" ||
    raw === "qwenwork-cn" ||
    raw === "qwenwork-intl" ||
    raw === "qwenwork-global" ||
    raw === "china"
  );
}

export function siteOf(value) {
  return SITES[normalizeSiteId(value)] ?? SITES[DEFAULT_SITE_ID];
}

export function allSites() {
  return SITE_IDS.map((id) => SITES[id]);
}

/** Provider id for a site id. */
export function providerOf(siteId) {
  return siteOf(siteId).provider;
}

/** Site id for a provider id; unknown values fall back to .cn. */
export function siteIdOfProvider(provider) {
  const hit = SITE_IDS.find((id) => SITES[id].provider === provider);
  return hit ?? DEFAULT_SITE_ID;
}

/** Built-in fallback catalogue (before the live /model/list request succeeds). */
export function fallbackModels(siteId) {
  return siteOf(siteId).fallbackModels.map((model) => ({ ...model }));
}
