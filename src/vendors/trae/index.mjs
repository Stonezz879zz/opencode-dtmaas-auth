// Trae (trace) provider plugins for Magpie / OpenCode: Trae CN (trae.cn) and
// Trae Global (trae.ai).
//
// Provider ids: `trae-cn` / `trae-global` -> model ids look like
// `trae-cn/deepseek-v4.1-flash`.
//   - Sign-in: browser OAuth (authorization page -> loopback 127.0.0.1
//     callback with userJwt/userInfo) or pasted Cloud-IDE-JWT + refresh token.
//     Tokens renew through the client's own ExchangeToken endpoints, bound to
//     the account's P-256 device key on Trae CN.
//   - Models:  live batch_get_detail_param list with built-in fallback.
//   - Usage:   Trae CN credits packs / Trae Global dollar entitlements.
//   - Checkin: Trae CN daily check-in credits (status + claim; CN only).
//   - Gateway: OpenAI Chat Completions -> Trae CN agent-v5 (sealed
//     /api/agent/v5/generate with chat_v3 / solo_work_lite channels) or the
//     legacy llm_utils_chat entry with official client headers and the realm's
//     device shape. Since v0.10.0 this resolves Trae's "non-client platform"
//     refusal (4011 access_rejected [U002]) instead of resting the account;
//     a residual 4011 on the legacy path is still reported as 429 kept.

