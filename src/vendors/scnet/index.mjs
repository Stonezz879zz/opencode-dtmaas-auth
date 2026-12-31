// SCNet (超算互联网) provider plugin for Magpie / OpenCode.
//
// Provider id: scnet -> model ids look like scnet/SCNet-Max.
//   - Sign-in: phone + SMS code, account + password (renewable), pasted web
//     Cookie, browser login (captures www.scnet.cn Cookie via CDP), or a
//     model-service API Key. Web sessions are exchanged for an activity
//     API Key (sk-...) used for inference, and renewed silently.
//   - Models:  gateway GET /models merged with built-in metadata.
//   - Usage:   free-credit packs per model (remaining / total / expiry).
//   - Checkin: daily benefits (daily-token activities + fixed coupons).
//   - Gateway: OpenAI-compatible Chat Completions passthrough; 402/quota ->
//     429 insufficient_quota so multi-account failover rotates.

import {
  ACX_PATH,
  BASE,
  DEFAULT_MODEL_ID,
  ICON,
  ID,
  KEY_TTL_MS,
  NPM,
  NAME,
  USER_AGENT,
  WEBSITE,
  WWW,
} from "./constants.mjs";
import {
  activityApiKey,
  cookiesOf,
  credentialsOf,
  currentUser,
  expiryOf,
  jwtOf,
  keyOf,
  loginByPasswordAccount,
  loginBySmsCode,
  renewSession,
  rsaEncryptPassword,
  sendSmsCode,
} from "./auth.mjs";
import { isSessionError, normalizeCookies } from "./http.mjs";
import { isObject } from "../../shared/util.mjs";
import {
  baseURLOf,
  collectRawOptions,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import {
  BUILTIN_MODELS,
  builtinCatalog,
  catalogFromIds,
  fetchGatewayModelIds,
  freeIdsFromCredits,
} from "./models.mjs";
import {
  buildUsage,
  fetchCreditStatistics,
  humanTokens,
  parseClaimedStatus,
  parsePlatformTimestamp,
} from "./quota.mjs";
import { claimActivityOnce, claimDaily, couponCodeOf, fetchPublishedActivities, isDailyTokenActivity, redeemFixedCoupons } from "./benefits.mjs";
import {
  classifySignIn,
  createScnetFetch,
  isQuotaFailure,
  mapGatewayBody,
  requestHeaders,
  stripModelPrefix,
} from "./gateway.mjs";
import { startBrowserLoginFlow } from "../../shared/browser.mjs";
import { requestSignal, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const USAGE_SUCCESS_TTL_MS = 60_000;
const USAGE_FAILURE_TTL_MS = 15_000;
const CHECKIN_COOLDOWN_MS = 30 * 60 * 1000;

function maskPhone(phone) {
  const text = String(phone ?? "").replace(/\D/g, "");
  if (text.length < 7) return "";
  return `${text.slice(0, 3)}****${text.slice(-4)}`;
}

function beijingDay(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export async function ScnetPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("ScnetPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;
  const usageCache = new Map();
  const checkinMemo = new Map();
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf: keyOf,
    refreshOf: (auth) => cookiesOf(auth)?.Token || jwtOf(auth) || keyOf(auth),
  });

  async function persistAuth(record) {
    await renewer.persist(record);
  }

  function successRecord({ key, cookies, jwt, uid, metadata, accountId }) {
    const validCookies = normalizeCookies(cookies) ?? normalizeCookies(metadata?.cookies);
    const validJwt = String(jwt ?? "").trim();
    return {
      type: "success",
      access: key,
      refresh: "",
      expires: validJwt ? expiryOf(validJwt) : now() + KEY_TTL_MS,
      accountId: String(accountId || uid || "scnet"),
      uid: String(uid || ""),
      ...(validCookies ? { cookies: validCookies } : {}),
      ...(validJwt ? { jwt: validJwt } : {}),
      metadata: metadata ?? {},
    };
  }

  async function finishWebLogin(session, metadata, accountId) {
    const ensured = await activityApiKey(session.cookies, { fetchImpl });
    const cookies = normalizeCookies(ensured.cookies) ?? normalizeCookies(session.cookies);
    return successRecord({
      key: ensured.key,
      cookies,
      jwt: ensured.jwt || session.jwt,
      uid: session.uid,
      metadata: { ...metadata, ...(cookies ? { cookies } : {}) },
      accountId,
    });
  }

  async function renewSessionRecord(auth) {
    const out = await renewer.renew(
      auth,
      async (latest) => {
        const renewed = await renewSession(
          { cookies: cookiesOf(latest), jwt: jwtOf(latest), credentials: credentialsOf(latest) },
          { fetchImpl },
        );
        const ensured = await activityApiKey(renewed.cookies, { fetchImpl, jwt: renewed.jwt });
        const nextCookies = normalizeCookies(ensured.cookies) ?? normalizeCookies(renewed.cookies);
        const nextJwt = ensured.jwt || renewed.jwt;
        return {
          access: ensured.key,
          cookies: nextCookies,
          jwt: nextJwt,
          expires: expiryOf(nextJwt),
          metadata: { ...(latest?.metadata ?? {}), cookies: nextCookies },
        };
      },
      (latest, next) => ({ ...latest, ...next }),
    );
    return out.auth;
  }

  async function renewCookies(auth) {
    const cookies = cookiesOf(auth);
    const jwt = jwtOf(auth);
    if (!cookies?.Token && !jwt) return null;
    try {
      const next = await renewSessionRecord(auth);
      return { auth: next, cookies: cookiesOf(next), jwt: jwtOf(next) };
    } catch {
      return null;
    }
  }

  async function validateCookieString(cookieInput) {
    const cookies = normalizeCookies(cookieInput);
    if (!cookies) return { ok: false, error: "未识别到有效 Cookie（需包含 Token 或 jsessionid）" };
    try {
      const info = await currentUser(cookies, { fetchImpl, jwt: cookies.Token });
      return { ok: true, info, cookies };
    } catch (error) {
      return { ok: false, error: `Cookie 无效或已过期：${error?.message ?? error}` };
    }
  }

  const methods = [
    {
      type: "oauth",
      label: "手机号 + 短信验证码",
      prompts: [
        {
          type: "text",
          key: "phone",
          message: "手机号（中国大陆 11 位）",
          placeholder: "13800000000",
          validate: (value) => (/^1\d{10}$/.test(String(value ?? "").replace(/[^\d]/g, "")) ? undefined : "请填写 11 位手机号"),
        },
      ],
      async authorize(inputs) {
        const phone = String(inputs?.phone ?? "").replace(/[^\d]/g, "");
        if (!/^1\d{10}$/.test(phone)) return { type: "failed", error: "请填写 11 位手机号" };
        let sent;
        try {
          sent = await sendSmsCode(phone, { fetchImpl });
        } catch (error) {
          return { type: "failed", error: String(error?.message ?? error) };
        }
        return {
          url: "",
          method: "code",
          instructions: `验证码已发送至 ${phone.slice(0, 3)}****${phone.slice(-4)}，输入 6 位数字完成登录。短信登录不能静默续期，长期使用建议选择「账号 + 密码」。`,
          async callback(code) {
            const value = String(typeof code === "string" ? code : (code?.code ?? code?.value ?? "")).trim();
            if (!/^\d{6}$/.test(value)) return { type: "failed", error: "验证码是 6 位数字" };
            try {
              const session = await loginBySmsCode(value, sent.cookie, { fetchImpl });
              return await finishWebLogin(session, { phone, cookies: session.cookies }, phone);
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error) };
            }
          },
        };
      },
    },
    {
      type: "oauth",
      label: "账号 + 密码（可自动续期）",
      prompts: [
        { type: "text", key: "username", message: "超算互联网登录名", placeholder: "登录名或手机号" },
        { type: "password", key: "password", message: "密码", placeholder: "登录密码" },
      ],
      async authorize(inputs) {
        const username = String(inputs?.username ?? "").trim();
        const password = String(inputs?.password ?? "");
        if (!username || !password) return { type: "failed", error: "账号和密码都要填" };
        return {
          url: "",
          opened: true,
          method: "auto",
          instructions: "正在登录超算互联网并换取模型服务 Key…",
          async callback() {
            try {
              const session = await loginByPasswordAccount(username, password, { fetchImpl });
              return await finishWebLogin(
                session,
                { username, passwordCipher: session.passwordCipher, cookies: session.cookies },
                username,
              );
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error) };
            }
          },
        };
      },
    },
    {
      type: "oauth",
      label: "网页 Cookie 登录",
      async authorize() {
        return {
          url: `${WWW}/ui/console/index.html#/llm/free-credit`,
          opened: true,
          method: "code",
          instructions: [
            "在打开的 SCNet 控制台完成登录，然后复制 Cookie：",
            "1. 按 F12 打开开发者工具，切换到「网络（Network）」；",
            "2. 刷新页面，点击任意发往 www.scnet.cn 的请求；",
            "3. 在请求头里找到 Cookie，复制整行值（需包含 Token 或 jsessionid）粘贴到下方。",
          ].join("\n"),
          async callback(raw) {
            const input = typeof raw === "string" ? raw : (raw?.code ?? raw?.value ?? "");
            const check = await validateCookieString(input);
            if (!check.ok) return { type: "failed", error: check.error };
            try {
              const { info, cookies } = check;
              const session = { jwt: info.jwt || cookies.Token || "", cookies: info.cookies ?? cookies, uid: info.user.id };
              const phone = maskPhone(info.user.mobilephoneNum);
              return await finishWebLogin(
                session,
                { userName: info.user.userName, phone, cookies: session.cookies },
                phone || info.user.userName || info.user.id,
              );
            } catch (error) {
              return { type: "failed", error: `Cookie 无效或已过期：${error?.message ?? error}` };
            }
          },
        };
      },
    },
    {
      type: "oauth",
      label: "浏览器登录（自动捕获 Cookie）",
      async authorize(_inputs, context = {}) {
        const options = readOptions();
        if (activeBrowserLogin) activeBrowserLogin.cancel();
        const flow = startBrowserLoginFlow({
          loginUrl: `${WWW}/ui/console/index.html`,
          cookieURL: WWW,
          timeoutMs: options.browserLoginTimeoutMs,
          pollMs: options.browserPollMs,
          label: "SCNet",
          signal: context?.signal,
          ...(browserLauncher ? { browserLauncher } : {}),
          browserPath: options.browserPath,
          env: explicitOptions?.env,
          platform: explicitOptions?.platform,
          launcherOptions: {
            ...(explicitOptions?.launcherOptions ?? {}),
            envVars: ["SCNET_BROWSER_PATH", "SCNET_BROWSER", "MAGPIE_BROWSER_PATH"],
            profilePrefix: "magpie-scnet-login-",
            guidance:
              "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path / SCNET_BROWSER_PATH 指定浏览器，也可以改用「账号 + 密码」或「网页 Cookie 登录」。",
          },
          validate: async ({ cookieHeader }) => {
            const check = await validateCookieString(cookieHeader);
            if (!check.ok) return { type: "failed", error: check.error };
            const { info, cookies } = check;
            const session = { jwt: info.jwt || cookies.Token || "", cookies: info.cookies ?? cookies, uid: info.user.id };
            const phone = maskPhone(info.user.mobilephoneNum);
            const record = await finishWebLogin(
              session,
              { userName: info.user.userName, phone, cookies: session.cookies },
              phone || info.user.userName || info.user.id,
            );
            return { type: "success", record };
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
          instructions: "已在浏览器打开超算互联网控制台。请登录；插件会自动捕获会话 Cookie 并换取模型服务 Key，成功后关闭浏览器窗口。",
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
              return result.record;
            } catch (error) {
              if (canceled || signal?.aborted || error?.name === "AbortError") {
                return { type: "failed", error: "登录已取消。" };
              }
              return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], 500) };
            } finally {
              signal?.removeEventListener?.("abort", cancel);
            }
          },
        };
      },
    },
    {
      type: "api",
      label: "模型服务 API Key",
      placeholder: "sk-…",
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
        api: options.baseURL,
        website: WEBSITE,
        models: builtinCatalog({ baseURL: options.baseURL }),
      };
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = isObject(provider?.models) ? provider.models : {};
        const auth = context?.auth;
        const options = readOptions();
        let baseURL;
        try {
          baseURL = baseURLOf(auth, options);
        } catch {
          baseURL = options.baseURL;
        }
        let key = keyOf(auth);
        if (!key && cookiesOf(auth)) {
          try {
            const ensured = await activityApiKey(cookiesOf(auth), { fetchImpl, jwt: jwtOf(auth) });
            key = ensured.key;
          } catch {
            key = "";
          }
        }
        let freeIds = new Set();
        if (cookiesOf(auth)) {
          try {
            const credits = await fetchCreditStatistics(cookiesOf(auth), { fetchImpl });
            if (credits.ok) freeIds = freeIdsFromCredits(credits.credits);
          } catch {
            /* quota failure must not block the model list */
          }
        }
        const live = key
          ? await fetchGatewayModelIds({ apiKey: key, baseURL, fetchImpl, timeoutMs: options.timeoutMs, signal: context?.signal })
          : { ok: false };
        if (live.ok) return catalogFromIds(live.ids, { baseURL, freeIds });
        if (Object.keys(previous).length) return previous;
        return catalogFromIds(null, { baseURL, freeIds });
      },
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,
      refreshLead: 5 * 60_000,
      keepAlive: false,
      rotating: true,
      methods,

      async refresh(auth) {
        if (!cookiesOf(auth)?.Token && !jwtOf(auth)) return undefined;
        const next = await renewSessionRecord(auth);
        return {
          access: keyOf(next),
          cookies: cookiesOf(next),
          jwt: jwtOf(next),
          expires: next.expires,
          metadata: next.metadata,
        };
      },

      async loader(getAuth) {
        const initial = await getAuth();
        let key = keyOf(initial);
        const cookies = cookiesOf(initial);
        if (!key && cookies) {
          try {
            const ensured = await activityApiKey(cookies, { fetchImpl, jwt: jwtOf(initial) });
            key = ensured.key;
            const nextCookies = normalizeCookies(ensured.cookies) ?? cookies;
            const nextJwt = ensured.jwt || jwtOf(initial);
            await persistAuth({
              ...initial,
              access: key,
              cookies: nextCookies,
              ...(nextJwt ? { jwt: nextJwt } : {}),
              expires: expiryOf(nextJwt),
              metadata: { ...(initial?.metadata ?? {}), cookies: nextCookies },
            });
          } catch {
            return {};
          }
        }
        if (!key) return {};
        const options = readOptions();
        let baseURL;
        try {
          baseURL = baseURLOf(initial, options);
        } catch {
          baseURL = options.baseURL;
        }
        return {
          baseURL,
          apiKey: key,
          fetch: createScnetFetch({ getAuth, readOptions, fetchImpl }),
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取登录态失败：${error?.message ?? error}`, signIn: "kept" };
        }
        let cookies = cookiesOf(auth);
        if (!cookies) {
          return {
            windows: [],
            error: "纯 API Key 账号看不到额度明细；用账号密码、短信或浏览器 Cookie 登录后可查看免费额度。",
            signIn: "kept",
          };
        }
        const cacheKey = `${keyOf(auth)}|${cookies.Token ?? cookies.jsessionid ?? ""}`;
        const hit = usageCache.get(cacheKey);
        if (hit && now() < hit.until) return hit.value;
        const store = (value, ttl) => {
          usageCache.set(cacheKey, { until: now() + ttl, value });
          if (usageCache.size > 64) usageCache.delete(usageCache.keys().next().value);
          return value;
        };
        let result = await fetchCreditStatistics(cookies, { fetchImpl, signal: usageOptions?.signal });
        if (!result.ok && result.reason === "expired") {
          const renewed = await renewCookies(auth);
          if (renewed) {
            auth = renewed.auth;
            cookies = renewed.cookies;
            result = await fetchCreditStatistics(cookies, { fetchImpl, signal: usageOptions?.signal });
          }
        }
        if (!result.ok) {
          if (result.reason === "expired") {
            return store({ windows: [], error: "超算互联网登录已过期，请重新登录", signIn: "expired" }, USAGE_FAILURE_TTL_MS);
          }
          return store({ windows: [], error: `读取额度失败：${result.error}`, signIn: "kept" }, USAGE_FAILURE_TTL_MS);
        }
        const usage = buildUsage(result.credits);
        if (!usage.windows.length) {
          return store({ windows: [], error: "账号下没有生效中的免费额度", signIn: "kept" }, USAGE_FAILURE_TTL_MS);
        }
        return store({ plan: "SCNet", ...usage, signIn: "kept" }, USAGE_SUCCESS_TTL_MS);
      },

      async checkin(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { outcome: "failed", message: `读取登录态失败：${error?.message ?? error}` };
        }
        let cookies = cookiesOf(auth);
        if (!cookies) {
          return { outcome: "ineligible", message: "福利领取需要网页会话（账号密码、短信或浏览器登录）" };
        }
        const accountKey = auth?.accountId || auth?.uid || keyOf(auth);
        const memoKey = `${accountKey}|${beijingDay(now())}`;
        const memo = checkinMemo.get(memoKey);
        if (memo && now() - memo.at < CHECKIN_COOLDOWN_MS) return memo.result;
        let result = await claimDaily(cookies, { fetchImpl, serial: readOptions().serial });
        if (result.outcome === "failed" && /过期|未登录|401/.test(String(result.message ?? ""))) {
          const renewed = await renewCookies(auth);
          if (renewed) result = await claimDaily(renewed.cookies, { fetchImpl, serial: readOptions().serial });
        }
        checkinMemo.set(memoKey, { at: now(), result });
        if (checkinMemo.size > 64) checkinMemo.delete(checkinMemo.keys().next().value);
        return result;
      },
    },
  };
}

export const _scnet = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  WWW,
  WEBSITE,
  USER_AGENT,
  DEFAULT_MODEL_ID,
  BUILTIN_MODELS,
  keyOf,
  cookiesOf,
  jwtOf,
  expiryOf,
  isSessionError,
  normalizeCookies,
  activityApiKey,
  currentUser,
  loginByPasswordAccount,
  loginBySmsCode,
  sendSmsCode,
  renewSession,
  fetchCreditStatistics,
  buildUsage,
  humanTokens,
  catalogFromIds,
  fetchGatewayModelIds,
  freeIdsFromCredits,
  fetchPublishedActivities,
  isDailyTokenActivity,
  claimActivityOnce,
  redeemFixedCoupons,
  couponCodeOf,
  claimDaily,
  parseClaimedStatus,
  parsePlatformTimestamp,
  classifySignIn,
  createScnetFetch,
  requestHeaders,
  stripModelPrefix,
  mapGatewayBody,
  isQuotaFailure,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  resolveTargetURL,
  beijingDay,
};
