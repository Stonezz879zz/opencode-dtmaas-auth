// AutoClaw (智谱澳龙 / OpenClaw 云端账号) provider plugins for Magpie / OpenCode.
//
// Providers: autoclaw (international) and autoclaw-cn (China).
//   - Sign-in: paste an access token (+ optional refresh token, uid). Tokens
//     refresh through /userapi/v1/refresh (with agent-refresh fallback).
//   - Models:  live autoclaw-model-config, built-in 4-model fallback.
//   - Usage:   wallets (v2, fallback v1) -> 积分余额 window.
//   - Checkin: continuous check-in card (GET /checkin/card -> claim).
//   - Gateway: official desktop chat headers (OpenAI SDK + AutoClaw
//     identity + X-Authorization), system-prompt sanitization for the gateway
//     WAF, X-Session-Id derived from the conversation.

import {
  ICON,
  NPM,
  SITES,
  WALLETS_PATH,
} from "./constants.mjs";
import {
  accessOf,
  bareToken,
  bizHeaders,
  checkinHeaders,
  conversationSessionId,
  chatHeaders,
  jwtClaim,
  jwtExpiry,
  refreshOf,
  refreshTokens,
} from "./auth.mjs";
import { buildModel, fallbackCatalog, listModels, readUsage, checkinCard } from "./models.mjs";
import { classifySignIn, gatewayFetch, sanitizeSystemPrompts } from "./gateway.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

