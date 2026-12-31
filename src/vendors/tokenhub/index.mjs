// Tencent Cloud TokenHub provider plugin for Magpie / OpenCode.
//
// Provider id: tokenhub -> model ids look like tokenhub/hy4-flash.
//   - Sign-in: browser OAuth (Tencent Cloud login via the open-source TokenHub
//     CLI OAuth portal) with a loopback callback; a zero-input method also
//     discovers and verifies an active API key (personal Token Plan shared key
//     first, then standard TokenHub API keys). API-key-only sign-in remains
//     available for headless environments.
//   - Models:  GET /v1/models (or /plan/v3/models for Token Plan keys), enriched
//              by the control-plane DescribeModelList when signed in via OAuth.
//   - Usage:   personal Token Plan credits, API key token quotas and last-30-day
//              token usage mapped to Magpie's auth.usage windows.
//   - Gateway: OpenAI-compatible /chat/completions passthrough with streaming,
//              auth injection, URL pinning and TokenHub 6-digit error mapping.

import {
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  MISSING_CONTROL_HELP,
  MODEL_CATALOG_TTL_MS,
  MODEL_TAGS,
  NAME,
  NPM,
  PERSONAL_PLAN_SERIES,
  SITES,
} from "./constants.mjs";
import {
  apiKeyProblem,
  cloudOf,
  extractApiKey,
  keyOf,
  keyTypeOf,
  oauthOf,
  regionOf,
  siteOf,
} from "./auth.mjs";
import {
  apiRegionOf,
  baseURLOf,
  cloudContextOf,
  collectRawOptions,
  consoleBaseURLOf,
  normalizeBaseURL,
  normalizeOptions,
  planBaseURLOf,
  portalForSite,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import {
  describeCloudApiKey,
  describeTokenPlanPersonalModelList,
  describeTokenPlanPersonalPackage,
  describeTokenPlanPersonalSharedKey,
  describeTokenPlanPersonalSharedKeySecret,
  describeUsageRank,
  discoverApiKey,
  fetchAccountIdentity,
  listCloudApiKeys,
  listCloudModels,
  rankApiKeyCandidates,
  verifyKeyAtBase,
} from "./cloud.mjs";
import { classifySignIn, gatewayFetch, handleResponse, mapGatewayBody, readRequest, requestHeaders, stripModelPrefix } from "./gateway.mjs";
import { TokenhubError, isObject, sanitizeMessage } from "./http.mjs";
import {
  buildProviderModels,
  cloudModelMap,
  fetchApiModels,
  listModelsForAccount,
  modelsUrl,
  normalizeModel,
} from "./models.mjs";
import { formatAmount, formatTokens, parseTime, readUsage, tierLabelOf, usageError, usageFromData } from "./quota.mjs";
import { buildOAuthAuthorizeUrl, callbackUrlOf, getTempCred, refreshUserToken, tokenBaseOf, tokenFromCallbackQuery } from "../../shared/tencent/oauth.mjs";
import { beginOAuthLogin, ensureTencentCloudCredential } from "../../shared/tencent/oauth.mjs";
import { cloudApiCall, cloudApiErrorKind, fetchTencentAccountIdentity, tc3Authorization } from "../../shared/tencent/tc3.mjs";
import { cookieHeaderFromCookies, launchSystemBrowser } from "../../shared/browser.mjs";
import { MODEL_SPECS, isKnownNonChat, lookupModelSpec, parseTokenCount } from "./catalog.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

const BROWSER_LOGIN_INSTRUCTIONS =
  "已在系统浏览器打开腾讯云登录页：请完成腾讯云账号登录并保持窗口打开，登录成功后插件会自动捕获登录 Cookie、关闭浏览器，并发现、校验可用的 TokenHub API Key。";

const CANCELED_LOGIN_ERROR = "登录已取消。";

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

export async function TokenhubPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("TokenhubPlugin needs a fetch implementation");
  }
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const client = input?.client ?? explicitOptions?.client;
  const readOptions = () => resolveOptions(input, explicitOptions);

  let activeLogin = null;
  const credentialCache = new Map();
  let catalogCache = null;
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf: (auth) => keyOf(auth) || oauthOf(auth).accessToken,
    refreshOf: (auth) => oauthOf(auth).refreshToken || oauthOf(auth).accessToken || keyOf(auth),
  });

  async function persistAuth(auth, metadata) {
    try {
      const set = client?.auth?.set;
      if (typeof set !== "function") return;
      await set.call(client.auth, { path: { id: ID }, body: { ...auth, metadata } });
    } catch {
      // Best-effort persistence; the in-memory cache still holds refreshed credentials.
    }
  }

  async function startOAuthLogin({ signal } = {}) {
    if (activeLogin) activeLogin.cancel();
    const options = readOptions();
    const handle = await beginOAuthLogin({
      portal: options.portal,
      site: options.site,
      timeoutMs: options.loginTimeoutMs,
      fetchImpl,
      signal,
      ...(typeof explicitOptions?.oauthPortStart === "number"
        ? { portStart: explicitOptions.oauthPortStart }
        : {}),
      ...(typeof explicitOptions?.oauthPortCount === "number"
        ? { portCount: explicitOptions.oauthPortCount }
        : {}),
      landingUrl: options.portal.landingUrl,
      label: "腾讯云",
    });
    handle.promise.catch(() => {});
    return { handle, options };
  }

  /**
   * Launches the system browser on the OAuth authorize URL, waits for the
   * loopback callback to obtain tokens, then reads Tencent Cloud cookies from
   * the disposable browser before closing it.
   */
  function launchOAuthBrowser(handle, options, signal) {
    const controller = new AbortController();
    const combined = combineSignals(signal, controller.signal);
    const browserLauncher =
      typeof explicitOptions?.browserLauncher === "function"
        ? explicitOptions.browserLauncher
        : launchSystemBrowser;
    const promise = (async () => {
      let session = null;
      try {
        session = await browserLauncher({
          loginUrl: handle.url,
          browserPath: options.browserPath ?? "",
          env: explicitOptions?.env,
          platform: explicitOptions?.platform,
          ...(explicitOptions?.launcherOptions ?? {}),
          signal: combined,
          envVars: ["TOKENHUB_BROWSER_PATH", "TOKENHUB_BROWSER", "MAGPIE_BROWSER_PATH"],
          profilePrefix: "magpie-tokenhub-login-",
          guidance:
            "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path / TOKENHUB_BROWSER_PATH 指定浏览器，也可以改用「TokenHub API Key（仅模型与推理）」登录。",
        });
        if (!session || typeof session.cookies !== "function" || typeof session.close !== "function") {
          throw new Error("浏览器登录启动器没有返回有效的会话");
        }
        const captured = await handle.promise;
        let consoleCookie = "";
        try {
          const cookies = await session.cookies();
          consoleCookie = cookieHeaderFromCookies(cookies, new URL(options.portal.authUrl).origin);
        } catch {
          consoleCookie = "";
        }
        return { ...captured, consoleCookie };
      } catch (error) {
        // Close the loopback listener if browser launch failed or OAuth timed out.
        handle.cancel();
        throw error;
      } finally {
        try {
          await session?.close?.();
        } catch {
          // best-effort browser close
        }
      }
    })();
    promise.catch(() => {});
    return {
      promise,
      cancel(reason) {
        if (!controller.signal.aborted) controller.abort(reason);
        handle.cancel(reason);
      },
    };
  }

  async function authorizeBrowserLogin({ requireKey = false, inputs, signal } = {}) {
    let key = "";
    if (requireKey) {
      key = extractApiKey(inputs);
      const problem = apiKeyProblem(key);
      if (problem) throw new Error(problem);
    }

    const { handle, options } = await startOAuthLogin({ signal });
    const browserFlow = launchOAuthBrowser(handle, options, signal);
    const loginHandle = { cancel: (reason) => browserFlow.cancel(reason) };
    activeLogin = loginHandle;
    const clear = () => {
      if (activeLogin === loginHandle) activeLogin = null;
    };
    browserFlow.promise.then(clear, clear);
    const secrets = [key].filter(Boolean);

    return {
      url: "",
      opened: true,
      method: "auto",
      instructions: BROWSER_LOGIN_INSTRUCTIONS,
      async callback(_code, { signal: callbackSignal } = {}) {
        let canceled = Boolean(callbackSignal?.aborted);
        const cancel = () => {
          canceled = true;
          browserFlow.cancel();
        };
        if (callbackSignal?.aborted) cancel();
        else callbackSignal?.addEventListener?.("abort", cancel, { once: true });

        let captured = null;
        try {
          captured = await browserFlow.promise;
          if (canceled || callbackSignal?.aborted) {
            return { type: "failed", error: CANCELED_LOGIN_ERROR };
          }

          const { token, credential } = captured;
          const oauth = {
            openId: token.openId,
            accessToken: token.accessToken,
            refreshToken: token.refreshToken,
            expiresAt: token.expiresAt,
          };
          secrets.push(oauth.accessToken, oauth.refreshToken, credential.secretId, credential.secretKey, credential.token);
          const site = options.site;
          const region = options.region;
          const metadata = {
            loginMethod: "browser",
            site,
            region,
            oauth,
            cloud: credential,
            ...(captured.consoleCookie ? { consoleCookie: captured.consoleCookie } : {}),
          };
          const combinedSignal = combineSignals(signal, callbackSignal);
          const cloudCtx = {
            fetchImpl,
            cloud: credential,
            site,
            region,
            apiEndpoint: options.apiEndpoint,
            apiVersion: options.apiVersion,
            apiRegion: options.apiRegion,
            camEndpoint: options.camEndpoint,
            portal: options.portal,
            timeoutMs: options.timeoutMs,
            signal: combinedSignal,
            now,
            secrets,
          };

          let identity = null;
          try {
            identity = await fetchAccountIdentity(cloudCtx);
          } catch {
            // Identity is optional; DescribeApiKey / OAuth openId provide fallbacks.
          }
          if (identity) {
            metadata.uin = identity.uin;
            metadata.ownerUin = identity.ownerUin;
            if (identity.appId) metadata.appId = identity.appId;
          }

          if (key) {
            metadata.apiKeyType = keyTypeOf(key);
            return {
              type: "success",
              key,
              accountId: metadata.uin || oauth.openId,
              metadata,
            };
          }

          if (canceled || callbackSignal?.aborted) {
            return { type: "failed", error: CANCELED_LOGIN_ERROR };
          }

          const discovery = await discoverApiKey({ ctx: cloudCtx, options, identity });
          if (!discovery.ok) {
            return {
              type: "failed",
              error: sanitizeMessage(discovery.error, secrets, MAX_SIGNIN_ERROR),
            };
          }
          metadata.apiKeyId = discovery.apiKeyId;
          metadata.apiKeyName = discovery.apiKeyName;
          metadata.apiKeyType = discovery.apiKeyType;
          if (discovery.series) metadata.planSeries = discovery.series;
          if (discovery.uin) metadata.uin = discovery.uin;
          if (discovery.appId) metadata.appId = discovery.appId;
          return {
            type: "success",
            key: discovery.key,
            accountId: metadata.uin || oauth.openId,
            metadata,
          };
        } catch (error) {
          if (
            canceled ||
            callbackSignal?.aborted ||
            signal?.aborted ||
            error?.name === "AbortError" ||
            error?.kind === "abort"
          ) {
            return { type: "failed", error: CANCELED_LOGIN_ERROR };
          }
          return {
            type: "failed",
            error: sanitizeMessage(error?.message ?? error, secrets, MAX_SIGNIN_ERROR),
          };
        } finally {
          callbackSignal?.removeEventListener?.("abort", cancel);
        }
      },
    };
  }

  async function authorizeKeyOnly(inputs) {
    const key = extractApiKey(inputs);
    const problem = apiKeyProblem(key);
    if (problem) return { type: "failed", error: problem };
    return { type: "success", key, metadata: {} };
  }

  async function cloudStateFor(auth, options, { force = false } = {}) {
    return renewer.withLock(auth, async (lockArg) => {
      const latest = await renewer.latestOf(lockArg, auth);
      const cloudCtx = cloudContextOf(latest, options);
      const oauth = oauthOf(latest);
      const cloud = cloudOf(latest);
      const nowMs = now();
      const state = await ensureTencentCloudCredential(
        { oauth, cloud, site: cloudCtx.site, portal: cloudCtx.portal, force },
        { fetchImpl, timeoutMs: options.timeoutMs, now: () => nowMs, cache: credentialCache },
      );
      if (state.changed) {
        const md = isObject(latest.metadata) ? latest.metadata : {};
        await persistAuth(latest, {
          ...md,
          site: md.site ?? cloudCtx.site,
          region: md.region ?? cloudCtx.region,
          oauth: state.oauth,
          cloud: state.cloud,
        });
      }
      return { state, cloudCtx };
    });
  }

  function buildCloudCtx(auth, options, state, cloudCtx) {
    const oauth = oauthOf(auth);
    const md = isObject(auth.metadata) ? auth.metadata : {};
    const storedCloud = cloudOf(auth);
    const secrets = [
      keyOf(auth),
      oauth.accessToken,
      oauth.refreshToken,
      storedCloud.secretId,
      storedCloud.secretKey,
      storedCloud.token,
      state.cloud.secretId,
      state.cloud.secretKey,
      state.cloud.token,
    ].filter(Boolean);
    return {
      fetchImpl,
      cloud: state.cloud,
      site: cloudCtx.site,
      region: cloudCtx.region,
      apiEndpoint: cloudCtx.apiEndpoint,
      apiVersion: cloudCtx.apiVersion,
      apiRegion: cloudCtx.apiRegion,
      camEndpoint: cloudCtx.camEndpoint,
      portal: cloudCtx.portal,
      timeoutMs: options.timeoutMs,
      now,
      secrets,
    };
  }

  async function loadCloudCatalog(auth, options) {
    if (!options.useControlPlaneModels) return null;
    const oauth = oauthOf(auth);
    if (!oauth.refreshToken && !oauth.accessToken) return null;
    const cacheKey = `${siteOf(auth, options)}|${regionOf(auth, options)}`;
    const stamp = now();
    if (catalogCache && catalogCache.key === cacheKey && stamp - catalogCache.at < MODEL_CATALOG_TTL_MS) {
      return catalogCache.value;
    }
    const { state, cloudCtx } = await cloudStateFor(auth, options);
    const ctx = buildCloudCtx(auth, options, state, cloudCtx);
    const models = await listCloudModels(ctx);
    const map = cloudModelMap(models);
    catalogCache = { key: cacheKey, at: stamp, value: map };
    return map;
  }

  async function loadPlanModels(auth, options) {
    const oauth = oauthOf(auth);
    if (!oauth.refreshToken && !oauth.accessToken) return null;
    const { state, cloudCtx } = await cloudStateFor(auth, options);
    const ctx = buildCloudCtx(auth, options, state, cloudCtx);
    const seen = new Map();
    for (const series of PERSONAL_PLAN_SERIES) {
      const models = await describeTokenPlanPersonalModelList(ctx, series.productType);
      for (const model of models) {
        const id = String(model?.ModelId ?? "").trim();
        if (id && !seen.has(id.toLowerCase())) seen.set(id.toLowerCase(), model);
      }
    }
    return [...seen.values()];
  }

  const optionsAtFactory = readOptions();

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: options.baseURL,
        website: options.website,
        keysUrl: options.keysUrl,
        models: {},
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      keysUrl: optionsAtFactory.keysUrl,
      maxConcurrency: 4,
      options: AUTH_OPTION_SPECS,

      methods: [
        {
          type: "oauth",
          label: "浏览器登录（自动发现 API Key）",
          authorize: (_inputs, { signal } = {}) => authorizeBrowserLogin({ requireKey: false, signal }),
        },
        {
          type: "oauth",
          label: "浏览器登录 + 手动 API Key",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "TokenHub API Key",
              placeholder: "sk-...（TokenHub 控制台 › API Key 管理；Token Plan 密钥为 sk-tp-...）",
              validate: (value) => apiKeyProblem(value),
            },
          ],
          authorize: (inputs, { signal } = {}) =>
            authorizeBrowserLogin({ requireKey: true, inputs, signal }),
        },
        {
          type: "api",
          label: "TokenHub API Key（仅模型与推理）",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "TokenHub API Key",
              placeholder: "sk-...（TokenHub 控制台 › API Key 管理；Token Plan 密钥为 sk-tp-...）",
              validate: (value) => apiKeyProblem(value),
            },
          ],
          authorize: authorizeKeyOnly,
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        if (initial?.type !== "api" || !keyOf(initial)) return {};
        const options = readOptions();
        return {
          baseURL: baseURLOf(initial, options),
          apiKey: keyOf(initial),
          async fetch(fetchInput, init = {}) {
            return gatewayFetch(fetchInput, init, { getAuth, readOptions, fetchImpl });
          },
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        return readUsage(getAuth, {
          fetchImpl,
          readOptions,
          now,
          signal: usageOptions?.signal,
          cache: credentialCache,
          client,
          withLock: (auth, fn) =>
            renewer.withLock(auth, async (lockArg) => fn(await renewer.latestOf(lockArg, auth))),
        });
      },
    },

    provider: {
      id: ID,

      async models(provider, context = {}) {
        const previous = isObject(provider?.models) ? provider.models : {};
        const auth = context?.auth;
        const apiKey = keyOf(auth);
        if (auth?.type !== "api" || !apiKey) return previous;

        const options = readOptions();
        const baseURL = baseURLOf(auth, options);
        const apiKeyType = keyTypeOf(auth);

        try {
          const { models } = await listModelsForAccount(apiKey, {
            baseURL,
            apiKeyType,
            options,
            fetchImpl,
            signal: context?.signal,
            loadCloudCatalog: () => loadCloudCatalog(auth, options),
            loadPlanModels: () => loadPlanModels(auth, options),
          });
          return models;
        } catch (error) {
          if (error?.kind === "auth") {
            throw signInError(
              `TokenHub API Key 无效、被禁用或已失效：${sanitizeMessage(error?.message ?? error, [apiKey])}`,
            );
          }
          const fallback = Object.assign({}, previous);
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `TokenHub 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [apiKey])}`;
          return fallback;
        }
      },
    },
  };
}

