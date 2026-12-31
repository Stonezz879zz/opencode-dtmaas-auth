// MiniMax Code providers (China + Global) for Magpie / OpenCode.
//
// Provider ids: minimax-code / minimax-code-global -> model ids look like
// minimax-code/MiniMax-M3.
//   - Sign-in: MiniMax Code's own OAuth device flow (PKCE S256, client
//     mcode-public) or pasted access/refresh token; refresh tokens are
//     single-use and renewed ten minutes before expiry.
//   - Models:  GET /mavis/api/v1/models (account or public) with built-in
//     snapshot fallback.
//   - Usage:   signed credits ledger (/minimax-cloud/api/v1/credit/details).
//   - Checkin: signed daily check-in panel + claim.
//   - Gateway: Anthropic Messages at <llm>/mavis/api/v1/llm/v1/messages with
//     MiniMax Code's client headers and signature-free data plane.

import { createHash, randomBytes } from "node:crypto";

import {
  CLIENT_ID,
  DEFAULT_TIMEOUT_MS,
  ICON,
  NPM,
  PLACEHOLDER_KEY,
  SITES,
} from "./constants.mjs";
import {
  accessOf,
  fetchIdentity,
  jwtClaims,
  pollDevice,
  refreshOf,
  refreshToken,
  startDevice,
} from "./auth.mjs";
import {
  collectRawOptions,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
  siteWithOptions,
} from "./config.mjs";
import { fallbackCatalog, fetchLiveModels, parseModels } from "./models.mjs";
import { readUsage, runCheckin } from "./quota.mjs";
import { classifySignIn, createMiniMaxFetch, mavisHeaders } from "./gateway.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;
const MAX_CONCURRENCY = 4;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
}

