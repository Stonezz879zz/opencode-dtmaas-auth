// OpenCode Zen Free provider plugin for Magpie / OpenCode.
//
// Provider id: opencode-zen-free -> model ids look like
// opencode-zen-free/big-pickle.
//   - Sign-in: shared public credential `public` (no personal key).
//   - Models:  GET https://opencode.ai/inference/v1/models filtered to free
//     models, with a built-in snapshot fallback.
//   - Usage:   Zen exposes no remaining-quota data for the free tier.
//   - Gateway: sends OpenCode's own headers (UA, b3/traceparent, session,
//     project), injects the environment block and OpenCode's core tool
//     stand-ins, renames agent tools to fn_<sha256> so the free tier accepts
//     requests it would otherwise refuse as not coming from OpenCode.

import {
  BASE,
  FALLBACK_MODELS,
  ICON,
  ID,
  MODELS_URL,
  NAME,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import { keyOf, requirePublic, signInRecord } from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import { discoverModels, fallbackCatalog } from "./models.mjs";
import {
  classifySignIn,
  ensureEnvBlock,
  envBlock,
  gatewayFetch,
  normalizeTools,
  opencodeHeaders,
  projectIdOf,
  traceHeaders,
} from "./gateway.mjs";

export async function ZenFreePlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("ZenFreePlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);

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
        models: fallbackCatalog(options.baseURL),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,

      methods: [
        {
          type: "oauth",
          label: "免密钥登录（OpenCode Zen Free 公共凭据 public）",
          async authorize() {
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "OpenCode Zen Free 使用公共凭据 public，无需填写密钥，直接完成即可。",
              async callback() {
                return signInRecord(now());
              },
            };
          },
        },
        {
          type: "api",
          label: "API Key（兼容入口，任意值均按 public 处理）",
          prompts: [
            {
              type: "text",
              key: "key",
              message: "输入 public",
              placeholder: "public",
              validate: (value) => (String(value ?? "").trim() ? undefined : "请输入 public"),
            },
          ],
          async authorize() {
            return signInRecord(now());
          },
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        if (!initial) return {};
        const options = readOptions();
        return {
          baseURL: baseURLOf(initial, options),
          apiKey: requirePublic(initial),
          fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { getAuth, readOptions, fetchImpl }),
        };
      },

      async usage() {
        return { plan: "OpenCode Zen Free", windows: [] };
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const options = readOptions();
        if (!context?.auth) return Object.keys(previous).length ? previous : fallbackCatalog(options.baseURL);
        try {
          return await discoverModels({
            fetchImpl,
            modelsURL: options.modelsURL,
            timeoutMs: options.timeoutMs,
            clientVersion: options.clientVersion,
            baseURL: options.baseURL,
            signal: context?.signal,
          });
        } catch (error) {
          const fallback = Object.assign({}, Object.keys(previous).length ? previous : fallbackCatalog(options.baseURL));
          if (!Object.keys(fallback).length) throw error;
          return fallback;
        }
      },
    },
  };
}

export const _zenFree = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  MODELS_URL,
  WEBSITE,
  FALLBACK_MODELS,
  keyOf,
  requirePublic,
  signInRecord,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  resolveTargetURL,
  discoverModels,
  fallbackCatalog,
  ensureEnvBlock,
  envBlock,
  normalizeTools,
  opencodeHeaders,
  projectIdOf,
  traceHeaders,
  classifySignIn,
  gatewayFetch,
};
