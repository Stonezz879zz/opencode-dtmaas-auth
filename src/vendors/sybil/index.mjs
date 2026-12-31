// Sybil provider plugin for Magpie / OpenCode.
//
// Provider id: sybil -> model ids look like sybil/zai-org/GLM-5.3-Flash.
//   - Sign-in: Sybil API Key (created at https://sybil.com/keys), optionally
//     validated with a zero-token POST /v1/chat/completions {} (401 = bad key,
//     400 = key accepted and request validation reached); or browser login
//     (captures the sybil.com session cookie for quota) + manual API Key.
//   - Models:  public OpenAI-style GET {baseURL}/models (110 models, including
//     upcoming image/video entries that are filtered out by default).
//   - Usage:   sybil.com Hub APIs with the captured session cookie:
//     /api/account/me, /api/account/subscription (monthly/weekly allowance),
//     /api/platform/account/usage (last 30 days). Credits are micro-dollars
//     (1 credit = $0.00000001). Without a cookie only the free-preview notice
//     is shown; inference is free until 2027-01-01.
//   - Gateway: OpenAI-compatible passthrough with URL pinning, Bearer auth
//     injection, streaming SSE passthrough, and OpenRouter-shaped error
//     classification (401 invalid_api_key -> expired; 402/403/429 -> kept).

import {
  AUTH_OPTION_SPECS,
  BASE,
  BROWSER_LOGIN_TIMEOUT_MS,
  DEFAULT_OPTIONS,
  DOCS_URL,
  ICON,
  ID,
  KEYS_URL,
  NAME,
  NPM,
  ORIGIN,
  USER_AGENT,
  WEBSITE,
} from "./constants.mjs";
import {
  accountEmailOf,
  accountIdOf,
  apiKeyProblem,
  consoleCookieOf,
  extractApiKey,
  keyOf,
  metadataFor,
} from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
  consoleOriginOf,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import {
  classifySignIn,
  gatewayFetch,
  handleResponse,
  mapGatewayBody,
  readRequest,
  requestHeaders,
  stripModelPrefix,
} from "./gateway.mjs";
import {
  SybilError,
  fetchJson,
  isAuthCode,
  isObject,
  looksLikeAuthFailure,
  parseErrorPayload,
  sanitizeMessage,
  toNumber,
} from "./http.mjs";
import {
  apiHeaders,
  buildProviderModels,
  builtinModelCatalog,
  fetchSybilModels,
  listModelsForAccount,
  modelListFromPayload,
  modelsUrl,
  normalizeSybilModel,
} from "./models.mjs";
import {
  FEATURED_MODEL_IDS,
  MODEL_SPECS,
  displayNameOf,
  inferCapabilities,
  isKnownNonChat,
  lookupModelSpec,
} from "./catalog.mjs";
import {
  CREDIT_USD,
  USAGE_DAYS,
  WINDOW_NAME,
  creditsToUsd,
  fetchAccountMe,
  fetchHubJson,
  fetchSubscription,
  fetchUsage,
  formatCredits,
  formatTokens,
  formatUsd,
  freePreviewWindow,
  noCookieWindow,
  parseAccountMe,
  parseSubscription,
  parseUsageTotals,
  planLabelOf,
  planOf,
  readUsage,
  usageError,
  windowsFromData,
} from "./quota.mjs";
import { cookiesForHost, startBrowserLoginFlow } from "../../shared/browser.mjs";
import { requestSignal } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

