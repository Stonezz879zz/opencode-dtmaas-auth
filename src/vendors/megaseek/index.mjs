// MegaSeek provider plugin for Magpie / OpenCode.
//
// Provider id: megaseek -> model ids look like megaseek/deepseek-v4.1-flash.
//   - Sign-in: one MegaSeek API Key (msk-... / ms-live-...) from
//     megaseek.dev/dashboard; checked against GET /v1/models before saving
//     (a network failure does not refuse a key).
//   - Models:  OpenAI-style GET {baseURL}/models, shaped with the built-in
//     DeepSeek V4.1 Flash metadata (200K context, tool calls, text only).
//   - Usage:   MegaSeek has no usage endpoint; every response's x-quota-*
//     headers (daily token allowance, UTC reset) are recorded to a local
//     ledger under Magpie's config directory. A freshly added key, and the
//     first usage read of each UTC day, is seeded by one minimal chat
//     (max_tokens: 1) so real figures show immediately.
//   - Gateway: OpenAI-compatible passthrough with URL pinning, Bearer auth
//     injection, streaming SSE passthrough, and reset-aware Retry-After for
//     the 429 insufficient_quota that means the day's allowance is spent.

import {
  AUTH_OPTION_SPECS,
  BASE,
  BASE_DAILY_TOKENS,
  CHAT_CONTEXT,
  CHAT_MODEL,
  CHAT_MODEL_NAME,
  CHAT_OUTPUT,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  KEYS_URL,
  MAX_CONCURRENCY,
  NAME,
  NPM,
  ORIGIN,
  RPM,
  USER_AGENT,
  WEBSITE,
} from "./constants.mjs";
import {
  apiKeyProblem,
  extractApiKey,
  keyOf,
  metadataFor,
} from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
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
  MegaseekError,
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
  fetchMegaseekModels,
  listModelsForAccount,
  modelListFromPayload,
  modelsUrl,
  normalizeOpenAIModel,
} from "./models.mjs";
import { MODEL_SPECS, isKnownNonChat, lookupModelSpec } from "./catalog.mjs";
import {
  informationalWindow,
  nextUtcMidnight,
  planOf,
  quotaWindow,
  resetInstant,
  usageError,
  windowFromEntry,
  formatTokens,
} from "./quota.mjs";
import {
  accountId,
  ledgerPath,
  readEntry,
  recordResponse,
  usageOfResponse,
} from "./ledger.mjs";
import { requestSignal } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

