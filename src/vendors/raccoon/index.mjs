// 商汤小浣熊 (SenseTime Raccoon, xiaohuanxiong.com) provider plugin.
//
// Provider id: raccoon -> model ids look like raccoon/sn-deepseek-v4.1-flash-1017.
//   - Sign-in: paste an access token / token pair JSON, or phone + password
//     (Raccoon's password login returns only an access token).
//   - Models:  GET /api/web/llm/v2/model_catalog with built-in fallback.
//   - Usage:   /api/web/points/v1/balance (fallback setting_info) -> Credits
//     and Daily pool windows.
//   - Checkin: setting_info `daily_point_claim` (claimed -> done; claimable ->
//     needs captcha in Raccoon, reported as ineligible with instructions).
//   - Gateway: chat at /api/web/llm/v2/chat/completions with the desktop
//     client's headers (AsyncOpenAI/Python + @raccoon/office-desktop),
//     conversation/turn ids and empty tool schemas normalized.

import {
  FALLBACK_MODELS,
  ICON,
  ID,
  NAME,
  NPM,
  SITE,
  WEBSITE,
} from "./constants.mjs";
import {
  accessOf,
  encryptCredential,
  jwtClaims,
  parseTokenInput,
  refreshOf,
  splitPhone,
  tokenExpiry,
} from "./auth.mjs";
import { collectRawOptions, normalizeOptions, resolveOptions, resolveTargetURL, siteOf } from "./config.mjs";
import {
  buildModel,
  fallbackCatalog,
  fetchJson,
  isExpiredResponse,
  listModels,
  normalizeCatalogRow,
  readAccount,
  runCheckin,
} from "./models.mjs";
import {
  classifySignIn,
  clientChatHeaders,
  gatewayFetch,
} from "./gateway.mjs";
import { sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

export async function RaccoonPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("RaccoonPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  const renewer = createAccountRenewer({ client, providerId: ID, accessOf, refreshOf });

  async function persist(record) {
    await renewer.persist(record);
  }

  async function verifyToken(access, site, options) {
    const who = await fetchJson({ url: `${site}/api/web/auth/v1/user_info`, token: access, fetchImpl, timeoutMs: options.timeoutMs });
    if (isExpiredResponse(who.status, who.json)) return { ok: false, error: "小浣熊登录令牌无效或已过期" };
    if (!who.ok) return { ok: true, phone: "" };
    const data = who.json?.data ?? who.json ?? {};
    return { ok: true, phone: String(data.phone ?? data.mobile ?? data.masked_phone ?? "") };
  }

  async function refreshAccess(auth, site, options) {
    const out = await renewer.renew(
      auth,
      async (latest, refresh) => {
        const activeSite = siteOf(latest, options) || site;
        const res = await fetchJson({
          url: `${activeSite}/api/web/auth/v1/refresh`,
          fetchImpl,
          timeoutMs: options.timeoutMs,
          method: "POST",
          body: { refresh_token: refresh },
        });
        const data = res.json?.data ?? res.json ?? {};
        const access = String(data.access_token ?? data.token ?? "").replace(/^bearer\s+/i, "").trim();
        if (!res.ok || !access) {
          throw Object.assign(new Error(`小浣熊令牌刷新失败：${res.json?.message ?? res.json?.msg ?? `HTTP ${res.status}`}`), { signIn: "expired" });
        }
        return {
          access,
          refresh: String(data.refresh_token ?? refresh).replace(/^bearer\s+/i, "") || refresh,
          expires: tokenExpiry(access) || now() + 24 * 3600_000,
        };
      },
      (latest, next) => ({ ...latest, ...next }),
    );
    return out.auth;
  }

  const methods = [
    {
      type: "oauth",
      label: "粘贴令牌（access_token / token JSON）",
      prompts: [
        { type: "password", key: "token", message: "小浣熊 access_token（或完整 JSON token 对）", placeholder: "eyJ… 或 {\"access_token\":\"…\",\"refresh_token\":\"…\"}" },
      ],
      async authorize(inputs) {
        const parsed = parseTokenInput(inputs?.token ?? inputs?.access ?? "");
        if (!parsed?.access) return { type: "failed", error: "未识别到有效的小浣熊访问令牌" };
        const options = readOptions();
        const site = options.site;
        const refresh = parsed.refresh || parsed.access;
        return {
          url: "",
          opened: true,
          method: "auto",
          instructions: "正在校验小浣熊令牌…",
          async callback() {
            const check = await verifyToken(parsed.access, site, options);
            if (!check.ok) return { type: "failed", error: check.error };
            const claims = jwtClaims(parsed.access);
            const accountId = String(claims["Raccoon-pu"] ?? claims.sub ?? claims.user_id ?? check.phone ?? "raccoon");
            return {
              type: "success",
              access: parsed.access,
              refresh,
              expires: tokenExpiry(parsed.access) || now() + 30 * 24 * 3600_000,
              ...(accountId ? { accountId } : {}),
              uid: accountId,
              metadata: { ...(check.phone ? { phone: check.phone } : {}), site },
            };
          },
        };
      },
    },
    {
      type: "oauth",
      label: "手机号 + 密码登录（不保存密码）",
      prompts: [
        { type: "text", key: "phone", message: "小浣熊手机号（可带 +86 / +852 / +853 / +81）", placeholder: "13800000000" },
        { type: "password", key: "password", message: "密码", placeholder: "登录密码" },
      ],
      async authorize(inputs) {
        const rawPhone = String(inputs?.phone ?? inputs?.username ?? "").trim();
        const password = String(inputs?.password ?? "");
        if (!rawPhone || !password) return { type: "failed", error: "手机号和密码都要填写" };
        const options = readOptions();
        const site = options.site;
        return {
          url: "",
          opened: true,
          method: "auto",
          instructions: "正在登录商汤小浣熊…",
          async callback() {
            try {
              const { nation, phone } = splitPhone(rawPhone);
              const res = await fetchJson({
                url: `${site}/api/iam/v1/auth/login/password/phone`,
                fetchImpl,
                timeoutMs: options.timeoutMs,
                method: "POST",
                headers: { Origin: site, Referer: `${site}/login` },
                body: { nation_code: nation, phone: encryptCredential(phone), password: encryptCredential(password) },
              });
              const data = res.json?.data ?? {};
              const access = String(data.access_token ?? "").replace(/^bearer\s+/i, "").trim();
              if (!res.ok || !access) {
                return { type: "failed", error: sanitizeMessage(res.json?.message ?? res.json?.msg ?? `手机号密码登录失败（HTTP ${res.status}）`, [password], MAX_SIGNIN_ERROR) };
              }
              const claims = jwtClaims(access);
              const accountId = String(claims["Raccoon-pu"] ?? claims.sub ?? phone);
              return {
                type: "success",
                access,
                refresh: "",
                expires: tokenExpiry(access) || now() + 24 * 3600_000,
                accountId,
                uid: accountId,
                metadata: { phone, site },
              };
            } catch (error) {
              return { type: "failed", error: sanitizeMessage(error?.message ?? error, [password], MAX_SIGNIN_ERROR) };
            }
          },
        };
      },
    },
  ];

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: `${options.site}/api/web/llm/v2`,
        website: WEBSITE,
        models: fallbackCatalog(options.site),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,
      refreshLead: 5 * 60 * 1000,
      keepAlive: false,
      rotating: true,
      methods,

      async refresh(auth) {
        if (!refreshOf(auth)) return undefined;
        try {
          const merged = await refreshAccess(auth, siteOf(auth, readOptions()), readOptions());
          return { access: accessOf(merged), refresh: refreshOf(merged), expires: merged.expires };
        } catch (error) {
          if (error?.signIn === "expired") {
            throw Object.assign(new Error(String(error.message).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
          }
          throw error;
        }
      },

      async loader(getAuth) {
        const initial = await getAuth();
        if (!initial || !accessOf(initial)) return {};
        const options = readOptions();
        const site = siteOf(initial, options);
        return {
          baseURL: `${site}/api/web/llm/v2`,
          apiKey: accessOf(initial),
          fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { getAuth, readOptions, fetchImpl }),
        };
      },

      async usage(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取小浣熊账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        const token = accessOf(auth);
        if (!token) return { windows: [], error: "商汤小浣熊未登录", signIn: "expired" };
        const options = readOptions();
        const site = siteOf(auth, options);
        const result = await readAccount({ token, site, fetchImpl, timeoutMs: options.timeoutMs });
        const { _setting, ...rest } = result;
        return rest;
      },

      async checkin(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { outcome: "failed", message: `读取小浣熊账号失败：${error?.message ?? error}` };
        }
        const token = accessOf(auth);
        if (!token) return { outcome: "failed", message: "商汤小浣熊未登录", signIn: "expired" };
        const options = readOptions();
        return runCheckin({ token, site: siteOf(auth, options), fetchImpl, timeoutMs: options.timeoutMs });
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const auth = context?.auth;
        const token = accessOf(auth);
        const options = readOptions();
        const site = auth ? siteOf(auth, options) : options.site;
        if (!token) return Object.keys(previous).length ? previous : fallbackCatalog(site);
        try {
          return await listModels({ token, site, fetchImpl, timeoutMs: options.timeoutMs, signal: context?.signal });
        } catch (error) {
          if (error?.signIn === "expired") {
            throw Object.assign(new Error(sanitizeMessage(error.message, [token], 400)), { signIn: "expired" });
          }
          return Object.keys(previous).length ? previous : fallbackCatalog(site);
        }
      },
    },
  };
}

export const _raccoon = {
  ID,
  NAME,
  NPM,
  ICON,
  SITE,
  WEBSITE,
  FALLBACK_MODELS,
  parseTokenInput,
  encryptCredential,
  splitPhone,
  jwtClaims,
  tokenExpiry,
  accessOf,
  refreshOf,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  siteOf,
  resolveTargetURL,
  buildModel,
  fallbackCatalog,
  normalizeCatalogRow,
  listModels,
  fetchJson,
  readAccount,
  runCheckin,
  clientChatHeaders,
  classifySignIn,
  gatewayFetch,
};
