// PhanthyCode 一体化 (code.phanthy.com) provider plugin for Magpie / OpenCode.
//
// Provider id: phanthycode -> model ids like phanthycode/Phanthy-pro.
//   - Sign-in: browser OAuth (PKCE, loopback /oauth/callback) or pasted
//     access/refresh token (including a .credentials.json blob).
//   - Models:  GET /api/phanthy_code/models with built-in snapshot fallback.
//   - Usage:   /api/oauth/usage/summary (fallback /api/oauth/usage).
//   - Checkin: /api/oauth/rewards + /api/oauth/activities/daily-login/claim.
//   - Gateway: Anthropic Messages / OpenAI chat with official phanthy-codeo
//     persona headers (UA phanthy-codeo/0.2.23, X-Phanthy-* product/client/
//     session/request and the 12-field x-phanthy-cli-device header), 401
//     refresh, ban/disabled_account wording and request_not_authorized
//     classification. The sidecar Ed25519 proof path (persona A) is not
//     implemented; if the server demands device proofs the error says so.

import {
  CODEO_VERSION,
  DEFAULT_MODELS,
  ICON,
  ID,
  NAME,
  NPM,
  REFRESH_LEAD_MS,
  WEBSITE,
} from "./constants.mjs";
import {
  accessOf,
  codeoDeviceHeader,
  codeoInferenceHeaders,
  exchangeCode,
  fetchProfile,
  makePkce,
  refreshAccessToken,
  refreshOf,
  startLoopback,
} from "./auth.mjs";
import { baseOf, collectRawOptions, normalizeOptions, resolveOptions, resolveTargetURL } from "./config.mjs";
import { buildModel, fallbackCatalog, listModels } from "./models.mjs";
import { beijingDay, readUsage, runCheckin } from "./quota.mjs";
import { banOf, classifySignIn, gatewayFetch } from "./gateway.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";
import { sanitizeMessage } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

function parseTokenBlob(raw) {
  const text = String(raw ?? "").trim().replace(/^bearer\s+/i, "");
  if (!text) return { access: "", refresh: "" };
  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text);
      const tokens = json.tokens ?? json.credentials ?? json;
      return {
        access: String(tokens.access_token ?? tokens.accessToken ?? json.access_token ?? "").trim(),
        refresh: String(tokens.refresh_token ?? tokens.refreshToken ?? json.refresh_token ?? "").trim(),
      };
    } catch {
      return { access: "", refresh: "" };
    }
  }
  return { access: text, refresh: "" };
}

