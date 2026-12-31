// QwenWork provider plugins for Magpie / OpenCode.
//
// Two provider ids are exported from one implementation:
//   - `qwenwork`       -> domestic site  https://gateway.qwenwork.cn
//   - `qwenwork-intl`  -> global site    https://gateway.qwenwork.ai
//
// The sites have separate accounts, credits, OAuth client ids and model keys.
// Keeping them as separate Magpie provider ids is deliberate: each provider
// gets its own `plugin-auth.json` entry, so signing in to the domestic account
// never overwrites the international account (and vice versa). Both can stay
// signed in simultaneously.

import { randomUUID } from "node:crypto";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";
import {
  buildAuthUrl,
  createPkce,
  credentialFromPayload,
  credentialOf,
  decodeJwt,
  isExpired,
  newNonce,
  pollDeviceToken,
  refreshDeviceToken,
} from "./auth.mjs";
import {
  CATALOG_PATH,
  CHAT_MODES_PATH,
  buildProviderModels,
  builtinModelCatalog,
  chatModesHeaders,
  fetchCatalog,
  fetchChatModes,
  listModelsForAccount,
  parseCatalog,
  parseChatModes,
} from "./catalog.mjs";
import { gatewayOf, resolveOptions } from "./config.mjs";
import { buildCosyHeaders, decodeBody, encodeBody } from "./cosy.mjs";
import { INFER_PATH, classifySignIn, gatewayFetch, jsonError } from "./gateway.mjs";
import {
  fetchAccountContext,
  fetchAccountOverview,
  fetchWallets,
  parseWallets,
  usageError,
  windowsFromContext,
} from "./quota.mjs";
import {
  DEFAULT_SITE_ID,
  ICON,
  MAX_INPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
  NPM,
  SITE_CN,
  SITE_IDS,
  SITE_INTL,
  SITES,
  allSites,
  fallbackModels,
  isKnownSite,
  normalizeSiteId,
  providerOf,
  siteIdOfProvider,
  siteOf,
} from "./sites.mjs";

const MAX_SIGNIN_ERROR = 500;
const REFRESH_CACHE_MS = 60_000;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

function combineSignals(...signals) {
  const list = signals.filter(Boolean);
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  return typeof AbortSignal.any === "function" ? AbortSignal.any(list) : list[list.length - 1];
}

