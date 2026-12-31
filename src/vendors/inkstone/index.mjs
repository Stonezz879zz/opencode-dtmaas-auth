// 书生·端砚 (Intern InkStone Token Plan) provider plugin for Magpie / OpenCode.
//
// Provider id: inkstone -> model ids look like inkstone/deepseek-v4.1-flash-1017.
//   - Sign-in: TokenPlan API Key (models only); API Key + console `uaa-token`
//     (models + credits/check-in); or browser login capturing the console
//     cookie (`uaa-token`) with an optional existing API Key.
//   - Models:  GET {baseURL}/models (live key list) merged with the public
//     console model metadata (context, capabilities, price/free/rate).
//   - Usage:   console credits balance (余额, 5h/7d 墨点 windows, packages).
//   - Checkin: console monthly free ink-point grant (users/free-grant).
//   - Gateway: OpenAI-compatible passthrough; strips reasoning knobs the
//     platform ignores.

import {
  BASE,
  BOOT_MODELS,
  CONSOLE,
  CONSOLE_API,
  ID,
  ICON,
  KEYS_URL,
  NAME,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import {
  apiKeyOf,
  createApiKeyIfMissing,
  keyTokenValid,
  normalizeApiKey,
  normalizeToken,
  uaaTokenOf,
} from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import { buildModel, fallbackCatalog, listModels, publicRowsOf } from "./models.mjs";
import { claimFreeGrant, readUsage } from "./quota.mjs";
import { classifySignIn, gatewayFetch, mapGatewayBody, requestHeaders, stripModelPrefix } from "./gateway.mjs";
import { startBrowserLoginFlow } from "../../shared/browser.mjs";
import { sanitizeMessage } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

export async function InkstonePlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("InkstonePlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;

  async function persist(auth, metadata) {
    try {
      await client?.auth?.set?.({ path: { id: ID }, body: { ...auth, metadata: { ...(auth?.metadata ?? {}), ...metadata } } });
    } catch {
      /* best effort */
    }
  }

  /**
   * 浏览器/控制台登录只拿到 uaa-token 时，模型接口必然 401 invalid API key，
   * Magpie 会因此把账号标成「登录已过期」。这里用控制台 Cookie 自动取回或
   * 新建 TokenPlan API Key，并把结果写回账号记录，避免反复要求重新登录。
   */
  async function ensureApiKey(auth, { force = false } = {}) {
    const existing = apiKeyOf(auth);
    if (existing && !force) return existing;
    const token = uaaTokenOf(auth);
    if (!token) return existing;
    const options = readOptions();
    const result = await createApiKeyIfMissing({
      token,
      consoleOrigin: options.consoleOrigin,
      fetchImpl,
      timeoutMs: options.timeoutMs,
      ...(force ? { rotate: true } : {}),
    });
    if (!result?.key) return existing;
    if (!force || !existing || result.key !== existing) {
      await persist(auth, {
        apiKey: result.key,
        uaaToken: token,
        ...(result.created ? { createdApiKeyAt: now() } : {}),
      });
    }
    return result.key;
  }

  async function probeApiKey(key, options) {
    if (!keyTokenValid(key)) return { ok: false, error: "请填写端砚 TokenPlan API Key（sk-…）" };
    try {
      const res = await fetchImpl(`${options.baseURL.replace(/\/+$/, "")}/models`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: "error",
      });
      if (res.status === 401 || res.status === 403) return { ok: false, error: `端砚 API Key 被拒绝（HTTP ${res.status}）` };
      return { ok: true };
    } catch {
      return { ok: true };
    }
  }

  async function validateToken(token, options) {
    try {
      const res = await fetchImpl(`${options.consoleOrigin}${CONSOLE_API}/users/validate`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          origin: options.consoleOrigin,
          referer: `${options.consoleOrigin}/token-plan/home`,
        },
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: "error",
      });
      const text = await res.text().catch(() => "");
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (res.status === 401 || res.status === 403 || (typeof json?.code === "number" && json.code !== 0)) {
        return { ok: false, error: "端砚控制台 token 无效或已过期" };
      }
      const data = json?.data ?? {};
      const user = data.user ?? data;
      return { ok: true, user };
    } catch (error) {
      return { ok: false, error: sanitizeMessage(error?.message ?? error, [token], 160) };
    }
  }

  function recordFor(apiKey, token, extra = {}) {
    const metadata = {
      ...(apiKey ? { apiKey } : {}),
      ...(token ? { uaaToken: token } : {}),
      ...extra,
    };
    return {
      ...(apiKey ? { key: apiKey, access: apiKey } : { access: "" }),
      refresh: "",
      expires: now() + 365 * 24 * 3600 * 1000,
      ...(extra.accountId ? { accountId: extra.accountId } : {}),
      metadata,
    };
  }

  async function authWithToken(inputsToken, inputsKey) {
    const options = readOptions();
    const token = normalizeToken(inputsToken);
    if (!keyTokenValid(token)) return { type: "failed", error: "未识别到有效的端砚控制台 uaa-token" };
    const key = normalizeApiKey(inputsKey);
    if (key) {
      const probe = await probeApiKey(key, options);
      if (!probe.ok) return { type: "failed", error: probe.error };
    }
    const check = await validateToken(token, options);
    if (!check.ok) return { type: "failed", error: check.error };
    const name = check.user?.username || check.user?.nickname || check.user?.email || check.user?.id || undefined;
    let finalKey = key;
    if (!finalKey) {
      const created = await createApiKeyIfMissing({ token, consoleOrigin: options.consoleOrigin, fetchImpl, timeoutMs: options.timeoutMs });
      if (created?.key) finalKey = created.key;
    }
    return {
      ...recordFor(finalKey || "", token, { loginMethod: "console", ...(name ? { accountId: String(name) } : {}) }),
      type: "success",
    };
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
          type: "oauth",
          label: "仅 API Key（只服务模型）",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "端砚 TokenPlan API Key",
              placeholder: "sk-…（控制台「科研模型 → API Key」）",
            },
          ],
          async authorize(inputs) {
            const key = normalizeApiKey(inputs?.apiKey ?? inputs?.key ?? "");
            const options = readOptions();
            const probe = await probeApiKey(key, options);
            if (!probe.ok) return { type: "failed", error: probe.error };
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在校验 API Key…",
              async callback() {
                return { ...recordFor(key, "", { loginMethod: "api-key" }), type: "success" };
              },
            };
          },
        },
        {
          type: "oauth",
          label: "API Key + 控制台 token（模型 + 墨点额度）",
          prompts: [
            { type: "password", key: "apiKey", message: "端砚 TokenPlan API Key（选填，留空则只用额度/签到）", placeholder: "sk-…" },
            { type: "text", key: "uaaToken", message: "控制台 uaa-token（完整 Cookie 或单个值）", placeholder: "uaa-token=…" },
          ],
          async authorize(inputs) {
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在校验端砚控制台 token…",
              async callback() {
                const result = await authWithToken(inputs?.uaaToken ?? inputs?.token ?? "", inputs?.apiKey ?? "");
                return result.type === "success" ? { ...result, type: "success" } : { type: "failed", error: result.error };
              },
            };
          },
        },
        {
          type: "oauth",
          label: "浏览器登录（自动捕获控制台 Cookie，可附已有 API Key）",
          prompts: [
            { type: "password", key: "apiKey", message: "端砚 TokenPlan API Key（选填，留空则登录后自动创建一把 Magpie 专用 Key）", placeholder: "sk-…" },
          ],
          async authorize(inputs, context = {}) {
            const options = readOptions();
            if (activeBrowserLogin) activeBrowserLogin.cancel();
            const flow = startBrowserLoginFlow({
              loginUrl: WEBSITE,
              cookieURL: options.consoleOrigin,
              timeoutMs: options.browserLoginTimeoutMs,
              pollMs: options.browserPollMs,
              label: "书生·端砚",
              signal: context?.signal,
              ...(browserLauncher ? { browserLauncher } : {}),
              browserPath: options.browserPath,
              env: explicitOptions?.env,
              platform: explicitOptions?.platform,
              launcherOptions: {
                ...(explicitOptions?.launcherOptions ?? {}),
                envVars: ["MAGPIE_INKSTONE_BROWSER", "INKSTONE_BROWSER_PATH", "MAGPIE_BROWSER_PATH"],
                profilePrefix: "magpie-inkstone-login-",
                guidance:
                  "请安装 Edge / Chrome / Chromium / Brave，或通过 MAGPIE_INKSTONE_BROWSER / browser_path 指定浏览器，也可以改用「API Key + 控制台 token」粘贴登录。",
              },
              validate: async ({ cookieHeader }) => {
                const token = normalizeToken(cookieHeader);
                if (!keyTokenValid(token)) return { type: "failed", error: "等待登录完成（尚未检测到 uaa-token Cookie）。" };
                const check = await validateToken(token, options);
                if (!check.ok) return { type: "failed", error: `等待登录完成（${check.error}）` };
                return { type: "success", account: { token, user: check.user, cookieHeader } };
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
                "已在浏览器打开书生·端砚控制台。请登录控制台账号；插件会自动捕获 uaa-token Cookie，成功后关闭浏览器窗口。若尚未填写 API Key，可先在控制台「科研模型 → API Key」创建后再使用。",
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
                  let finalKey = normalizeApiKey(inputs?.apiKey ?? "");
                  if (!finalKey) {
                    const created = await createApiKeyIfMissing({
                      token: result.account.token,
                      cookieHeader: result.account.cookieHeader,
                      consoleOrigin: options.consoleOrigin,
                      fetchImpl,
                      timeoutMs: options.timeoutMs,
                    });
                    if (created?.key) finalKey = created.key;
                  }
                  const user = result.account.user ?? {};
                  const name = user.username || user.nickname || user.email || user.id || undefined;
                  return {
                    ...recordFor(finalKey, result.account.token, { loginMethod: "browser", ...(name ? { accountId: String(name) } : {}) }),
                    type: "success",
                  };
                } catch (error) {
                  if (canceled || signal?.aborted || error?.name === "AbortError") return { type: "failed", error: "登录已取消。" };
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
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
        const apiKey = await ensureApiKey(initial);
        const options = readOptions();
        return {
          baseURL: baseURLOf(initial, options),
          apiKey,
          fetch: (fetchInput, init) =>
            gatewayFetch(fetchInput, init, {
              getAuth,
              readOptions,
              fetchImpl,
              refreshApiKey: async (force) => ensureApiKey(await getAuth(), { force }),
            }),
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { error: `读取端砚账号失败：${error?.message ?? error}`, windows: [], signIn: "kept" };
        }
        const token = uaaTokenOf(auth);
        if (!token) return { error: "未配置端砚控制台 token（uaa-token），请通过浏览器登录或粘贴 token 以查看墨点额度。", windows: [], signIn: "kept" };
        const options = readOptions();
        return readUsage({ token, consoleOrigin: options.consoleOrigin, fetchImpl, timeoutMs: options.timeoutMs, signal: usageOptions?.signal });
      },

      async checkin(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { outcome: "failed", message: `读取端砚账号失败：${error?.message ?? error}` };
        }
        const token = uaaTokenOf(auth);
        if (!token) return { outcome: "ineligible", message: "端砚签到需要控制台 token（uaa-token）" };
        const options = readOptions();
        return claimFreeGrant({ token, consoleOrigin: options.consoleOrigin, fetchImpl, timeoutMs: options.timeoutMs });
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const options = readOptions();
        const baseURL = context?.auth ? baseURLOf(context.auth, options) : options.baseURL;
        const apiKey = context?.auth ? await ensureApiKey(context.auth) : "";
        if (!apiKey) return Object.keys(previous).length ? previous : fallbackCatalog(baseURL);
        try {
          return await listModels({
            apiKey,
            baseURL,
            consoleOrigin: options.consoleOrigin,
            fetchImpl,
            timeoutMs: options.timeoutMs,
            signal: context?.signal,
          });
        } catch (error) {
          if (error?.signIn === "expired") {
            throw Object.assign(new Error(sanitizeMessage(error.message, [apiKey], 400)), { signIn: "expired" });
          }
          return Object.keys(previous).length ? previous : fallbackCatalog(baseURL);
        }
      },
    },
  };
}

export const _inkstone = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  CONSOLE,
  WEBSITE,
  KEYS_URL,
  BOOT_MODELS,
  normalizeApiKey,
  normalizeToken,
  apiKeyOf,
  uaaTokenOf,
  keyTokenValid,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  resolveTargetURL,
  buildModel,
  fallbackCatalog,
  publicRowsOf,
  listModels,
  readUsage,
  claimFreeGrant,
  classifySignIn,
  gatewayFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
};