export async function SybilPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("SybilPlugin needs a fetch implementation");
  }
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;

  /**
   * Validates a key without spending tokens: POST /v1/chat/completions with
   * `{}` is rejected by Sybil's auth layer first (401 for an invalid key) and
   * by body validation second (400 for a valid key). Network/timeout errors
   * never block saving a key.
   */
  async function validateApiKeyOnline(key, options) {
    let baseURL;
    try {
      baseURL = normalizeBaseURL(options.baseURL, "Sybil API 地址", BASE);
    } catch {
      baseURL = BASE;
    }
    const url = `${baseURL.replace(/\/+$/, "")}/chat/completions`;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { ...apiHeaders(key), "content-type": "application/json" },
        body: "{}",
        signal: requestSignal(undefined, options.timeoutMs),
        redirect: "error",
      });
      const text = await res.text().catch(() => "");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const parsed = parseErrorPayload(json, text);
      if (looksLikeAuthFailure(res.status, parsed.code, parsed.message, parsed)) {
        return {
          ok: false,
          error: `Sybil API Key 无效、被禁用或已失效${parsed.code ? ` [${parsed.code}]` : ""}：${sanitizeMessage(parsed.message, [key])}`,
        };
      }
      return { ok: true };
    } catch {
      // Network / timeout errors must not block saving a valid key.
      return { ok: true };
    }
  }

  async function authorizeApiKey(inputs) {
    const key = extractApiKey(inputs);
    const problem = apiKeyProblem(key);
    if (problem) return { type: "failed", error: problem };
    const options = readOptions();
    if (options.validateKeyOnLogin) {
      const check = await validateApiKeyOnline(key, options);
      if (!check.ok) return { type: "failed", error: sanitizeMessage(check.error, [key], MAX_SIGNIN_ERROR) };
    }
    return { type: "success", key, metadata: metadataFor(key) };
  }

  /** Checks whether the captured cookie is a signed-in Hub session by calling /api/account/me. */
  async function verifyBrowserSession(cookieHeader, cookieURL, options) {
    let origin = options.consoleOrigin || ORIGIN;
    try {
      origin = new URL(cookieURL).origin;
    } catch {
      // keep consoleOrigin
    }
    try {
      const payload = await fetchHubJson("/api/account/me", {
        origin,
        cookie: cookieHeader,
        fetchImpl,
        timeoutMs: Math.min(options.timeoutMs, 10_000),
      });
      const account = parseAccountMe(payload);
      if (!account.id && !account.email) {
        return { ok: false, error: "等待登录完成（未获取到 Sybil 账号信息）。" };
      }
      return { ok: true, account, origin };
    } catch (error) {
      if (error?.status === 401) {
        return { ok: false, error: "等待登录完成（尚未检测到 Sybil 登录会话）。" };
      }
      return { ok: false, error: sanitizeMessage(error?.message ?? error, [], 180) };
    }
  }

  const apiKeyPrompt = {
    type: "password",
    key: "apiKey",
    message: "Sybil API Key",
    placeholder: "https://sybil.com/keys 创建（只在创建时完整显示一次）",
    validate: (value) => apiKeyProblem(value),
  };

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
        website: WEBSITE,
        keysUrl: KEYS_URL,
        models: builtinModelCatalog(options.baseURL),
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
          type: "api",
          label: "Sybil API Key",
          prompts: [apiKeyPrompt],
          authorize: authorizeApiKey,
        },
        {
          type: "oauth",
          label: "浏览器登录（自动获取 Cookie）+ 手动 API Key",
          prompts: [apiKeyPrompt],
          async authorize(inputs, context = {}) {
            // The API key is still required: Sybil shows a new key only once
            // at creation, so the Hub pages cannot be scraped for one.
            const key = extractApiKey(inputs);
            const problem = apiKeyProblem(key);
            if (problem) return { type: "failed", error: problem };
            const options = readOptions();
            if (options.validateKeyOnLogin) {
              const check = await validateApiKeyOnline(key, options);
              if (!check.ok) return { type: "failed", error: sanitizeMessage(check.error, [key], MAX_SIGNIN_ERROR) };
            }
            if (activeBrowserLogin) activeBrowserLogin.cancel();
            let cookieURL = options.consoleOrigin || ORIGIN;
            try {
              cookieURL = new URL(options.browserLoginUrl).origin;
            } catch {
              // keep consoleOrigin fallback
            }
            const flow = startBrowserLoginFlow({
              loginUrl: options.browserLoginUrl,
              cookieURL,
              timeoutMs: options.browserLoginTimeoutMs,
              pollMs: options.browserPollMs,
              label: "Sybil",
              signal: context?.signal,
              ...(browserLauncher ? { browserLauncher } : {}),
              browserPath: options.browserPath,
              env: explicitOptions?.env,
              platform: explicitOptions?.platform,
              launcherOptions: {
                ...(explicitOptions?.launcherOptions ?? {}),
                envVars: ["SYBIL_BROWSER_PATH", "SYBIL_BROWSER", "MAGPIE_BROWSER_PATH"],
                profilePrefix: "magpie-sybil-login-",
                guidance:
                  "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path / SYBIL_BROWSER_PATH 指定浏览器，也可以改用「Sybil API Key」登录。",
              },
              validate: async ({ cookieHeader }) => {
                const check = await verifyBrowserSession(cookieHeader, cookieURL, options);
                if (!check.ok) return { type: "failed", error: check.error };
                return { type: "success", account: check.account };
              },
            });
            activeBrowserLogin = flow;
            const clear = () => {
              if (activeBrowserLogin === flow) activeBrowserLogin = null;
            };
            flow.promise.then(clear, clear);
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions:
                "已在浏览器打开 Sybil 控制台（https://sybil.com/keys）。请使用邮箱或 Google 登录；" +
                "插件会自动捕获 Sybil 会话 Cookie，成功后关闭浏览器窗口。" +
                "Sybil API Key 只在创建时完整显示一次，因此仍使用上一步填写的 API Key（可在浏览器中创建或确认）。",
              async callback(_code, { signal } = {}) {
                let canceled = Boolean(signal?.aborted);
                const cancel = () => {
                  canceled = true;
                  flow.cancel();
                };
                if (signal?.aborted) cancel();
                else signal?.addEventListener?.("abort", cancel, { once: true });
                try {
                  const result = await flow.promise;
                  if (canceled || signal?.aborted) return { type: "failed", error: "登录已取消。" };
                  const metadata = {
                    loginMethod: "browser",
                    consoleCookie: result.cookieHeader,
                    browserCookieDomain: new URL(cookieURL).hostname,
                    consoleOrigin: new URL(cookieURL).origin,
                  };
                  if (result.account?.id) metadata.accountId = result.account.id;
                  if (result.account?.email) metadata.accountEmail = result.account.email;
                  return { type: "success", key, metadata };
                } catch (error) {
                  if (canceled || signal?.aborted || error?.name === "AbortError") {
                    return { type: "failed", error: "登录已取消。" };
                  }
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [key], MAX_SIGNIN_ERROR) };
                } finally {
                  signal?.removeEventListener?.("abort", cancel);
                }
              },
            };
          },
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        if (initial?.type !== "api" || !keyOf(initial)) return {};
        const options = readOptions();
        let baseURL;
        try {
          baseURL = baseURLOf(initial, options);
        } catch {
          baseURL = options.baseURL;
        }
        return {
          baseURL,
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
        let baseURL;
        try {
          baseURL = baseURLOf(auth, options);
        } catch {
          baseURL = options.baseURL;
        }

        try {
          const { models } = await listModelsForAccount(apiKey, {
            baseURL,
            options,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: context?.signal,
          });
          return models;
        } catch (error) {
          if (error?.kind === "auth") {
            throw signInError(
              `Sybil API Key 无效、被禁用或已失效：${sanitizeMessage(error?.message ?? error, [apiKey])}`,
            );
          }
          const fallback = Object.assign(
            {},
            Object.keys(previous).length ? previous : builtinModelCatalog(baseURL),
          );
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `Sybil 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [apiKey])}`;
          return fallback;
        }
      },
    },
  };
}