export function makeAutoClawPlugin(site) {
  return async function AutoClawPlugin(input = {}, explicitOptions = {}) {
    const fetchImpl =
      typeof explicitOptions?.fetchImpl === "function"
        ? explicitOptions.fetchImpl
        : typeof input?.fetchImpl === "function"
          ? input.fetchImpl
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") throw new Error("AutoClawPlugin needs a fetch implementation");
    const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
    const timeoutMs = typeof explicitOptions?.timeoutMs === "number" ? explicitOptions.timeoutMs : 20_000;
    const client = input?.client;
    const renewer = createAccountRenewer({
      client,
      providerId: site.id,
      accessOf,
      refreshOf,
    });

    async function persist(record) {
      await renewer.persist(record);
    }

    async function refreshAuth(auth) {
      const out = await renewer.renew(
        auth,
        async (latest, refreshToken) => {
          const next = await refreshTokens({ refreshToken, site, fetchImpl, timeoutMs });
          return { access: next.access, refresh: next.refresh, expires: next.expires };
        },
        (latest, next) => ({ ...latest, ...next }),
      );
      return out.auth;
    }

    async function validateToken(token) {
      for (const host of site.walletHosts) {
        try {
          const res = await fetchImpl(`${host}${WALLETS_PATH}`, {
            headers: checkinHeaders(token, site.cn),
            signal: AbortSignal.timeout(timeoutMs),
            redirect: "error",
          });
          const text = await res.text().catch(() => "");
          let payload = null;
          try {
            payload = text ? JSON.parse(text) : null;
          } catch {
            payload = null;
          }
          if (res.status === 401 || res.status === 403 || Number(payload?.code) === 410000) {
            return { ok: false, error: `AutoClaw 拒绝了该 accessToken（HTTP ${res.status}）` };
          }
          return { ok: true };
        } catch {
          return { ok: true };
        }
      }
      return { ok: true };
    }

    return {
      async config(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
        cfg.provider[site.id] ??= {
          name: site.name,
          npm: NPM,
          api: `${site.chatHost}/autoclaw-proxy/proxy/autoclaw`,
          website: site.chatHost,
          models: fallbackCatalog(site),
        };
      },

      auth: {
        provider: site.id,
        icon: ICON,
        maxConcurrency: 4,
        refreshLead: 5 * 60 * 1000,
        keepAlive: false,
        rotating: true,

        methods: [
          {
            type: "oauth",
            label: "粘贴 accessToken 登录（可带 refresh token）",
            prompts: [
              { type: "password", key: "accessToken", message: `${site.name} accessToken`, placeholder: "Bearer … 或 eyJ…" },
              { type: "password", key: "refreshToken", message: "refresh token（选填，用于自动续期）", placeholder: "refresh token" },
              { type: "text", key: "uid", message: "账号标识 uid（选填）", placeholder: "uid" },
            ],
            async authorize(inputs) {
              const access = bareToken(inputs?.accessToken ?? inputs?.access ?? inputs?.token ?? "");
              const refresh = bareToken(inputs?.refreshToken ?? inputs?.refresh ?? "");
              const uid = String(inputs?.uid ?? "").trim();
              if (!access) return { type: "failed", error: "请填写 AutoClaw accessToken" };
              return {
                url: "",
                opened: true,
                method: "auto",
                instructions: "正在校验 AutoClaw accessToken…",
                async callback() {
                  const check = await validateToken(access);
                  if (!check.ok) return { type: "failed", error: check.error };
                  const claims = jwtClaim(access) || {};
                  const accountId = uid || String(claims.user_id ?? claims.sub ?? claims.uid ?? "") || site.id;
                  return {
                    type: "success",
                    access,
                    refresh: refresh || claims.refresh_token || "",
                    expires: jwtExpiry(access) || now() + 24 * 3600_000,
                    accountId,
                    uid: accountId,
                    metadata: { uid: accountId, site: site.id },
                  };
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
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(String(error.message).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
            }
            throw error;
          }
        },

        async loader(getAuth) {
          const initial = await getAuth();
          if (!initial || !accessOf(initial)) return {};
          return {
            baseURL: `${site.chatHost}/autoclaw-proxy/proxy/autoclaw`,
            apiKey: accessOf(initial),
            fetch: (fetchInput, init) =>
              gatewayFetch(fetchInput, init, { site, getAuth, refreshAuth, fetchImpl }),
          };
        },

        async usage(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { windows: [], error: `读取 AutoClaw 账号失败：${error?.message ?? error}`, signIn: "kept" };
          }
          const token = accessOf(auth);
          if (!token) return { windows: [], error: `${site.name} 未登录`, signIn: "expired" };
          return readUsage({ token, site, fetchImpl, timeoutMs });
        },

        async checkin(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { outcome: "failed", message: `读取 AutoClaw 账号失败：${error?.message ?? error}` };
          }
          const token = accessOf(auth);
          if (!token) return { outcome: "failed", message: `${site.name} 未登录`, signIn: "expired" };
          return checkinCard({ token, site, fetchImpl, timeoutMs });
        },
      },

      provider: {
        id: site.id,
        async models(provider, context = {}) {
          const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
          const token = accessOf(context?.auth);
          if (!token) return Object.keys(previous).length ? previous : fallbackCatalog(site);
          try {
            return await listModels({ token, site, fetchImpl, timeoutMs, signal: context?.signal });
          } catch (error) {
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(sanitizeMessage(error.message, [token], 400)), { signIn: "expired" });
            }
            return Object.keys(previous).length ? previous : fallbackCatalog(site);
          }
        },
      },
    };
  };
}

export const AutoClawPlugin = makeAutoClawPlugin(SITES.autoclaw);
export const AutoClawCnPlugin = makeAutoClawPlugin(SITES["autoclaw-cn"]);

export const _autoclaw = {
  SITES,
  NPM,
  ICON,
  makeAutoClawPlugin,
  accessOf,
  refreshOf,
  bareToken,
  bizHeaders,
  checkinHeaders,
  chatHeaders,
  conversationSessionId,
  jwtClaim,
  jwtExpiry,
  refreshTokens,
  buildModel,
  fallbackCatalog,
  listModels,
  readUsage,
  checkinCard,
  sanitizeSystemPrompts,
  classifySignIn,
  gatewayFetch,
  isObject,
};
