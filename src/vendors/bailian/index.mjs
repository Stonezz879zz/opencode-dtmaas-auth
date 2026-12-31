// Alibaba Cloud Bailian (Model Studio / DashScope) provider plugin for Magpie / OpenCode.
//
// Provider id: bailian -> model ids look like bailian/qwen3.7-plus.
//   - Sign-in: Bailian API Key (sk-... pay-as-you-go, sk-sp-... Coding/Token
//     Plan, st-... temporary) with optional Alibaba Cloud AccessKey for account
//     balance display via BSS QueryAccountBalance.
//   - Models:  official GET {apiRoot}/api/v1/models (paginated, limits,
//              modalities, capabilities) or OpenAI-style GET {baseURL}/models
//              on Coding Plan / Token Plan hosts.
//   - Usage:   Coding Plan limits (informational) + optional Alibaba Cloud
//              account balance (aside; account balance is not a Bailian quota).
//   - Gateway: OpenAI-compatible /chat/completions passthrough with URL pinning,
//              auth injection, SSE passthrough and Bailian error classification.

import {
  AUTH_OPTION_SPECS,
  BROWSER_LOGIN_TIMEOUT_MS,
  BROWSER_POLL_MS,
  CODING_PLAN_TAG,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  NAME,
  NPM,
  NO_QUOTA_HELP,
  REGIONS,
  SITES,
} from "./constants.mjs";
import {
  accessKeyProblem,
  aliyunAccessKeyOf,
  apiKeyProblem,
  apiKeyTypeLabel,
  extractAccessKeyId,
  extractAccessKeySecret,
  extractApiKey,
  keyOf,
  keyTypeOf,
  regionOf,
  siteOf,
  workspaceOf,
} from "./auth.mjs";
import {
  baseURLOf,
  codingBaseURLFor,
  collectRawOptions,
  endpointsOf,
  isCodingPlanAuth,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
  standardBaseURL,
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
  BailianError,
  fetchJson,
  isAuthCode,
  isObject,
  looksLikeAuthFailure,
  parseErrorPayload,
  sanitizeMessage,
} from "./http.mjs";
import {
  apiHeaders,
  bailianModelsUrl,
  buildProviderModels,
  fetchBailianModels,
  fetchOpenAIModels,
  listModelsForAccount,
  normalizeBailianModel,
  normalizeOpenAIModel,
  openAIModelsUrl,
} from "./models.mjs";
import {
  balanceWindow,
  codingPlanWindow,
  formatAmount,
  formatMoney,
  readUsage,
  usageError,
  usageFromData,
} from "./quota.mjs";
import { percentEncode, queryAccountBalance, rpcSignature } from "./aliyun.mjs";
import { MODEL_SPECS, isKnownNonChat, lookupModelSpec } from "./catalog.mjs";
import { cookiesForHost, startBrowserLoginFlow } from "../../shared/browser.mjs";

const MAX_SIGNIN_ERROR = 500;
const BAILIAN_LOGIN_COOKIE_PATTERN = /^(login_aliyunid(?:_ticket|_pk)?|aliyun_session|login_current_pk|login_aliyunid_csrf)$/i;

function hasBailianConsoleLogin(cookies, cookieURL) {
  const applicable = cookiesForHost(cookies, cookieURL);
  return applicable.some((cookie) => BAILIAN_LOGIN_COOKIE_PATTERN.test(String(cookie.name ?? "").trim()));
}

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

