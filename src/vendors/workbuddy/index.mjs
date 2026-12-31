// WorkBuddy (CodeBuddy plan) provider plugins: `workbuddy` (China build,
// copilot.tencent.com) and `workbuddy-ai` (www.workbuddy.ai).
//
//   - Sign-in: an API key (X-API-Key + Bearer + anonymous_<last8> uid) or a
//     pasted access/refresh token pair (validated with the billing summary).
//   - Models:  /v3/config with the built-in snapshot fallback.
//   - Usage:   billing get-user-resource-summary -> Credits / Extra / Total /
//     Prepaid windows.
//   - Checkin: checkin-activity-status + daily-checkin (meter paths).
//   - Gateway: /v2/chat/completions with WorkBuddy CLI headers, X-Domain and
//     text/image_url content parts.

import {
  ICON,
  NPM,
  SITES,
} from "./constants.mjs";
import {
  accessOf,
  chatHeaders,
  defaultDomainOf,
  jwtExp,
  keyOf,
  readKeyAccount,
  refreshOf,
  refreshTokens,
  signHeaders,
  uidOf,
} from "./auth.mjs";
import { resolveOptions, siteWithOptions } from "./config.mjs";
import { buildModel, checkin, fallbackCatalog, fetchConfigModels, parseConfigModels, readUsage, usageFromSummary } from "./models.mjs";
import { classifySignIn, gatewayFetch, normalizeChatBody } from "./gateway.mjs";
import { sanitizeMessage } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;