export async function MegaseekPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("MegaseekPlugin needs a fetch implementation");
  }
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const stateFile = ledgerPath(explicitOptions);
  // In-process fallback when the ledger file cannot be written.
  const seen = new Map();
  const seeding = new Map();

  function remember(key, headers, totalTokens = null) {
    if (!key) return;
    const at = now();
    const window = quotaWindow(headers, at);
    if (window) seen.set(key, { window, at });
    recordResponse(stateFile, key, headers, totalTokens, at);
  }

  // A brand-new key has no ledger entry, and GET /v1/models carries no quota
  // headers, so without a first chat the usage window can only be a
  // placeholder. Seed it with one minimal chat (max_tokens 1; MegaSeek's own
  // prompt overhead makes it a few hundred tokens) whose response headers
  // carry the official snapshot. Runs from usage() when an account has
  // nothing counted today; one attempt per account per minute at most.
  function seedUsage(key, { baseURL, options } = {}) {
    if (!key || options?.seedUsage === false) return Promise.resolve();
    if (readEntry(stateFile, key, now())) return Promise.resolve();
    const last = seeding.get(key);
    if (last && now() - last.at < 60_000) return last.promise;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_OPTIONS.timeoutMs;
    const url = `${String(baseURL ?? BASE).replace(/\/+$/, "")}/chat/completions`;
    const promise = (async () => {
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": USER_AGENT,
          },
          body: JSON.stringify({
            model: CHAT_MODEL,
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 1,
            stream: false,
          }),
          redirect: "error",
          signal: requestSignal(undefined, timeoutMs),
        });
        const total = await usageOfResponse(res).catch(() => null);
        try {
          await res.body?.cancel?.();
        } catch {
          /* already consumed */
        }
        remember(key, res.headers, total);
      } catch {
        /* unreachable: the placeholder stays, requests will say so */
      }
    })();
    seeding.set(key, { at: now(), promise });
    return promise;
  }

  async function validateApiKeyOnline(key, options) {
    try {
      const { json } = await fetchJson(fetchImpl, modelsUrl(options.baseURL), {
        headers: apiHeaders(key),
        timeoutMs: options.timeoutMs,
        secrets: [key],
      });
      if (json?.error) {
        const parsed = parseErrorPayload(json);
        if (isAuthCode(parsed.code) || looksLikeAuthFailure(0, parsed.code, parsed.message)) {
          return {
            ok: false,
            error: `MegaSeek API Key 无效、被禁用或已失效${parsed.code ? ` [${parsed.code}]` : ""}：${sanitizeMessage(parsed.message, [key])}`,
          };
        }
      }
      return { ok: true };
    } catch (error) {
      if (error?.kind === "auth") {
        return {
          ok: false,
          error: `MegaSeek API Key 无效、被禁用或已失效：${sanitizeMessage(error?.message ?? error, [key])}`,
        };
      }
      // Network / 5xx / format errors must not block saving a valid key.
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

  async function readUsage(getAuth, usageOptions = {}) {
    let auth;
    try {
      auth = await getAuth();
    } catch (error) {
      return usageError(`读取 MegaSeek 账号失败：${error?.message ?? error}`);
    }
    const apiKey = keyOf(auth);
    if (!auth || auth.type !== "api" || !apiKey) return usageError("未登录 MegaSeek，请先添加 API Key。");
    if (usageOptions?.signal?.aborted) return usageError("用量读取已取消。", { secrets: [apiKey] });

    const options = readOptions();
    let baseURL;
    try {
      baseURL = baseURLOf(auth, options);
    } catch {
      baseURL = options.baseURL;
    }

    let window = windowFromEntry(readEntry(stateFile, apiKey, now()));
    if (!window) {
      const cached = seen.get(apiKey)?.window ?? null;
      if (cached && Date.parse(cached.resetsAt) > now()) window = cached;
    }
    if (!window) {
      await seedUsage(apiKey, { baseURL, options });
      window = windowFromEntry(readEntry(stateFile, apiKey, now()));
      if (!window) {
        const cached = seen.get(apiKey)?.window ?? null;
        if (cached && Date.parse(cached.resetsAt) > now()) window = cached;
      }
    }

    const windows = [];
    if (window) windows.push({ ...window });
    else windows.push(informationalWindow(now()));
    return { plan: window ? planOf(window) : "Free", windows };
  }

  const keysUrl = KEYS_URL;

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
        keysUrl,
        models: builtinModelCatalog(options.baseURL),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      keysUrl,
      maxConcurrency: MAX_CONCURRENCY,
      options: AUTH_OPTION_SPECS,

      methods: [
        {
          type: "api",
          label: "MegaSeek API Key",
          prompts: [
            {
              type: "password",
              key: "key",
              message: "MegaSeek API Key",
              placeholder: "msk-… / ms-live-…（https://megaseek.dev/dashboard 创建）",
              validate: (value) => apiKeyProblem(value),
            },
          ],
          authorize: authorizeApiKey,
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
            return gatewayFetch(fetchInput, init, {
              getAuth,
              readOptions,
              fetchImpl,
              remember,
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
              `MegaSeek API Key 无效、被禁用或已失效：${sanitizeMessage(error?.message ?? error, [apiKey])}`,
            );
          }
          const fallback = Object.assign(
            {},
            Object.keys(previous).length ? previous : builtinModelCatalog(baseURL),
          );
          fallback[Symbol.for("magpie.fellBack")] = true;
          fallback[Symbol.for("magpie.fellBackWhy")] =
            `MegaSeek 模型列表获取失败，已保留上次成功的列表：${sanitizeMessage(error?.message ?? error, [apiKey])}`;
          return fallback;
        }
      },
    },
  };
}

export const _megaseek = {
  ID,
  NAME,
  NPM,
  ICON,
  ORIGIN,
  BASE,
  WEBSITE,
  KEYS_URL,
  CHAT_MODEL,
  CHAT_MODEL_NAME,
  CHAT_CONTEXT,
  CHAT_OUTPUT,
  MAX_CONCURRENCY,
  RPM,
  BASE_DAILY_TOKENS,
  USER_AGENT,
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  MegaseekError,
  keyOf,
  extractApiKey,
  apiKeyProblem,
  metadataFor,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  resolveTargetURL,
  quotaWindow,
  windowFromEntry,
  planOf,
  informationalWindow,
  usageError,
  nextUtcMidnight,
  resetInstant,
  formatTokens,
  ledgerPath,
  accountId,
  readEntry,
  recordResponse,
  usageOfResponse,
  apiHeaders,
  modelsUrl,
  fetchMegaseekModels,
  modelListFromPayload,
  normalizeOpenAIModel,
  buildProviderModels,
  builtinModelCatalog,
  listModelsForAccount,
  lookupModelSpec,
  isKnownNonChat,
  MODEL_SPECS,
  fetchJson,
  isAuthCode,
  looksLikeAuthFailure,
  parseErrorPayload,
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
};