export function createQwenworkPlugin(siteId) {
  const site = siteOf(siteId);

  return async function QwenworkPlugin(input = {}, explicitOptions = {}) {
    const fetchImpl =
      typeof explicitOptions?.fetchImpl === "function"
        ? explicitOptions.fetchImpl
        : typeof input?.fetchImpl === "function"
          ? input.fetchImpl
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new Error("QwenworkPlugin needs a fetch implementation");
    }
    const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
    const client = input?.client ?? explicitOptions?.client;
    const readOptions = () => resolveOptions(input, explicitOptions, site.id);
    const refreshCache = new Map();
    let modelCache = null;
    const renewer = createAccountRenewer({
      client,
      providerId: site.provider,
      accessOf: (auth) => String(auth?.key ?? ""),
      refreshOf: (auth) => String(auth?.metadata?.refreshToken ?? ""),
    });

    async function persistAuth(auth, metadata) {
      try {
        const set = client?.auth?.set;
        if (typeof set !== "function") return;
        await set.call(client.auth, { path: { id: site.provider }, body: { ...auth, ...metadata } });
      } catch {
        // Best-effort persistence; the in-process cache still holds the refresh.
      }
    }

    /** Returns a valid COSY-ready credential, refreshing an expired token once. */
    async function resolveCredential(getAuth, options) {
      const auth = await getAuth();
      const cred = credentialOf(auth, site.id);
      if (!cred) return null;
      const gateway = gatewayOf(auth, options, site.id);
      const secrets = [cred.token, cred.refreshToken].filter(Boolean);
      let token = cred.token;
      let refreshToken = cred.refreshToken;
      let expiresAt = cred.expiresAt;

      if (isExpired(cred, now())) {
        if (!refreshToken) {
          throw new Error("QwenWork 登录已过期且没有 refresh token，请重新登录。");
        }
        const cached = refreshCache.get(refreshToken);
        if (cached && now() - cached.at < REFRESH_CACHE_MS) {
          token = cached.value.token;
          refreshToken = cached.value.refreshToken;
          expiresAt = cached.value.expiresAt;
        } else {
          let latestAuth = auth;
          try {
            const out = await renewer.renew(
              auth,
              async (latest, tokenValue) => {
                const refreshed = await refreshDeviceToken(tokenValue, {
                  gateway: gatewayOf(latest, options, site.id),
                  fetchImpl,
                  timeoutMs: options.timeoutMs,
                });
                refreshCache.set(tokenValue, { at: now(), value: refreshed });
                refreshCache.set(refreshed.refreshToken, { at: now(), value: refreshed });
                return {
                  token: refreshed.token,
                  refreshToken: refreshed.refreshToken,
                  expiresAt: refreshed.expiresAt,
                };
              },
              (latest, next) => ({
                ...latest,
                type: "api",
                key: next.token,
                metadata: {
                  ...(isObject(latest?.metadata) ? latest.metadata : {}),
                  siteId: site.id,
                  refreshToken: next.refreshToken,
                  expiresAt: next.expiresAt,
                },
              }),
            );
            latestAuth = out.auth;
          } catch (error) {
            throw new Error(`QwenWork 续期失败：${sanitizeMessage(error?.message ?? error, secrets, 300)}`);
          }
          const refreshedCred = credentialOf(latestAuth, site.id) || cred;
          token = refreshedCred.token;
          refreshToken = refreshedCred.refreshToken;
          expiresAt = refreshedCred.expiresAt;
        }
      }

      return {
        token,
        refreshToken,
        expiresAt,
        machineId: cred.machineId || options.machineId,
        user: cred.user,
        gateway,
        cosyVersion: site.cosyVersion,
      };
    }

    async function authorizeDeviceFlow(_inputs, context = {}) {
      const options = readOptions();
      const gateway = gatewayOf({}, options, site.id);
      const machineId = options.machineId || randomUUID();
      const { verifier, challenge } = createPkce();
      const nonce = newNonce();
      const url = buildAuthUrl({
        gateway,
        clientId: site.clientId,
        redirectUri: site.redirectUri,
        challenge,
        nonce,
        machineId,
      });
      const instructions =
        `请在浏览器打开 ${site.loginUrl} 授权登录 ${site.name}：` +
        "先选择账号，再选择有可用席位的团队（企业团队使用企业积分，个人团队会扣个人积分）。" +
        "授权完成后插件会自动保存该站点的登录态；国内版与国际版可分别登录且互不覆盖。";

      return {
        url,
        opened: false,
        method: "auto",
        instructions,
        async callback(_code, { signal: callbackSignal } = {}) {
          const combined = combineSignals(context?.signal, callbackSignal);
          let canceled = false;
          const cancel = () => {
            canceled = true;
          };
          if (combined?.aborted) cancel();
          else combined?.addEventListener?.("abort", cancel, { once: true });
          try {
            const payload = await pollDeviceToken({
              gateway,
              nonce,
              verifier,
              intervalMs: options.pollMs,
              timeoutMs: options.loginTimeoutMs,
              fetchImpl,
              signal: combined,
              now,
            });
            if (canceled || combined?.aborted) return { type: "failed", error: "登录已取消。" };
            const credential = credentialFromPayload(payload, { machineId, siteId: site.id });
            return {
              type: "success",
              key: credential.key,
              accountId: credential.accountId,
              metadata: credential.metadata,
            };
          } catch (error) {
            if (canceled || combined?.aborted || error?.name === "AbortError") {
              return { type: "failed", error: "登录已取消。" };
            }
            return {
              type: "failed",
              error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR),
            };
          } finally {
            combined?.removeEventListener?.("abort", cancel);
          }
        },
      };
    }

    async function readUsage(getAuth, usageOptions = {}) {
      const options = readOptions();
      let credential;
      try {
        credential = await resolveCredential(getAuth, options);
      } catch (error) {
        return usageError(`读取 ${site.name} 登录态失败：${error?.message ?? error}`, { signIn: "expired" });
      }
      if (!credential) {
        return usageError(`未登录 ${site.name}，请先执行 magpie plugin login ${site.provider}`, {
          signIn: "expired",
        });
      }
      try {
        const { payload, wallets } = await fetchAccountOverview({
          credential,
          gateway: credential.gateway,
          fetchImpl,
          timeoutMs: options.timeoutMs,
          signal: usageOptions?.signal,
        });
        return windowsFromContext(payload, { site, wallets });
      } catch (error) {
        if (error?.kind === "auth") {
          return usageError(`QwenWork 登录已失效：${error.message}`, { signIn: "expired" });
        }
        return usageError(`读取 ${site.name} 额度失败：${error?.message ?? error}`);
      }
    }

    const optionsAtFactory = readOptions();
    const initialGateway = gatewayOf({}, optionsAtFactory, site.id);

    return {
      async config(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
        cfg.provider[site.provider] ??= {
          name: site.name,
          npm: NPM,
          api: `${initialGateway}/v1`,
          website: site.website,
          keysUrl: site.loginUrl,
          models: builtinModelCatalog(site, initialGateway),
        };
      },

      auth: {
        provider: site.provider,
        icon: ICON,
        keysUrl: site.loginUrl,
        maxConcurrency: 3,
        options: [],
        methods: [
          {
            type: "oauth",
            label: `浏览器登录 ${site.name}（Device Flow）`,
            authorize: authorizeDeviceFlow,
          },
        ],

        async loader(getAuth) {
          const initial = await getAuth();
          if (initial?.type !== "api") return {};
          const options = readOptions();

          async function ensureModels() {
            if (modelCache) return modelCache;
            try {
              const credential = await resolveCredential(getAuth, readOptions());
              if (!credential) return null;
              modelCache = await listModelsForAccount({
                credential,
                gateway: credential.gateway,
                site,
                cosyVersion: site.cosyVersion,
                machineId: credential.machineId,
                fetchImpl,
                timeoutMs: readOptions().timeoutMs,
              });
              return modelCache;
            } catch {
              return null;
            }
          }

          return {
            baseURL: `${gatewayOf(initial, options, site.id)}/v1`,
            apiKey: String(initial.key ?? ""),
            async fetch(fetchInput, init = {}) {
              return gatewayFetch(fetchInput, init, {
                getAuth,
                resolveCredential,
                readOptions,
                fetchImpl,
                site,
                lookupModel: ensureModels,
                now,
              });
            },
          };
        },

        async usage(getAuth, _provider, usageOptions = {}) {
          return readUsage(getAuth, usageOptions);
        },
      },

      provider: {
        id: site.provider,

        async models(provider, context = {}) {
          const previous = isObject(provider?.models) ? provider.models : {};
          const auth = context?.auth;
          const options = readOptions();
          let credential;
          try {
            credential = auth ? await resolveCredential(() => Promise.resolve(auth), options) : null;
          } catch (error) {
            throw signInError(error?.message ?? error);
          }
          if (!credential) return previous;

          try {
            const models = await listModelsForAccount({
              credential,
              gateway: credential.gateway,
              site,
              cosyVersion: site.cosyVersion,
              machineId: credential.machineId,
              fetchImpl,
              timeoutMs: options.timeoutMs,
              signal: context?.signal,
            });
            modelCache = models;
            return models;
          } catch (error) {
            if (error?.kind === "auth" || error?.signIn === "expired") {
              throw signInError(error?.message ?? error);
            }
            const fallback = Object.assign(
              {},
              Object.keys(previous).length ? previous : builtinModelCatalog(site, credential.gateway),
            );
            fallback[Symbol.for("magpie.fellBack")] = true;
            fallback[Symbol.for("magpie.fellBackWhy")] =
              `${site.name} 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [credential.token], 300)}`;
            modelCache = fallback;
            return fallback;
          }
        },
      },
    };
  };
}