export function makeWorkbuddyPlugin(baseSite) {
  return async function WorkBuddyPlugin(input = {}, explicitOptions = {}) {
    const fetchImpl =
      typeof explicitOptions?.fetchImpl === "function"
        ? explicitOptions.fetchImpl
        : typeof input?.fetchImpl === "function"
          ? input.fetchImpl
          : globalThis.fetch;
    if (typeof fetchImpl !== "function") throw new Error("WorkBuddyPlugin needs a fetch implementation");
    const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
    const readOptions = () => resolveOptions(input, explicitOptions);
    const client = input?.client;
    const authStore = () => (input?.client?.auth?.set ? input.client.auth : client?.auth);

    const siteNow = () => siteWithOptions(baseSite, readOptions());

    /**
     * 在账号续期锁内刷新令牌：先重读存储里的最新凭据，避免多个宿主/钩子拿同一个一次性
     * refresh token 同时轮换（先到的使旧令牌失效，后到的被服务端吊销并把账号标记为需重新登录）。
     * 返回 { auth, refreshed }：refreshed 表示本次确实调用了上游。
     */
    async function renewInLock(auth) {
      return withAccountLock(auth, async (lockArg) => {
        const latest = (await freshestAuth(lockArg, auth)) ?? auth;
        const currentRefresh = refreshOf(latest);
        if (!currentRefresh) return { auth: latest, refreshed: false };
        // 别处已经用自己的令牌轮换过（存储里的 refresh 与手里的不同）：直接用新的，不再消耗令牌。
        if (refreshOf(auth) && currentRefresh !== refreshOf(auth)) return { auth: latest, refreshed: false };
        const next = await refreshTokens({ site: siteNow(), auth: latest, fetchImpl, timeoutMs: readOptions().timeoutMs });
        const merged = {
          ...latest,
          access: next.access,
          refresh: next.refresh,
          expires: next.expires,
          ...(next.refreshExpiresAt ? { refreshExpiresAt: next.refreshExpiresAt } : {}),
          ...(next.domain && !latest?.domain ? { domain: next.domain } : {}),
        };
        await persist(merged);
        return { auth: merged, refreshed: true };
      });
    }

    // 在一个 WorkBuddy 账号的续期锁内运行 fn：Magpie 的 auth.lock 会持有跨进程文件锁并保证
    // 同一插件宿主内串行；老版本 Magpie 不提供 lock，退化为进程内单飞（按 refresh token 去重）。
    const inflightRefresh = new Map();
    async function withAccountLock(auth, fn) {
      const lock = authStore()?.lock;
      if (typeof lock === "function") {
        let ran = false;
        let result;
        let outer;
        try {
          outer = await lock({ path: { id: baseSite.id } }, async (stored) => {
            ran = true;
            result = await fn(stored);
            return result;
          });
        } catch (error) {
          if (ran) throw error;
          /* 老版本 Magpie 的 lock 是桩函数（不调用 fn）：忽略并退化到进程内单飞 */
        }
        if (ran) return result !== undefined ? result : outer;
      }
      const token = refreshOf(auth);
      const running = token ? inflightRefresh.get(token) : undefined;
      if (running) return running;
      const run = Promise.resolve().then(() => fn(undefined)).finally(() => {
        if (token) inflightRefresh.delete(token);
      });
      if (token) inflightRefresh.set(token, run);
      return run;
    }

    /** 当前账号存储里的最新凭据（续期锁内读取，避免用到已被别处轮换掉的令牌）。 */
    async function freshestAuth(lockArg, auth) {
      if (lockArg && typeof lockArg === "object" && ("refresh" in lockArg || "access" in lockArg || "key" in lockArg)) return lockArg;
      try {
        const got = await input?.client?.auth?.get?.({ path: { id: baseSite.id } });
        const data = got?.data;
        if (data && typeof data === "object" && (data.access || data.refresh || data.key)) return data;
      } catch {
        /* fall through */
      }
      return auth;
    }

    async function persist(record) {
      const store = authStore();
      try {
        if (store?.set) await store.set({ path: { id: baseSite.id }, body: record });
      } catch {
        /* best effort */
      }
    }

    async function probeApiKey(key) {
      if (!key) return { ok: false, error: "请填写 WorkBuddy API Key" };
      try {
        const res = await fetchImpl(`${siteNow().endpoint}/v3/config`, {
          headers: { ...signHeaders(siteNow(), { key, access: key }), Accept: "application/json" },
          signal: AbortSignal.timeout(readOptions().timeoutMs),
          redirect: "error",
        });
        if (res.status === 401 || res.status === 403) return { ok: false, error: `WorkBuddy API Key 被拒绝（HTTP ${res.status}）` };
        return { ok: true };
      } catch {
        return { ok: true };
      }
    }

    async function probeTokens(access, uid) {
      const site = siteNow();
      const domain = defaultDomainOf(access, baseSite) || baseSite.domain;
      try {
        const res = await fetchImpl(`${site.endpoint}/billing/meter/get-user-resource-summary`, {
          method: "POST",
          headers: { ...signHeaders(site, { access, uid: uid || "", metadata: { domain } }), "Content-Type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(readOptions().timeoutMs),
          redirect: "error",
        });
        await res.text().catch(() => "");
        if (res.status === 401 || res.status === 403) return { ok: false, error: `WorkBuddy 令牌无效或已过期（HTTP ${res.status}）` };
        return { ok: true };
      } catch {
        return { ok: true };
      }
    }

    return {
      async config(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
        const site = siteNow();
        cfg.provider[baseSite.id] ??= {
          name: baseSite.name,
          npm: NPM,
          api: `${site.endpoint}/v2`,
          website: site.endpoint,
          models: fallbackCatalog(site),
        };
      },

      auth: {
        provider: baseSite.id,
        icon: ICON,
        maxConcurrency: 4,
        refreshLead: 5 * 60 * 1000,
        // WorkBuddy 的 refresh token 一次性轮换：多个 Magpie 宿主（网关、CLI、配额读取）各起一个插件宿主，
        // 若由 Magpie 后台保活自动续期，多个宿主会拿同一个 refresh token 同时调用，先到的使旧的失效，
        // 后到的被服务端拒绝并触发账号被标记“已退出登录”；同时第三方工具（如官方客户端）也持有同一个
        // refresh token 时，任何提前续期都会让对面的令牌作废。故关闭自动保活：令牌只在真正过期（或
        // 收到 401 明确失效）时才续期，且全程在 auth.lock 的账号级锁内进行；同时标记 rotating，
        // 避免 Magpie 把会话同步到其他设备后重复消耗令牌。
        keepAlive: false,
        rotating: true,

        methods: [
          {
            type: "oauth",
            label: "API Key（X-API-Key，仅模型调用）",
            prompts: [
              { type: "password", key: "apiKey", message: `${baseSite.name} API Key`, placeholder: "ck_… / pt_…（控制台 profile/keys 创建）" },
            ],
            async authorize(inputs) {
              const key = String(inputs?.apiKey ?? inputs?.key ?? "").trim();
              const check = await probeApiKey(key);
              if (!check.ok) return { type: "failed", error: check.error };
              return {
                url: "",
                opened: true,
                method: "auto",
                instructions: "正在校验 WorkBuddy API Key…",
                async callback() {
                  return readKeyAccount(key);
                },
              };
            },
          },
          {
            type: "oauth",
            label: "粘贴令牌（access token + refresh token，支持积分与签到）",
            prompts: [
              { type: "password", key: "access", message: `${baseSite.name} access token`, placeholder: "eyJ…" },
              { type: "password", key: "refresh", message: "refresh token（选填，用于自动续期）", placeholder: "refresh token" },
              { type: "text", key: "uid", message: "用户 UID（选填）", placeholder: "uid" },
            ],
            async authorize(inputs) {
              const access = String(inputs?.access ?? inputs?.accessToken ?? inputs?.token ?? "").trim();
              const refresh = String(inputs?.refresh ?? inputs?.refreshToken ?? "").trim();
              const uid = String(inputs?.uid ?? "").trim();
              if (!access) return { type: "failed", error: "请填写 access token" };
              return {
                url: "",
                opened: true,
                method: "auto",
                instructions: "正在校验 WorkBuddy 令牌…",
                async callback() {
                  const check = await probeTokens(access, uid);
                  if (!check.ok) return { type: "failed", error: check.error };
                  const exp = jwtExp(access);
                  const domain = defaultDomainOf(access, baseSite) || baseSite.domain;
                  return {
                    type: "success",
                    access,
                    refresh,
                    expires: exp ? exp * 1000 : now() + 24 * 3600_000,
                    ...(uid ? { uid, accountId: uid } : { accountId: baseSite.id }),
                    domain,
                    metadata: { uid, domain },
                  };
                },
              };
            },
          },
        ],

        async refresh(auth) {
          if (!refreshOf(auth)) return undefined;
          try {
            return await withAccountLock(auth, async (lockArg) => {
              const latest = await freshestAuth(lockArg, auth);
              const storedRefresh = refreshOf(latest);
              if (!storedRefresh) return undefined;
              // 别处已轮换过（存储里的 refresh 与调用方手里不同）：直接用新的，不再消耗令牌。
              if (refreshOf(auth) && storedRefresh !== refreshOf(auth)) {
                return {
                  access: accessOf(latest),
                  refresh: storedRefresh,
                  expires: Number(latest.expires) || 0,
                  ...(latest.refreshExpiresAt ? { refreshExpiresAt: latest.refreshExpiresAt } : {}),
                  ...(latest.domain ? { domain: latest.domain } : {}),
                };
              }
              const next = await refreshTokens({ site: siteNow(), auth: latest, fetchImpl, timeoutMs: readOptions().timeoutMs });
              const merged = {
                ...latest,
                access: next.access,
                refresh: next.refresh,
                expires: next.expires,
                ...(next.refreshExpiresAt ? { refreshExpiresAt: next.refreshExpiresAt } : {}),
                ...(next.domain && !latest?.domain ? { domain: next.domain } : {}),
              };
              // Magpie 的 auth.refresh 会把返回值自行写回 plugin-auth.json；OpenCode 等宿主需要我们
              // 自己通过 client.auth.set 保存，这里一并保存（幂等）。
              await persist(merged);
              return {
                access: merged.access,
                refresh: merged.refresh,
                expires: merged.expires,
                ...(merged.refreshExpiresAt ? { refreshExpiresAt: merged.refreshExpiresAt } : {}),
                ...(merged.domain && !latest?.domain ? { domain: merged.domain } : {}),
              };
            });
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
          const site = siteNow();
          return {
            baseURL: `${site.endpoint}/v2`,
            apiKey: accessOf(initial),
            fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { site, getAuth, fetchImpl }),
          };
        },

        async usage(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { windows: [], error: `读取 WorkBuddy 账号失败：${error?.message ?? error}`, signIn: "kept" };
          }
          if (!auth || !accessOf(auth)) return { windows: [], error: `${baseSite.name} 未登录`, signIn: "expired" };
          const result = await readUsage({ site: siteNow(), auth, fetchImpl, timeoutMs: readOptions().timeoutMs });
          if (result?.signIn === "expired" && refreshOf(auth)) {
            try {
              const renewed = await renewInLock(auth);
              auth = renewed.auth;
              return await readUsage({ site: siteNow(), auth, fetchImpl, timeoutMs: readOptions().timeoutMs });
            } catch (error) {
              return {
                windows: [],
                error: `WorkBuddy 积分读取失败：${error?.message ?? error}`,
                signIn: error?.signIn === "expired" ? "expired" : result?.signIn ?? "kept",
              };
            }
          }
          return result;
        },

        async checkin(getAuth) {
          let auth;
          try {
            auth = await getAuth();
          } catch (error) {
            return { outcome: "failed", message: `读取 WorkBuddy 账号失败：${error?.message ?? error}` };
          }
          if (!auth || !accessOf(auth)) return { outcome: "failed", message: `${baseSite.name} 未登录`, signIn: "expired" };
          const result = await checkin({ site: siteNow(), auth, fetchImpl, timeoutMs: readOptions().timeoutMs });
          if (result?.signIn === "expired" && refreshOf(auth) && !keyOf(auth)) {
            try {
              const renewed = await renewInLock(auth);
              auth = renewed.auth;
              return await checkin({ site: siteNow(), auth, fetchImpl, timeoutMs: readOptions().timeoutMs });
            } catch (error) {
              return {
                outcome: "failed",
                message: `WorkBuddy 签到失败：${error?.message ?? error}`,
                ...(error?.signIn === "expired" ? { signIn: "expired" } : {}),
              };
            }
          }
          return result;
        },
      },

      provider: {
        id: baseSite.id,
        async models(provider, context = {}) {
          const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
          const auth = context?.auth;
          const site = siteNow();
          if (!auth || !accessOf(auth)) return Object.keys(previous).length ? previous : fallbackCatalog(site);
          if (keyOf(auth) && !/^(ck_|pt_)/.test(keyOf(auth))) {
            return Object.keys(previous).length ? previous : fallbackCatalog(site);
          }
          try {
            return await fetchConfigModels({ site, auth, fetchImpl, timeoutMs: readOptions().timeoutMs, signal: context?.signal });
          } catch (error) {
            if (error?.signIn === "expired") {
              throw Object.assign(new Error(sanitizeMessage(error.message, [accessOf(auth)], 400)), { signIn: "expired" });
            }
            return Object.keys(previous).length ? previous : fallbackCatalog(site);
          }
        },
      },
    };
  };
}

export const WorkBuddyPlugin = makeWorkbuddyPlugin(SITES.workbuddy);
export const WorkBuddyAIPlugin = makeWorkbuddyPlugin(SITES["workbuddy-ai"]);

export const _workbuddy = {
  SITES,
  NPM,
  ICON,
  makeWorkbuddyPlugin,
  keyOf,
  accessOf,
  refreshOf,
  uidOf,
  jwtExp,
  signHeaders,
  chatHeaders,
  refreshTokens,
  readKeyAccount,
  buildModel,
  fallbackCatalog,
  fetchConfigModels,
  parseConfigModels,
  usageFromSummary,
  readUsage,
  checkin,
  normalizeChatBody,
  classifySignIn,
  gatewayFetch,
  sanitizeMessage,
};
