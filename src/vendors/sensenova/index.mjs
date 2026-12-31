// SenseNova (商汤日日新 Token Plan) provider plugin for Magpie / OpenCode.
//
// Provider id: sensenova -> model ids look like sensenova/deepseek-flash.
//   - Sign-in: SenseNova API Key; optionally with the console account email +
//     password so the account-level credit quota can be read, or with the
//     browser login method that captures the console session cookie. Leaving
//     the console fields blank keeps the provider usable as key-only.
//   - Models:  GET https://token.sensenova.cn/v1/models with the API Key.
//   - Usage:   console pool-usage endpoint (credit pools, 5h / 7d windows).
//   - Gateway: OpenAI-compatible passthrough, URL pinned to the API base.

import {
  BASE,
  CONSOLE_CLIENT_ID,
  FALLBACK_MODELS,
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
  accountNameOf,
  consoleAuthOf,
  keyOf,
  metadataOf,
  metadataWithConsole,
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
import { gapFetch, mapGatewayBody, stripModelPrefix, handleResponse, requestHeaders } from "./gateway.mjs";
import {
  builtinModelCatalog,
  listModelsForAccount,
  modelsUrl,
  normalizeModel,
  apiHeaders,
} from "./models.mjs";
import { QuotaError, compact, ensureConsoleToken, fetchPoolUsage, formatNumber, readQuota, toQuota } from "./quota.mjs";
import { startBrowserLoginFlow } from "../../shared/browser.mjs";
import { requestSignal, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

export async function SenseNovaPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("SenseNovaPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;
  const quotaCache = new Map();
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf: keyOf,
    refreshOf: (auth) => {
      const consoleAuth = consoleAuthOf(auth);
      return String(consoleAuth?.refreshToken || consoleAuth?.accessToken || keyOf(auth) || "");
    },
  });

  async function persistConsole(auth, tokens, options) {
    if (!tokens) return;
    const metadata = metadataWithConsole(auth, {
      consoleAccess: tokens.accessToken,
      consoleRefresh: tokens.refreshToken,
      consoleIdToken: tokens.idToken,
      consoleExpires: tokens.expiresAt,
      consoleCookie: tokens.cookie,
      consoleOrigin: options.consoleOrigin,
    });
    try {
      await client?.auth?.set?.({
        path: { id: ID },
        body: { ...auth, metadata },
      });
    } catch {
      /* best effort */
    }
  }

  async function validateKeyOnline(key, options) {
    try {
      const res = await fetchImpl(modelsUrl(options.baseURL), {
        method: "GET",
        headers: apiHeaders(key),
        signal: requestSignal(undefined, options.timeoutMs),
        redirect: "error",
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: "SenseNova API Key 无效、被禁用或已失效（HTTP " + res.status + "）" };
      }
      return { ok: true };
    } catch {
      return { ok: true };
    }
  }

  async function authorizeApiKey(inputs) {
    const key = String(inputs?.key ?? inputs?.apiKey ?? "").trim();
    if (!key) return { type: "failed", error: "请填写 SenseNova API Key" };
    const options = readOptions();
    if (options.validateKeyOnLogin) {
      const check = await validateKeyOnline(key, options);
      if (!check.ok) return { type: "failed", error: check.error };
    }
    const email = String(inputs?.email ?? inputs?.username ?? "").trim();
    const password = String(inputs?.password ?? "");
    const metadata = {
      loginMethod: email && password ? "api-key+console" : "api-key",
      ...(email ? { email } : {}),
      ...(password ? { password } : {}),
      consoleOrigin: options.consoleOrigin,
    };
    return { type: "success", key, metadata };
  }

  async function verifyBrowserCookie(cookieHeader, options) {
    const origin = new URL(options.consoleOrigin).origin;
    try {
      /* check that the cookie yields a console token */
      const tokens = {
        accessToken: "",
        refreshToken: "",
        expiresAt: 0,
        idToken: "",
        cookie: cookieHeader,
        email: "",
        password: "",
        iamBase: "",
      };
      await ensureConsoleToken(tokens, { fetchImpl, origin, timeoutMs: options.timeoutMs, now: now() });
      const payload = await fetchPoolUsage({
        fetchImpl,
        origin,
        accessToken: tokens.accessToken,
        timeoutMs: options.timeoutMs,
      });
      return { ok: true, tokens, account: { name: accountNameOf(tokens) }, pools: payload.pools?.length ?? 0 };
    } catch (error) {
      if (error instanceof QuotaError) return { ok: false, error: `等待登录完成（${error.message}）` };
      return { ok: false, error: sanitizeMessage(error?.message ?? error, [], 180) };
    }
  }

  const apiKeyPrompt = {
    type: "password",
    key: "apiKey",
    message: "SenseNova API Key",
    placeholder: "在 https://platform.sensenova.cn 控制台创建",
  };
  const emailPrompt = {
    type: "text",
    key: "email",
    message: "控制台账号（选填，用于读取积分额度）",
    placeholder: "手机号或邮箱；留空则只显示 API Key 登录",
  };
  const passwordPrompt = {
    type: "password",
    key: "password",
    message: "控制台密码（选填，明文保存在本机 plugin-auth.json）",
    placeholder: "留空不保存",
  };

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

      methods: [
        {
          type: "api",
          label: "SenseNova API Key（可选填写控制台账号密码）",
          placeholder: "sk-…",
          prompts: [emailPrompt, passwordPrompt],
          authorize: authorizeApiKey,
        },
        {
          type: "oauth",
          label: "浏览器登录（获取控制台 Cookie）+ 手动 API Key",
          prompts: [apiKeyPrompt],
          async authorize(inputs, context = {}) {
            const key = String(inputs?.apiKey ?? inputs?.key ?? "").trim();
            if (!key) return { type: "failed", error: "请填写 SenseNova API Key" };
            const options = readOptions();
            if (options.validateKeyOnLogin) {
              const check = await validateKeyOnline(key, options);
              if (!check.ok) return { type: "failed", error: check.error };
            }
            if (activeBrowserLogin) activeBrowserLogin.cancel();
            const loginUrl = `${options.consoleOrigin.replace(/\/+$/, "")}/`;
            const cookieURL = new URL(options.consoleOrigin).origin;
            const flow = startBrowserLoginFlow({
              loginUrl,
              cookieURL,
              timeoutMs: options.browserLoginTimeoutMs,
              pollMs: options.browserPollMs,
              label: "SenseNova",
              signal: context?.signal,
              ...(browserLauncher ? { browserLauncher } : {}),
              browserPath: options.browserPath,
              env: explicitOptions?.env,
              platform: explicitOptions?.platform,
              launcherOptions: {
                ...(explicitOptions?.launcherOptions ?? {}),
                envVars: ["SENSENOVA_BROWSER_PATH", "SENSENOVA_BROWSER", "MAGPIE_BROWSER_PATH"],
                profilePrefix: "magpie-sensenova-login-",
                guidance:
                  "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path / SENSENOVA_BROWSER_PATH 指定浏览器，也可以改用 API Key 登录并填写账号密码。",
              },
              validate: async ({ cookieHeader }) => {
                const check = await verifyBrowserCookie(cookieHeader, options);
                if (!check.ok) return { type: "failed", error: check.error };
                return { type: "success", account: check.account, tokens: check.tokens };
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
                "已在浏览器打开 SenseNova 控制台。请登录控制台账号；插件会自动捕获控制台会话 Cookie 并读取积分额度，成功后关闭浏览器窗口。" +
                "API Key 只在创建时完整显示一次，因此仍使用上一步填写的 API Key。",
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
                  const metadata = metadataWithConsole(
                    { metadata: {} },
                    {
                      consoleAccess: result.tokens.accessToken,
                      consoleRefresh: result.tokens.refreshToken,
                      consoleExpires: result.tokens.expiresAt,
                      consoleCookie: result.tokens.cookie,
                      consoleOrigin: options.consoleOrigin,
                    },
                  );
                  metadata.loginMethod = "browser";
                  if (result.account?.name) metadata.email = metadata.email || result.account.name;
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
        if (!keyOf(initial)) return {};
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
            return gapFetch(fetchInput, init, { getAuth, readOptions, fetchImpl });
          },
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取 SenseNova 账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        const options = readOptions();
        const key = keyOf(auth);
        const cacheKey = `${key}|${consoleAuthOf(auth).email || ""}`;
        const hit = quotaCache.get(cacheKey);
        if (hit && now() - hit.at < options.quotaTtlMs) return hit.value;
        try {
          const result = await renewer.withLock(auth, async (lockArg) => {
            const latest = await renewer.latestOf(lockArg, auth);
            const outcome = await readQuota({ auth: latest, options, fetchImpl, now: now() });
            if (outcome.changed) await persistConsole(latest, outcome.tokens, options);
            return outcome;
          });
          quotaCache.set(cacheKey, { at: now(), value: result.quota });
          return result.quota;
        } catch (error) {
          const value = {
            plan: "SenseNova",
            ...(key ? {} : {}),
            windows: [],
            error: error instanceof QuotaError ? error.message : `读取 SenseNova 积分额度失败：${error?.message ?? error}`,
            signIn: "kept",
          };
          quotaCache.set(cacheKey, { at: now() - options.quotaTtlMs + 15_000, value });
          return value;
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const auth = context?.auth;
        const key = keyOf(auth);
        if (!key) return previous;
        const options = readOptions();
        let baseURL;
        try {
          baseURL = baseURLOf(auth, options);
        } catch {
          baseURL = options.baseURL;
        }
        try {
          const { models } = await listModelsForAccount(key, {
            baseURL,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: context?.signal,
          });
          return models;
        } catch (error) {
          if (error?.kind === "auth") {
            throw signInError(sanitizeMessage(error?.message ?? error, [key]));
          }
          const fallback = Object.assign(
            {},
            Object.keys(previous).length ? previous : builtinModelCatalog(baseURL),
          );
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `SenseNova 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [key])}`;
          return fallback;
        }
      },
    },
  };
}

export const _sensenova = {
  ID,
  NAME,
  NPM,
  ICON,
  ORIGIN,
  BASE,
  WEBSITE,
  KEYS_URL,
  USER_AGENT,
  CONSOLE_CLIENT_ID,
  FALLBACK_MODELS,
  QuotaError,
  keyOf,
  metadataOf,
  consoleAuthOf,
  metadataWithConsole,
  parseJwt: (token) => {
    try {
      return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    } catch {
      return null;
    }
  },
  accountNameOf,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  consoleOriginOf,
  resolveTargetURL,
  apiHeaders,
  modelsUrl,
  normalizeModel,
  builtinModelCatalog,
  listModelsForAccount,
  toQuota,
  compact,
  formatNumber,
  ensureConsoleToken,
  fetchPoolUsage,
  readQuota,
  gapFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
  handleResponse,
};
