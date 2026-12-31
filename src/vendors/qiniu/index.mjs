// Qiniu Cloud (七牛云) provider plugin for Magpie / OpenCode.
//
// Provider id: qiniu -> model ids look like qiniu/<model-id>.
//   - Sign-in: a permanent Qiniu API Key (sk-…), validated against the
//     monthly billing endpoint (401 = invalid key, 403 = no billing access,
//     network errors never block saving).
//   - Models:  market catalogue (api.modelink.ai) merged with gateway
//     /models availability, chat models only, with built-in fallback.
//   - Usage:   monthly estimated cost and per-unit usage by API key; optional
//     Qiniu AK/SK account balance via MAGPIE_QINIU_AK / MAGPIE_QINIU_SK.
//   - Gateway: OpenAI-compatible passthrough, URL pinned to api.qnaigc.com.

import {
  BASE,
  COST_URL,
  ICON,
  ID,
  KEYS_URL,
  MARKET_URL,
  NAME,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import { keyOf, keyProblem } from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import { buildModel, fallbackCatalog, isChatModel, listModels, normalizeMarketModel } from "./models.mjs";
import { AccountError, accountUsage, readBill } from "./quota.mjs";
import { classifySignIn, gatewayFetch, mapGatewayBody, requestHeaders, stripModelPrefix } from "./gateway.mjs";
import { requestSignal, sanitizeMessage } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

export async function QiniuPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("QiniuPlugin needs a fetch implementation");
  const readOptions = () => resolveOptions(input, explicitOptions);

  async function validateKeyOnline(key, options) {
    try {
      await readBill({ key, fetchImpl, costURL: options.costURL, timeoutMs: options.timeoutMs });
      return { ok: true };
    } catch (error) {
      if (error instanceof AccountError && error.signIn === "expired") return { ok: false, error: error.message };
      if (error instanceof AccountError && error.forbidden) return { ok: false, error: error.message };
      return { ok: true };
    }
  }

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: options.baseURL,
        website: WEBSITE,
        keysUrl: KEYS_URL,
        models: fallbackCatalog(options.baseURL),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      keysUrl: KEYS_URL,
      maxConcurrency: 4,

      methods: [
        {
          type: "api",
          label: "七牛云 API Key（sk-…）",
          prompts: [
            {
              type: "password",
              key: "key",
              message: "七牛云 API Key",
              placeholder: "sk-…（https://portal.qiniu.com/ai-inference/api-key 创建）",
              validate: (value) => keyProblem(String(value ?? "").trim()),
            },
          ],
          async authorize(inputs) {
            const key = String(inputs?.key ?? inputs?.apiKey ?? "").trim();
            const problem = keyProblem(key);
            if (problem) return { type: "failed", error: problem };
            const options = readOptions();
            const check = await validateKeyOnline(key, options);
            if (!check.ok) return { type: "failed", error: sanitizeMessage(check.error, [key], MAX_SIGNIN_ERROR) };
            return { type: "success", key, metadata: { loginMethod: "api-key" } };
          },
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        const key = keyOf(initial);
        if (!key) return {};
        const options = readOptions();
        return {
          baseURL: baseURLOf(initial, options),
          apiKey: key,
          fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { getAuth, readOptions, fetchImpl }),
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { error: `读取七牛云账号失败：${error?.message ?? error}`, windows: [], signIn: "kept" };
        }
        const key = keyOf(auth);
        if (!key) return { error: "未登录七牛云，请先添加 API Key。", windows: [], signIn: "expired" };
        const options = readOptions();
        return accountUsage({
          key,
          fetchImpl,
          costURL: options.costURL,
          timeoutMs: options.timeoutMs,
          signal: usageOptions?.signal,
        });
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const key = keyOf(context?.auth);
        if (!key) return previous;
        const options = readOptions();
        const baseURL = baseURLOf(context.auth, options);
        try {
          return await listModels({
            apiKey: key,
            baseURL,
            marketURL: options.marketURL,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: context?.signal,
          });
        } catch (error) {
          if (error?.signIn === "expired") {
            throw Object.assign(new Error(sanitizeMessage(error.message, [key], 400)), { signIn: "expired" });
          }
          return Object.keys(previous).length ? previous : fallbackCatalog(baseURL);
        }
      },
    },
  };
}

export const _qiniu = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  MARKET_URL,
  COST_URL,
  WEBSITE,
  KEYS_URL,
  keyOf,
  keyProblem,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  resolveTargetURL,
  buildModel,
  fallbackCatalog,
  isChatModel,
  normalizeMarketModel,
  listModels,
  AccountError,
  readBill,
  accountUsage,
  classifySignIn,
  gatewayFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
};