import {
  DEFAULT_OPTIONS,
  FUNCTIONS,
  ICON,
  NPM,
  EARLY_REFRESH_MS,
  REFUSED_REST_SECONDS,
  SITES,
} from "./constants.mjs";
import {
  exchange,
  boundExchange,
  errorOf,
  freshAuth,
  ideHeaders,
  jwtExp,
  lapsedCode,
  limitOf,
  parseJSON,
  quotaCode,
  renewal,
  signedIn,
  startSignIn,
  toAuthRecord,
  ugHeaders,
  ugUA,
  whenOf,
} from "./auth.mjs";
import {
  authHostOf,
  collectRawOptions,
  hostOf,
  namedHost,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import { chatDevice, newDevice, newDeviceKey, proofOf, ugDevice } from "./device.mjs";
import { buildModel, catalogFromSpecs, fallbackCatalog, fetchLiveModels, specsFromConfigInfo } from "./models.mjs";
import { creditsOf, dollarOf, readUsage, runCheckin, windowsFromCredits } from "./quota.mjs";
import { TraeChatError, chatBodyFor, createTraeGateway, parseSse, readParts, respondError, streamOpenAI } from "./gateway.mjs";
import { _v5, V5_AGENTS, V5_PATH, isChannelRefusal, isMissingV5, isModelNotOnChannel, v5Body, v5Headers, v5Parts, v5Seal } from "./v5.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

export function makeTraePlugin(site) {
  return async function TraePlugin(input = {}, explicitOptions = {}) {
    const fetchImpl =
      typeof explicitOptions?.fetchImpl === "function"
        ? explicitOptions.fetchImpl
        : typeof input?.fetchImpl === "function"
          ? input.fetchImpl
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") throw new Error("TraePlugin needs a fetch implementation");
    const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
    const readOptions = () => resolveOptions(input, explicitOptions, site.id);
    const client = input?.client;
    let activeSignIn = null;
    const renewer = createAccountRenewer({
      client,
      providerId: site.id,
      accessOf: (auth) => String(auth?.access ?? ""),
      refreshOf: (auth) => String(auth?.refresh ?? ""),
    });

    async function persist(record) {
      await renewer.persist(record);
    }

    async function refreshAuth(auth) {
      const out = await renewer.renew(
        auth,
        async (latest, refreshToken) => {
          const renewed = await renewal({ ...latest, refresh: refreshToken }, site, {
            fetchImpl,
            timeoutMs: readOptions().timeoutMs,
          });
          return {
            access: renewed.access,
            refresh: renewed.refresh,
            expires: renewed.expires,
            ...(renewed.devicePublicKey ? { devicePublicKey: renewed.devicePublicKey, devicePrivateKey: renewed.devicePrivateKey } : {}),
            ...(renewed.refreshExpiresAt ? { refreshExpiresAt: renewed.refreshExpiresAt } : {}),
          };
        },
        (latest, next) => ({ ...latest, ...next }),
      );
      return out.auth;
    }

    async function resolveFreshAuth(auth) {
      if (!auth?.access && !auth?.refresh) return null;
      const needs = !auth.access || (Number(auth.expires || jwtExp(auth.access)) - now() < EARLY_REFRESH_MS && auth.refresh);
      if (!needs || !auth.refresh) return auth;
      return refreshAuth(auth);
    }

    function authMethods() {
      const browserMethod = {
        type: "oauth",
        label: `浏览器登录（${site.name} 官方授权页）`,
        async authorize(_inputs, context = {}) {
          const options = readOptions();
          if (activeSignIn) activeSignIn.close();
          const flow = startSignIn(site, { fetchImpl, timeoutMs: options.signInTimeoutMs, now });
          try {
            await flow.ready;
          } catch (error) {
            return { type: "failed", error: `无法启动本地登录回调：${error?.message ?? error}` };
          }
          activeSignIn = flow;
          const clear = () => {
            if (activeSignIn === flow) activeSignIn = null;
          };
          flow.promise.then(clear, clear);
          return {
            url: flow.url(),
            opened: true,
            method: "auto",
            instructions:
              `已在浏览器打开 ${site.name} 官方授权页（${site.hosts.web}/authorization）。` +
              "请使用 Trae 账号登录并授权；页面会自动回调到本机完成登录，成功后关闭浏览器窗口。",
            async callback(_code, { signal } = {}) {
              let canceled = Boolean(signal?.aborted);
              const cancel = () => {
                canceled = true;
                flow.close();
                flow.promise.then(() => {});
              };
              if (signal?.aborted) cancel();
              else signal?.addEventListener?.("abort", cancel, { once: true });
              try {
                const result = await flow.promise;
                if (canceled || signal?.aborted) return { type: "failed", error: "登录已取消。" };
                return { ...result, type: result.type === "success" ? "success" : "failed" };
              } catch (error) {
                return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
              } finally {
                signal?.removeEventListener?.("abort", cancel);
              }
            },
          };
        },
      };
      const pasteMethod = {
        type: "oauth",
        label: "粘贴令牌（Cloud-IDE-JWT + refresh token）",
        prompts: [
          { type: "text", key: "access", message: `${site.name} Cloud-IDE-JWT`, placeholder: "eyJ…" },
          { type: "password", key: "refresh", message: "refresh token", placeholder: "refresh token（用于自动续期）" },
          { type: "text", key: "uid", message: "Trae 用户 ID（选填）", placeholder: "UserID" },
        ],
        async authorize(inputs) {
          const access = String(inputs?.access ?? inputs?.token ?? inputs?.jwt ?? "").trim();
          const refresh = String(inputs?.refresh ?? "").trim();
          const uid = String(inputs?.uid ?? "").trim();
          if (!access && !refresh) return { type: "failed", error: "请至少填写 Cloud-IDE-JWT 或 refresh token" };
          const options = readOptions();
          const query = new URLSearchParams();
          if (access) query.set("userJwt", JSON.stringify({ Token: access, RefreshToken: refresh }));
          if (refresh) query.set("refreshToken", refresh);
          query.set("userInfo", JSON.stringify({ UserID: uid }));
          return {
            url: "",
            opened: true,
            method: "auto",
            instructions: "正在校验 Trae 令牌…",
            async callback() {
              try {
                const record = await signedIn(query, newDevice(site), site, {
                  fetchImpl,
                  timeoutMs: options.timeoutMs,
                });
                return { ...record, type: "success" };
              } catch (error) {
                return { type: "failed", error: sanitizeMessage(error?.message ?? error, [access, refresh], MAX_SIGNIN_ERROR) };
              }
            },
          };
        },
      };
      return [browserMethod, pasteMethod];
    }

    return {
      async config(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
        cfg.provider[site.id] ??= {
          name: site.name,
          npm: NPM,
          api: site.hosts.api,
          website: site.hosts.web,
          models: fallbackCatalog(site),
        };
      },

      auth: {
        provider: site.id,
        icon: ICON,
        maxConcurrency: 4,
        refreshLead: 10 * 60 * 1000,
        keepAlive: false,
        rotating: true,

        methods: authMethods(),

        async refresh(auth) {
          if (!auth?.refresh) return undefined;
          try {
            const merged = await refreshAuth(auth);
            return {
              access: merged.access,
              refresh: merged.refresh,
              expires: merged.expires,
              ...(merged.devicePublicKey ? { devicePublicKey: merged.devicePublicKey, devicePrivateKey: merged.devicePrivateKey } : {}),
              ...(merged.refreshExpiresAt ? { refreshExpiresAt: merged.refreshExpiresAt } : {}),
            };
          } catch (error) {
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(String(error.message).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
            }
            throw error;
          }
        },

        async loader(getAuth) {
          const initial = await getAuth();
          if (!initial?.access && !initial?.refresh) return {};
          const options = readOptions();
          const gateway = createTraeGateway({ site, getAuth, readOptions, fetchImpl, now, refreshAuth });
          return {
            baseURL: hostOf(initial, site, options),
            apiKey: initial.access,
            fetch: (input, init) => gateway.fetch(input, init),
          };
        },

        async usage(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { error: `${site.realm}: 读取账号失败：${error?.message ?? error}`, signIn: "kept" };
          }
          if (!auth?.access && !auth?.refresh) return { error: `${site.name} 未登录`, signIn: "expired" };
          let current = auth;
          try {
            current = await resolveFreshAuth(auth);
          } catch (error) {
            if (error?.signIn === "expired") return { error: error.message, signIn: "expired" };
            return { error: error?.message ?? String(error), signIn: "kept" };
          }
          try {
            return await readUsage(current, site, readOptions(), { fetchImpl, timeoutMs: readOptions().timeoutMs, now });
          } catch (error) {
            return { error: `${site.realm} 用量读取失败：${error?.message ?? error}`, signIn: "kept" };
          }
        },

        async checkin(getAuth) {
          let auth;
          try {
            auth = await getAuth();
            if (!auth?.access && !auth?.refresh) return { outcome: "failed", message: `${site.name} 未登录`, signIn: "expired" };
            auth = await resolveFreshAuth(auth);
          } catch (error) {
            if (error?.signIn === "expired") return { outcome: "failed", message: error.message, signIn: "expired" };
            return { outcome: "failed", message: error?.message ?? String(error) };
          }
          try {
            return await runCheckin(auth, site, { fetchImpl, timeoutMs: readOptions().timeoutMs });
          } catch (error) {
            return { outcome: "failed", message: `签到失败：${error?.message ?? error}` };
          }
        },
      },

      provider: {
        id: site.id,
        async models(provider, context = {}) {
          const previous = isObject(provider?.models) ? provider.models : {};
          const auth = context?.auth;
          if (!auth?.access && !auth?.refresh) return previous;
          const options = readOptions();
          let current;
          try {
            current = await resolveFreshAuth(auth);
          } catch (error) {
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(sanitizeMessage(error.message, [auth.access, auth.refresh], 400)), { signIn: "expired" });
            }
            return Object.keys(previous).length ? previous : fallbackCatalog(site);
          }
          try {
            const specs = await fetchLiveModels(current, site, options, {
              fetchImpl,
              timeoutMs: options.timeoutMs,
            });
            return catalogFromSpecs(specs, site, previous);
          } catch (error) {
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(sanitizeMessage(error.message, [current.access, current.refresh], 400)), { signIn: "expired" });
            }
            return Object.keys(previous).length ? previous : fallbackCatalog(site);
          }
        },
      },
    };
  };
}

