// Ant Digital DTMaaS provider plugin for Magpie / OpenCode.
//
// Provider id: dtmaas -> model ids look like dtmaas/qwen4-max.
//   - Sign-in: system-browser login captures the maas.antdigital.com console
//     session Cookie (HttpOnly included) through CDP; the zero-input method
//     also discovers and verifies an active console API key for model calls.
//     API-key-only sign-in remains available for headless environments.
//   - Models:  GET /v1/models (rich, cursor paginated) with fallback to
//              GET /compatible-mode/v1/models, enriched by the public model
//              marketplace catalog.
//   - Usage:   GET /api/v1/tenants/{tenantId}/credit/plan/overview mapped to
//              Magpie's auth.usage windows; an expired browser session is
//              reported as signIn: "expired" so Magpie asks for re-login.
//   - Gateway: OpenAI-compatible /chat/completions passthrough with streaming,
//              auth injection, URL pinning and sign-in error classification.

import {
  AUTH_OPTION_SPECS,
  BASE,
  CONSOLE_BASE,
  ICON,
  ID,
  KEYS_URL,
  NAME,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import { apiKeyProblem, extractApiKey, keyOf } from "./auth.mjs";
import {
  beginBrowserHarvest,
  browserArgs,
  cleanBrowserEnv,
  cookieHeaderFromCookies,
  findBrowserExecutable,
  launchSystemBrowser,
  parseWindowsBrowserCommand,
} from "./browser.mjs";
import {
  baseURLOf,
  consoleBaseURLOf,
  modelEndpoints,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import {
  fetchActiveConsoleApiKey,
  listConsoleApiKeys,
  rankApiKeyCandidates,
  tokenItemsFromPayload,
} from "./console.mjs";
import { classifySignIn, gatewayFetch, handleResponse, mapGatewayBody, requestHeaders } from "./gateway.mjs";
import { DtmaasError, isObject, sanitizeMessage } from "./http.mjs";
import {
  buildProviderModels,
  fetchAnthropicModels,
  fetchFreeModelNames,
  fetchOpenAIModels,
  fetchPublicCatalog,
  listAccessibleModels,
  listModelsForAccount,
  normalizeModel,
} from "./models.mjs";
import {
  fetchCreditOverview,
  formatCredits,
  isValidConsoleCookie,
  isValidTenantId,
  normalizeConsoleCookie,
  normalizeTenantId,
  readUsage,
  resolveTenantFromSession,
  usageFromOverview,
  verifyConsoleSession,
} from "./quota.mjs";

const MAX_SIGNIN_ERROR = 500;

const BROWSER_LOGIN_INSTRUCTIONS =
  "已拉起系统浏览器并打开蚂蚁数科 DTMaaS 控制台：请在浏览器窗口里完成登录并保持窗口打开，登录成功后插件会自动获取会话 Cookie 并关闭窗口。";

const CANCELED_LOGIN_ERROR = "登录已取消，已关闭系统浏览器登录窗口。";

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

function browserAccountMetadata(captured, extra = {}) {
  return {
    tenantId: captured.tenantId,
    consoleCookie: captured.cookie,
    ...(captured.email ? { email: captured.email } : {}),
    loginMethod: "browser",
    ...extra,
  };
}

export async function DtmaasPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("DtmaasPlugin needs a fetch implementation");
  }
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();

  // Test seams (not user options): substitute the browser launcher or pass
  // extra launcher arguments such as a frozen env/platform.
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  const launcherOptions = isObject(explicitOptions?.browserLauncherOptions)
    ? explicitOptions.browserLauncherOptions
    : {};

  // Read options at call time: provider switches edited in Magpie apply to the
  // next hook call without rebuilding the plugin factory.
  const readOptions = () => resolveOptions(input, explicitOptions);

  let activeBrowserLogin = null;

  /**
   * Starts a browser sign-in session. Only triggered by an explicit login
   * action (Providers login button / magpie plugin login), never on startup,
   * background usage polling, or ordinary requests. A second login attempt
   * cancels the previous browser window so no orphan session stays open.
   */
  function startBrowserLogin({ apiKey = "", signal } = {}) {
    if (activeBrowserLogin) activeBrowserLogin.cancel();
    const options = readOptions();
    const handle = beginBrowserHarvest({
      consoleBaseURL: options.consoleBaseURL,
      timeoutMs: options.browserLoginTimeoutMs,
      pollMs: options.browserPollMs,
      browserPath: options.browserPath,
      signal,
      validate: (cookie, validateOptions) =>
        verifyConsoleSession(
          { cookie, tenantId: "", apiKey },
          {
            fetchImpl,
            consoleBaseURL: options.consoleBaseURL,
            timeoutMs: Math.max(
              500,
              Math.min(options.timeoutMs, validateOptions?.timeoutMs ?? options.timeoutMs),
            ),
            signal: validateOptions?.signal,
          },
        ),
      ...(browserLauncher ? { browserLauncher } : {}),
      launcherOptions,
    });
    activeBrowserLogin = handle;
    const clear = () => {
      if (activeBrowserLogin === handle) activeBrowserLogin = null;
    };
    handle.promise.then(clear, clear);
    return { handle, options };
  }

  async function authorizeBrowserLogin({ requireKey = false, inputs, signal } = {}) {
    let key = "";
    if (requireKey) {
      key = extractApiKey(inputs);
      const problem = apiKeyProblem(key);
      if (problem) throw new Error(problem);
    }

    const { handle, options } = startBrowserLogin({ apiKey: key, signal });
    return {
      url: "",
      opened: true, // the plugin already launched the browser
      instructions: BROWSER_LOGIN_INSTRUCTIONS,
      method: "auto",
      async callback(_code, { signal: callbackSignal } = {}) {
        let canceled = Boolean(callbackSignal?.aborted);
        const cancel = () => {
          canceled = true;
          handle.cancel();
        };
        if (callbackSignal?.aborted) cancel();
        else callbackSignal?.addEventListener?.("abort", cancel, { once: true });

        let captured = null;
        try {
          captured = await handle.promise;
          if (canceled || callbackSignal?.aborted) {
            return { type: "failed", error: CANCELED_LOGIN_ERROR };
          }

          if (key) {
            return {
              type: "success",
              key,
              accountId: captured.tenantId,
              metadata: browserAccountMetadata(captured),
            };
          }

          // Zero-input browser login: use the captured console session to find
          // and verify an existing active API key for model requests.
          const auto = await fetchActiveConsoleApiKey({
            cookie: captured.cookie,
            tenantId: captured.tenantId,
            consoleBaseURL: options.consoleBaseURL,
            apiBaseURL: options.baseURL,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: combineSignals(signal, callbackSignal),
          });
          if (!auto.ok) {
            return {
              type: "failed",
              error: sanitizeMessage(auto.error, [captured.cookie]).slice(0, MAX_SIGNIN_ERROR),
            };
          }
          return {
            type: "success",
            key: auto.key,
            accountId: captured.tenantId,
            metadata: browserAccountMetadata(captured, {
              apiKeyId: auto.tokenId,
              apiKeyName: auto.tokenName,
              apiKeyType: auto.tokenType,
            }),
          };
        } catch (error) {
          if (
            canceled ||
            callbackSignal?.aborted ||
            signal?.aborted ||
            error?.name === "AbortError"
          ) {
            return { type: "failed", error: CANCELED_LOGIN_ERROR };
          }
          const secrets = [key, captured?.cookie].filter(Boolean);
          return {
            type: "failed",
            error: sanitizeMessage(error?.message ?? error, secrets).slice(0, MAX_SIGNIN_ERROR),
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
        models: {},
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      keysUrl: KEYS_URL,
      maxConcurrency: 4,
      options: AUTH_OPTION_SPECS,

      methods: [
        {
          type: "oauth",
          label: "浏览器登录（自动获取 Cookie 与 API Key）",
          authorize: (_inputs, { signal } = {}) => authorizeBrowserLogin({ requireKey: false, signal }),
        },
        {
          type: "oauth",
          label: "API Key + 浏览器登录（自动获取 Cookie）",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "DTMaaS API Key",
              placeholder: "sk-...（maas.antdigital.com 控制台 › API Key）",
              validate: (value) => apiKeyProblem(value),
            },
          ],
          authorize: (inputs, { signal } = {}) =>
            authorizeBrowserLogin({ requireKey: true, inputs, signal }),
        },
        {
          type: "api",
          label: "DTMaaS API Key（仅模型与推理）",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "DTMaaS API Key",
              placeholder: "sk-...（maas.antdigital.com 控制台 › API Key）",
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
          signal: usageOptions?.signal,
          now,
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
        const apiBaseURL = baseURLOf(auth, options);
        const consoleBaseURL = consoleBaseURLOf(auth, options);

        try {
          const { models } = await listModelsForAccount(apiKey, {
            fetchImpl,
            apiBaseURL,
            consoleBaseURL,
            options,
            previousModels: previous,
            signal: context?.signal,
          });
          return models;
        } catch (error) {
          if (error?.kind === "auth") {
            throw signInError(
              `DTMaaS API Key 无效、被禁用或已失效：${sanitizeMessage(error?.message ?? error, [apiKey])}`,
            );
          }
          const fallback = Object.assign({}, previous);
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `DTMaaS 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [apiKey])}`;
          return fallback;
        }
      },
    },
  };
}

export const _internal = {
  ID,
  NAME,
  BASE,
  CONSOLE_BASE,
  NPM,
  WEBSITE,
  KEYS_URL,
  AUTH_OPTION_SPECS,
  DtmaasError,
  keyOf,
  extractApiKey,
  apiKeyProblem,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  baseURLOf,
  consoleBaseURLOf,
  modelEndpoints,
  resolveTargetURL,
  fetchAnthropicModels,
  fetchOpenAIModels,
  listAccessibleModels,
  fetchPublicCatalog,
  fetchFreeModelNames,
  normalizeModel,
  buildProviderModels,
  listModelsForAccount,
  normalizeTenantId,
  isValidTenantId,
  normalizeConsoleCookie,
  isValidConsoleCookie,
  resolveTenantFromSession,
  fetchCreditOverview,
  verifyConsoleSession,
  formatCredits,
  usageFromOverview,
  readUsage,
  gatewayFetch,
  requestHeaders,
  mapGatewayBody,
  classifySignIn,
  handleResponse,
  launchSystemBrowser,
  beginBrowserHarvest,
  cookieHeaderFromCookies,
  findBrowserExecutable,
  parseWindowsBrowserCommand,
  cleanBrowserEnv,
  browserArgs,
  fetchActiveConsoleApiKey,
  listConsoleApiKeys,
  rankApiKeyCandidates,
  tokenItemsFromPayload,
};

export default DtmaasPlugin;