export async function BailianPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("BailianPlugin needs a fetch implementation");
  }
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;

  async function validateApiKeyOnline(key, options) {
    const tempAuth = { type: "api", key, metadata: {} };
    let endpoints;
    try {
      endpoints = endpointsOf(tempAuth, options);
    } catch {
      return { ok: true };
    }
    if (endpoints.keyType === "coding_plan") {
      // Coding Plan /v1/models is public and cannot validate a plan key; Token Plan
      // hosts differ too, so sk-sp-... keys are accepted after local validation only.
      return { ok: true };
    }
    try {
      const { json } = await fetchJson(fetchImpl, bailianModelsUrl(endpoints.apiRoot, 1, 1), {
        headers: apiHeaders(key),
        timeoutMs: options.timeoutMs,
        secrets: [key],
      });
      if (json.success === false || (json.code && String(json.code) !== "200" && !json.output)) {
        const parsed = parseErrorPayload(json);
        if (isAuthCode(parsed.code)) {
          return {
            ok: false,
            error: `阿里云百炼 API Key 无效或与当前地域/站点不匹配${parsed.code ? ` [${parsed.code}]` : ""}：${sanitizeMessage(parsed.message, [key])}`,
          };
        }
      }
      return { ok: true };
    } catch (error) {
      if (error?.kind === "auth") {
        return {
          ok: false,
          error: `阿里云百炼 API Key 无效或与当前地域/站点不匹配：${sanitizeMessage(error?.message ?? error, [key])}`,
        };
      }
      // Network / 5xx / format errors must not block saving a valid key.
      return { ok: true };
    }
  }

  function metadataFor(key, options, extra = {}) {
    const keyType = keyTypeOf(key);
    const tempAuth = { type: "api", key, metadata: {} };
    const endpoints = endpointsOf(tempAuth, options);
    return {
      loginMethod: "api-key",
      apiKeyType: keyType,
      apiKeyTypeLabel: apiKeyTypeLabel(keyType),
      site: endpoints.site,
      region: endpoints.region,
      ...(endpoints.workspaceId ? { workspaceId: endpoints.workspaceId } : {}),
      ...extra,
    };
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
    return { type: "success", key, metadata: metadataFor(key, options) };
  }

  async function authorizeApiKeyWithAccessKey(inputs) {
    const key = extractApiKey(inputs);
    const keyProblem = apiKeyProblem(key);
    if (keyProblem) return { type: "failed", error: keyProblem };
    const accessKeyId = extractAccessKeyId(inputs);
    const accessKeySecret = extractAccessKeySecret(inputs);
    const idProblem = accessKeyProblem(accessKeyId, "阿里云 AccessKey ID");
    if (idProblem) return { type: "failed", error: idProblem };
    const secretProblem = accessKeyProblem(accessKeySecret, "阿里云 AccessKey Secret");
    if (secretProblem) return { type: "failed", error: secretProblem };

    const options = readOptions();
    if (options.validateKeyOnLogin) {
      const check = await validateApiKeyOnline(key, options);
      if (!check.ok) return { type: "failed", error: sanitizeMessage(check.error, [key, accessKeySecret], MAX_SIGNIN_ERROR) };
    }
    return {
      type: "success",
      key,
      metadata: metadataFor(key, options, {
        loginMethod: "api-key+accesskey",
        aliyunAccessKey: { accessKeyId, accessKeySecret },
      }),
    };
  }

  const apiKeyPrompt = {
    type: "password",
    key: "apiKey",
    message: "阿里云百炼 API Key",
    placeholder: "sk-...（按量）或 sk-sp-...（Coding Plan / Token Plan）；控制台 › 百炼 › API-KEY",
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
          type: "api",
          label: "百炼 API Key（按量 / Coding Plan / Token Plan）",
          prompts: [apiKeyPrompt],
          authorize: authorizeApiKey,
        },
        {
          type: "api",
          label: "百炼 API Key + 阿里云 AccessKey（显示账户余额）",
          prompts: [
            apiKeyPrompt,
            {
              type: "text",
              key: "accessKeyId",
              message: "阿里云 AccessKey ID（仅用于查询账户余额）",
              placeholder: "LTAI...（建议使用只有 AliyunBSSReadOnlyAccess 的 RAM 用户）",
              validate: (value) => accessKeyProblem(value, "阿里云 AccessKey ID"),
            },
            {
              type: "password",
              key: "accessKeySecret",
              message: "阿里云 AccessKey Secret",
              placeholder: "仅保存到本机 plugin-auth.json，只用于 BSS QueryAccountBalance",
              validate: (value) => accessKeyProblem(value, "阿里云 AccessKey Secret"),
            },
          ],
          authorize: authorizeApiKeyWithAccessKey,
        },
        {
          type: "oauth",
          label: "浏览器登录（自动获取控制台 Cookie）+ 手动 API Key",
          prompts: [apiKeyPrompt],
          async authorize(inputs, context = {}) {
            // API key is still required: new Bailian API keys are shown in full
            // only once at creation, so the console cannot be scraped for one.
            const key = extractApiKey(inputs);
            const problem = apiKeyProblem(key);
            if (problem) return { type: "failed", error: problem };
            const options = readOptions();
            if (options.validateKeyOnLogin) {
              const check = await validateApiKeyOnline(key, options);
              if (!check.ok) return { type: "failed", error: sanitizeMessage(check.error, [key], MAX_SIGNIN_ERROR) };
            }
            if (activeBrowserLogin) activeBrowserLogin.cancel();
            let cookieURL = options.website;
            try {
              cookieURL = new URL(options.browserLoginUrl).origin;
            } catch {
              // keep website fallback
            }
            const flow = startBrowserLoginFlow({
              loginUrl: options.browserLoginUrl,
              cookieURL,
              timeoutMs: options.browserLoginTimeoutMs,
              pollMs: options.browserPollMs,
              label: "阿里云百炼控制台",
              signal: context?.signal,
              ...(browserLauncher ? { browserLauncher } : {}),
              browserPath: options.browserPath,
              env: explicitOptions?.env,
              platform: explicitOptions?.platform,
              launcherOptions: {
                ...(explicitOptions?.launcherOptions ?? {}),
                envVars: ["BAILIAN_BROWSER_PATH", "BAILIAN_BROWSER", "MAGPIE_BROWSER_PATH"],
                profilePrefix: "magpie-bailian-login-",
                guidance:
                  "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path / BAILIAN_BROWSER_PATH 指定浏览器，也可以改用「百炼 API Key」登录。",
              },
              validate: ({ cookies }) => {
                if (!hasBailianConsoleLogin(cookies, cookieURL)) {
                  return { type: "failed", error: "等待登录完成（尚未捕获阿里云控制台登录 Cookie）。" };
                }
                return { type: "success" };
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
                "已在浏览器打开阿里云百炼控制台。请完成阿里云登录；插件会自动捕获百炼控制台登录 Cookie，成功后关闭浏览器窗口。" +
                "由于百炼新版 API Key 只在创建时完整显示一次，仍使用上一步填写的 API Key（可在浏览器中创建或确认）。",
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
                  return {
                    type: "success",
                    key,
                    metadata: metadataFor(key, options, {
                      loginMethod: "browser",
                      consoleCookie: result.cookieHeader,
                      browserCookieDomain: new URL(cookieURL).hostname,
                    }),
                  };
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
        } catch (error) {
          baseURL = options.baseURL;
        }

        try {
          const { models } = await listModelsForAccount(apiKey, {
            baseURL,
            options,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: context?.signal,
            isCodingPlan: isCodingPlanAuth(auth, options),
          });
          return models;
        } catch (error) {
          if (error?.kind === "auth") {
            throw signInError(
              `阿里云百炼 API Key 无效、被禁用或与当前地域/站点不匹配：${sanitizeMessage(error?.message ?? error, [apiKey])}`,
            );
          }
          const fallback = Object.assign({}, previous);
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `阿里云百炼模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [apiKey])}`;
          return fallback;
        }
      },
    },
  };
}