export const _tokenhub = {
  ID,
  NAME,
  NPM,
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  MISSING_CONTROL_HELP,
  MODEL_TAGS,
  SITES,
  PERSONAL_PLAN_SERIES,
  TokenhubError,
  keyOf,
  extractApiKey,
  apiKeyProblem,
  keyTypeOf,
  oauthOf,
  cloudOf,
  siteOf,
  regionOf,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  planBaseURLOf,
  consoleBaseURLOf,
  apiRegionOf,
  cloudContextOf,
  resolveTargetURL,
  portalForSite,
  tc3Authorization,
  cloudApiCall,
  cloudApiErrorKind,
  fetchTencentAccountIdentity,
  buildOAuthAuthorizeUrl,
  callbackUrlOf,
  tokenBaseOf,
  tokenFromCallbackQuery,
  getTempCred,
  refreshUserToken,
  beginOAuthLogin,
  ensureTencentCloudCredential,
  describeCloudApiKey,
  listCloudApiKeys,
  rankApiKeyCandidates,
  discoverApiKey,
  describeTokenPlanPersonalPackage,
  describeTokenPlanPersonalSharedKey,
  describeTokenPlanPersonalSharedKeySecret,
  describeTokenPlanPersonalModelList,
  describeUsageRank,
  listCloudModels,
  verifyKeyAtBase,
  lookupModelSpec,
  parseTokenCount,
  isKnownNonChat,
  MODEL_SPECS,
  modelsUrl,
  fetchApiModels,
  cloudModelMap,
  normalizeModel,
  buildProviderModels,
  listModelsForAccount,
  formatAmount,
  formatTokens,
  parseTime,
  tierLabelOf,
  usageFromData,
  usageError,
  readUsage,
  gatewayFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
  classifySignIn,
  handleResponse,
  readRequest,
};

export default TokenhubPlugin;