export async function PhanthycodePlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("PhanthycodePlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  let activeLogin = null;
  const renewer = createAccountRenewer({ client, providerId: ID, accessOf, refreshOf });

  async function persist(record) {
    await renewer.persist(record);
  }

  async function refreshAuth(auth) {
    const out = await renewer.renew(
      auth,
      async (latest, refreshToken) => {
        const next = await refreshAccessToken({
          base: baseOf(latest, readOptions()),
          refreshToken,
          fetchImpl,
          timeoutMs: Math.min(15_000, readOptions().timeoutMs),
        });
        return { access: next.access, refresh: next.refresh, expires: next.expires };
      },
      (latest, next) => ({ ...latest, ...next }),
    );
    return out.auth;
  }

  async function ensureAccess(auth) {
    if (!auth || !auth.refresh) return accessOf(auth);
    if (accessOf(auth) && Number(auth.expires || 0) - now() > 60_000) return accessOf(auth);
    const next = await refreshAuth(auth);
    return accessOf(next);
  }

  async function finishSignIn(token, extra = {}) {
    const options = readOptions();
    const base = baseOf(null, options);
    let profile = null;
    try {
      profile = await fetchProfile({ base, access: token.access, fetchImpl, timeoutMs: Math.min(8_000, options.timeoutMs) });
    } catch {
      profile = null;
    }
    const accountId = profile?.uuid || profile?.email || extra.accountId || NAME;
    return {
      type: "success",
      access: token.access,
      refresh: token.refresh || "",
      expires: token.expires || now() + 1800_000,
      accountId,
      ...(profile?.name ? { name: profile.name } : {}),
      metadata: { ...(profile?.uuid ? { accountUuid: profile.uuid } : {}), ...(profile?.email ? { email: profile.email } : {}), base },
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
        api: options.base,
        website: WEBSITE,
        models: fallbackCatalog(options.base),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,
      refreshLead: REFRESH_LEAD_MS,
      keepAlive: false,
      rotating: true,

      methods: [
        {
          type: "oauth",
          label: "浏览器授权登录（PKCE 回环回调）",
          async authorize(_inputs, context = {}) {
            const options = readOptions();
            if (activeLogin) activeLogin.close();
            const flow = startLoopback({ fetchImpl, base: options.base, timeoutMs: Math.min(600_000, options.timeoutMs * 30) });
            let url;
            try {
              url = await flow.ready;
            } catch (error) {
              return { type: "failed", error: `无法启动本地登录回调：${error?.message ?? error}` };
            }
            activeLogin = flow;
            const clear = () => {
              if (activeLogin === flow) activeLogin = null;
            };
            flow.promise.then(clear, clear);
            return {
              url,
              opened: true,
              method: "auto",
              instructions: "已在浏览器打开 PhanthyCode 授权页。请登录并授权；页面会自动回调到本机完成登录。",
              async callback() {
                try {
                  const result = await flow.promise;
                  if (result.type !== "success") return { type: "failed", error: result.error || "登录失败" };
                  if (context?.signal?.aborted) return { type: "failed", error: "登录已取消" };
                  return await finishSignIn(result);
                } catch (error) {
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
                } finally {
                  flow.close();
                }
              },
            };
          },
        },
        {
          type: "oauth",
          label: "粘贴令牌（access token / .credentials.json）",
          prompts: [
            { type: "password", key: "token", message: "PhanthyCode access token（或 .credentials.json 全文）", placeholder: "eyJ… 或 {\"access_token\":\"…\",\"refresh_token\":\"…\"}" },
            { type: "password", key: "refreshToken", message: "refresh token（选填）", placeholder: "refresh token" },
          ],
          async authorize(inputs) {
            const blob = parseTokenBlob(inputs?.token ?? inputs?.access ?? "");
            const refreshToken = String(inputs?.refreshToken ?? "").trim() || blob.refresh;
            const options = readOptions();
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在校验 PhanthyCode 令牌…",
              async callback() {
                try {
                  let token = { access: blob.access, refresh: refreshToken, expires: now() + 1800_000 };
                  if (!token.access && token.refresh) {
                    token = await refreshAccessToken({ base: options.base, refreshToken: token.refresh, fetchImpl, timeoutMs: options.timeoutMs });
                  }
                  if (!token.access) return { type: "failed", error: "未识别到有效的 PhanthyCode access token" };
                  const record = await finishSignIn(token);
                  return { ...record, type: "success" };
                } catch (error) {
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [blob.access, refreshToken], MAX_SIGNIN_ERROR) };
                }
              },
            };
          },
        },
      ],

      async refresh(auth) {
        if (!refreshOf(auth)) return undefined;
        try {
          const merged = await refreshAuth(auth);
          return { access: accessOf(merged), refresh: refreshOf(merged), expires: merged.expires };
        } catch (error) {
          if (error?.signIn === "expired") throw Object.assign(new Error(String(error.message).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
          throw error;
        }
      },

      async loader(getAuth) {
        const initial = await getAuth();
        if (!initial || (!accessOf(initial) && !refreshOf(initial))) return {};
        const options = readOptions();
        return {
          baseURL: baseOf(initial, options),
          apiKey: accessOf(initial),
          fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { getAuth, refreshAuth, readOptions, fetchImpl }),
        };
      },

      async usage(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取 PhanthyCode 账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        if (!auth || (!accessOf(auth) && !refreshOf(auth))) return { windows: [], error: "PhanthyCode 未登录", signIn: "expired" };
        const options = readOptions();
        try {
          const access = await ensureAccess(auth);
          return await readUsage({ base: baseOf(auth, options), access, auth, fetchImpl, timeoutMs: Math.min(8_000, options.timeoutMs) });
        } catch (error) {
          if (error?.signIn === "expired") return { windows: [], error: error.message, signIn: "expired" };
          return { windows: [], error: `PhanthyCode 积分读取失败：${error?.message ?? error}`, signIn: "kept" };
        }
      },

      async checkin(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { outcome: "failed", message: `读取 PhanthyCode 账号失败：${error?.message ?? error}` };
        }
        if (!auth || (!accessOf(auth) && !refreshOf(auth))) return { outcome: "failed", message: "PhanthyCode 未登录", signIn: "expired" };
        try {
          const access = await ensureAccess(auth);
          return await runCheckin({ base: baseOf(auth, readOptions()), access, fetchImpl, now });
        } catch (error) {
          if (error?.signIn === "expired") return { outcome: "failed", message: error.message, signIn: "expired" };
          return { outcome: "failed", message: `PhanthyCode 签到失败：${error?.message ?? error}` };
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const auth = context?.auth;
        const options = readOptions();
        const base = auth ? baseOf(auth, options) : options.base;
        if (!auth || (!accessOf(auth) && !refreshOf(auth))) return Object.keys(previous).length ? previous : fallbackCatalog(base);
        try {
          const access = await ensureAccess(auth);
          return await listModels({ base, access, fetchImpl, timeoutMs: Math.min(15_000, options.timeoutMs), signal: context?.signal });
        } catch (error) {
          if (error?.signIn === "expired") throw Object.assign(new Error(error.message), { signIn: "expired" });
          return Object.keys(previous).length ? previous : fallbackCatalog(base);
        }
      },
    },
  };
}

export const _phanthycode = {
  ID,
  NAME,
  NPM,
  ICON,
  CODEO_VERSION,
  DEFAULT_MODELS,
  accessOf,
  refreshOf,
  makePkce,
  exchangeCode,
  refreshAccessToken,
  codeoDeviceHeader,
  codeoInferenceHeaders,
  startLoopback,
  fetchProfile,
  parseTokenBlob,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseOf,
  resolveTargetURL,
  buildModel,
  fallbackCatalog,
  listModels,
  readUsage,
  runCheckin,
  beijingDay,
  banOf,
  classifySignIn,
  gatewayFetch,
};