export const _sybil = {
  ID,
  NAME,
  NPM,
  ICON,
  ORIGIN,
  BASE,
  WEBSITE,
  KEYS_URL,
  DOCS_URL,
  USER_AGENT,
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  FEATURED_MODEL_IDS,
  MODEL_SPECS,
  CREDIT_USD,
  USAGE_DAYS,
  WINDOW_NAME,
  BROWSER_LOGIN_TIMEOUT_MS,
  SybilError,
  keyOf,
  extractApiKey,
  apiKeyProblem,
  metadataFor,
  consoleCookieOf,
  accountIdOf,
  accountEmailOf,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  consoleOriginOf,
  resolveTargetURL,
  apiHeaders,
  modelsUrl,
  fetchSybilModels,
  modelListFromPayload,
  normalizeSybilModel,
  buildProviderModels,
  builtinModelCatalog,
  listModelsForAccount,
  lookupModelSpec,
  isKnownNonChat,
  inferCapabilities,
  displayNameOf,
  fetchJson,
  isAuthCode,
  looksLikeAuthFailure,
  parseErrorPayload,
  parseAccountMe,
  parseSubscription,
  parseUsageTotals,
  planOf,
  planLabelOf,
  windowsFromData,
  freePreviewWindow,
  noCookieWindow,
  creditsToUsd,
  formatUsd,
  formatTokens,
  formatCredits,
  fetchHubJson,
  fetchAccountMe,
  fetchSubscription,
  fetchUsage,
  readUsage,
  usageError,
  classifySignIn,
  gatewayFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
  handleResponse,
  readRequest,
  sanitizeMessage,
  toNumber,
  isObject,
  cookiesForHost,
};