export const _bailian = {
  ID,
  NAME,
  NPM,
  ICON,
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  NO_QUOTA_HELP,
  SITES,
  REGIONS,
  CODING_PLAN_TAG,
  BailianError,
  keyOf,
  extractApiKey,
  apiKeyProblem,
  keyTypeOf,
  apiKeyTypeLabel,
  accessKeyProblem,
  extractAccessKeyId,
  extractAccessKeySecret,
  aliyunAccessKeyOf,
  siteOf,
  regionOf,
  workspaceOf,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  endpointsOf,
  baseURLOf,
  isCodingPlanAuth,
  standardBaseURL,
  codingBaseURLFor,
  resolveTargetURL,
  isAuthCode,
  looksLikeAuthFailure,
  parseErrorPayload,
  fetchJson,
  apiHeaders,
  bailianModelsUrl,
  openAIModelsUrl,
  fetchBailianModels,
  fetchOpenAIModels,
  normalizeBailianModel,
  normalizeOpenAIModel,
  buildProviderModels,
  listModelsForAccount,
  lookupModelSpec,
  isKnownNonChat,
  MODEL_SPECS,
  percentEncode,
  rpcSignature,
  queryAccountBalance,
  formatAmount,
  formatMoney,
  codingPlanWindow,
  balanceWindow,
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