export function makeMinimaxPlugin(site) {
  return async function MiniMaxPlugin(input = {}, explicitOptions = {}) {
    const fetchImpl =
      typeof explicitOptions?.fetchImpl === "function"
        ? explicitOptions.fetchImpl
        : typeof input?.fetchImpl === "function"
          ? input.fetchImpl
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") throw new Error("MiniMaxPlugin needs a fetch implementation");
    const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
    const sleep = typeof explicitOptions?.sleep === "function"
      ? explicitOptions.sleep
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const readOptions = () => resolveOptions(input, explicitOptions, site.id);
    const client = input?.client;
    const activeSite = () => siteWithOptions(site, readOptions());
    const renewer = createAccountRenewer({ client, providerId: site.id, accessOf, refreshOf });

    async function persist(record) {
      await renewer.persist(record);
    }

    async function refreshAuth(auth) {
      const out = await renewer.renew(
        auth,
        async (latest, refreshTokenValue) => {
          const target = activeSite();
          let token;
          try {
            token = await refreshToken(target, refreshTokenValue, { fetchImpl });
          } catch (error) {
            if (error?.code === "invalid_grant" && error?.httpStatus === 400) {
              throw signInError(`${site.name} 登录已失效（refresh token 已被使用或过期）`);
            }
            throw error;
          }
          return { access: token.access, refresh: token.refresh, expires: token.expires };
        },
        (latest, next) => ({ ...latest, ...next }),
      );
      return out.auth;
    }

    async function finishSignIn(token, extra = {}) {
      const target = activeSite();
      let who = null;
      try {
        who = await fetchIdentity(target, token.access, { fetchImpl });
      } catch {
        who = null;
      }
      const metadata = {
        loginMethod: extra.loginMethod || "device",
        ...(who?.realUserID ? { realUserID: who.realUserID } : {}),
        ...(who?.email ? { email: who.email } : {}),
        ...(who?.name ? { name: who.name } : {}),
        ...(extra.uid ? { uid: extra.uid } : {}),
      };
      return {
        type: "success",
        access: token.access,
        refresh: token.refresh,
        expires: token.expires,
        accountId: who?.email || who?.realUserID || extra.uid || site.name,
        ...(who?.realUserID || extra.uid ? { uid: who?.realUserID || extra.uid } : {}),
        metadata,
      };
    }

    const methods = [
      {
        type: "oauth",
        label: `${site.name} 设备码登录（浏览器授权）`,
        async authorize(_inputs, context = {}) {
          let device;
          try {
            device = await startDevice(activeSite(), { fetchImpl });
          } catch (error) {
            return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
          }
          return {
            url: device.url,
            instructions: `已在页面打开 ${site.name} 授权：请确认设备码 ${device.userCode}。确认后自动完成登录。`,
            method: "auto",
            async callback() {
              try {
                const token = await pollDevice(activeSite(), device, {
                  fetchImpl,
                  signal: context?.signal,
                  sleep,
                });
                return await finishSignIn(token, { loginMethod: "device" });
              } catch (error) {
                return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
              }
            },
          };
        },
      },
      {
        type: "oauth",
        label: "粘贴令牌（access token + refresh token）",
        prompts: [
          { type: "password", key: "access", message: `${site.name} access token`, placeholder: "eyJ…" },
          { type: "password", key: "refresh", message: "refresh token（选填，用于自动续期）", placeholder: "refresh token" },
        ],
        async authorize(inputs) {
          const access = String(inputs?.access ?? inputs?.token ?? "").trim();
          const refresh = String(inputs?.refresh ?? "").trim();
          if (!access) return { type: "failed", error: "请填写 access token" };
          const claims = jwtClaims(access);
          const expires = claims.exp ? Number(claims.exp) * 1000 : now() + 3600_000;
          return {
            url: "",
            opened: true,
            method: "auto",
            instructions: "正在校验 MiniMax 令牌…",
            async callback() {
              try {
                return await finishSignIn(
                  { access, refresh, expires },
                  { loginMethod: "paste", uid: String(claims.sub || claims.account_id || "") },
                );
              } catch (error) {
                return { type: "failed", error: sanitizeMessage(error?.message ?? error, [access, refresh], MAX_SIGNIN_ERROR) };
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
        const target = activeSite();
        cfg.provider[site.id] ??= {
          name: site.name,
          npm: NPM,
          api: `${target.llm.replace(/\/+$/, "")}/mavis/api/v1/llm/v1`,
          website: target.llm,
          models: fallbackCatalog(target),
        };
      },

      auth: {
        provider: site.id,
        icon: ICON,
        maxConcurrency: MAX_CONCURRENCY,
        refreshLead: 10 * 60 * 1000,
        keepAlive: false,
        rotating: true,
        methods,

        async refresh(auth) {
          if (!refreshOf(auth)) return undefined;
          const merged = await refreshAuth(auth);
          return { access: accessOf(merged), refresh: refreshOf(merged), expires: merged.expires };
        },

        async loader(getAuth) {
          const initial = await getAuth();
          if (!initial || !accessOf(initial)) return {};
          const target = activeSite();
          return {
            baseURL: `${target.llm.replace(/\/+$/, "")}/mavis/api/v1/llm/v1`,
            apiKey: PLACEHOLDER_KEY,
            fetch: createMiniMaxFetch({ site: target, getAuth, refreshAuth, fetchImpl, readOptions }),
          };
        },

        async usage(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { windows: [], error: `读取 ${site.name} 账号失败：${error?.message ?? error}`, signIn: "kept" };
          }
          if (!auth || !accessOf(auth)) return { windows: [], error: `${site.name} 未登录`, signIn: "expired" };
          let current = auth;
          try {
            if (Number(current.expires || 0) && Number(current.expires) < now() + 2 * 60_000 && refreshOf(current)) {
              current = await refreshAuth(current);
            }
          } catch (error) {
            if (error?.signIn === "expired") return { windows: [], error: error.message, signIn: "expired" };
          }
          return readUsage(activeSite(), current, { fetchImpl, timeoutMs: readOptions().timeoutMs });
        },

        async checkin(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { outcome: "failed", message: `读取账号失败：${error?.message ?? error}` };
          }
          if (!auth || !accessOf(auth)) return { outcome: "failed", message: `${site.name} 未登录`, signIn: "expired" };
          return runCheckin(activeSite(), auth, { fetchImpl, timeoutMs: readOptions().timeoutMs });
        },
      },

      provider: {
        id: site.id,
        async models(provider, context = {}) {
          const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
          const target = activeSite();
          try {
            const live = await fetchLiveModels(target, accessOf(context?.auth), {
              fetchImpl,
              timeoutMs: readOptions().timeoutMs,
              signal: context?.signal,
            });
            if (live) return live;
          } catch (error) {
            if (error?.status !== 401 && error?.status !== 403) {
              /* fall back to snapshot */
            }
          }
          return Object.keys(previous).length ? previous : fallbackCatalog(target);
        },
      },
    };
  };
}

export const MiniMaxCodePlugin = makeMinimaxPlugin(SITES["minimax-code"]);
export const MiniMaxCodeGlobalPlugin = makeMinimaxPlugin(SITES["minimax-code-global"]);

export const _minimax = {
  SITES,
  NPM,
  ICON,
  CLIENT_ID,
  PLACEHOLDER_KEY,
  makeMinimaxPlugin,
  accessOf,
  refreshOf,
  jwtClaims,
  startDevice,
  pollDevice,
  refreshToken,
  fetchIdentity,
  siteWithOptions,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  resolveTargetURL,
  fallbackCatalog,
  parseModels,
  fetchLiveModels,
  readUsage,
  runCheckin,
  classifySignIn,
  createMiniMaxFetch,
  mavisHeaders,
  isObject,
};