export const QwenworkPlugin = createQwenworkPlugin(SITE_CN);
export const QwenworkIntlPlugin = createQwenworkPlugin(SITE_INTL);

export const _qwenwork = {
  SITE_CN,
  SITE_INTL,
  DEFAULT_SITE_ID,
  SITE_IDS,
  SITES,
  ICON,
  NPM,
  MAX_INPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
  createQwenworkPlugin,
  allSites,
  fallbackModels,
  isKnownSite,
  normalizeSiteId,
  providerOf,
  siteIdOfProvider,
  siteOf,
  createPkce,
  newNonce,
  buildAuthUrl,
  decodeJwt,
  pollDeviceToken,
  credentialFromPayload,
  credentialOf,
  isExpired,
  refreshDeviceToken,
  resolveOptions,
  gatewayOf,
  buildCosyHeaders,
  encodeBody,
  decodeBody,
  CATALOG_PATH,
  CHAT_MODES_PATH,
  parseCatalog,
  parseChatModes,
  buildProviderModels,
  builtinModelCatalog,
  chatModesHeaders,
  fetchCatalog,
  fetchChatModes,
  listModelsForAccount,
  windowsFromContext,
  fetchAccountContext,
  fetchWallets,
  parseWallets,
  fetchAccountOverview,
  usageError,
  gatewayFetch,
  classifySignIn,
  jsonError,
  INFER_PATH,
};