export const TraeCnPlugin = makeTraePlugin(SITES["trae-cn"]);
export const TraeGlobalPlugin = makeTraePlugin(SITES["trae-global"]);

export const _trae = {
  SITES,
  FUNCTIONS,
  DEFAULT_OPTIONS,
  REFUSED_REST_SECONDS,
  ICON,
  NPM,
  makeTraePlugin,
  newDevice,
  ugDevice,
  chatDevice,
  newDeviceKey,
  proofOf,
  exchange,
  boundExchange,
  renewal,
  freshAuth,
  signedIn,
  startSignIn,
  toAuthRecord,
  ideHeaders,
  ugHeaders,
  ugUA,
  errorOf,
  lapsedCode,
  quotaCode,
  whenOf,
  jwtExp,
  parseJSON,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  hostOf,
  authHostOf,
  namedHost,
  resolveTargetURL,
  buildModel,
  fallbackCatalog,
  fetchLiveModels,
  specsFromConfigInfo,
  catalogFromSpecs,
  creditsOf,
  dollarOf,
  windowsFromCredits,
  readUsage,
  runCheckin,
  TraeChatError,
  chatBodyFor,
  parseSse,
  readParts,
  respondError,
  createTraeGateway,
  streamOpenAI,
  v5Body,
  v5Parts,
  v5Seal,
  v5Headers,
  V5_AGENTS,
  V5_PATH,
  isChannelRefusal,
  isMissingV5,
  isModelNotOnChannel,
  _v5,
  limitOf,
  isObject,
};

export { _v5, V5_AGENTS, V5_PATH, isModelNotOnChannel, v5Body, v5Headers, v5Parts, v5Seal };
