// WPS 灵犀 (Lingxi Claw) provider plugin for Magpie / OpenCode.
//
// Provider id: wps-lingxi -> model ids look like wps-lingxi/deepseek-v4.1-flash.
//   - Sign-in: browser login (captures the lingxi.wps.cn session cookie via
//     CDP) or pasted cookie (wps_sid / whole Cookie header).
//   - Models:  GET /api/aioffice/v1/sessions/plans, built-in snapshot fallback.
//   - Usage:   GET /api/public/v1/credits/balance (智点 balance + expiring
//     bonus batches).
//   - Checkin: task center daily_check_in + claimable one-time tasks.
//   - Gateway: OpenAI Chat Completions -> cowork session + credits run +
//     agent-runtime SSE, translated back to OpenAI chunks / responses.

import {
  BALANCE_PATH,
  BASE,
  DEFAULT_MODELS,
  ICON,
  ID,
  KDOCS_BASE,
  LOGIN_URL,
  NAME,
  NPM,
  PLANS_PATH,
  PROFILE_PATH,
  WEBSITE,
} from "./constants.mjs";
import {
  basicHeaders,
  extractSid,
  extractUid,
  identityOf,
  normalizeCredential,
  parseCookieInput,
  resolveCookie,
} from "./auth.mjs";
import { baseOf, collectRawOptions, normalizeBaseURL, normalizeOptions, resolveOptions, resolveTargetURL } from "./config.mjs";
import { configModels, fetchModelPlans, isChatModelId, modelOf, rateOf, variantsOf } from "./models.mjs";
import { buildUsage, creditDateLabel, fetchBalance, getTodayString, runCheckin, summarizeExpiring } from "./quota.mjs";
import {
  LingxiTranslator,
  buildAgentBody,
  createLingxiClient,
  foldFrames,
  isAuditError,
  lastUserText,
  wireModel,
} from "./gateway.mjs";
import { startBrowserLoginFlow } from "../../shared/browser.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";

const MAX_SIGNIN_ERROR = 500;
const profileCache = new Map();

export async function verifyHost(cookie, base, fetchImpl, timeoutMs = 20_000) {
  try {
    const res = await fetchImpl(`${base}${PROFILE_PATH}`, {
      headers: basicHeaders(cookie, base),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { base, ok: false, note: `HTTP ${res.status}` };
    const json = await res.json().catch(() => ({}));
    if (json?.result === "UserUnauthorized") return { base, ok: false, note: "HTTP 200 UserUnauthorized" };
    return { base, ok: true, note: `HTTP ${res.status}`, name: String(json?.data?.name ?? "").trim() };
  } catch (error) {
    return { base, ok: false, note: String(error?.message || error).slice(0, 60) };
  }
}

export async function verifyCookie(cookie, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const results = await Promise.all([BASE, KDOCS_BASE].map((base) => verifyHost(cookie, base, fetchImpl, timeoutMs)));
  const winner = results.find((item) => item.ok);
  if (winner) return { ok: true, host: winner.base, name: winner.name };
  return { ok: false, tried: results.map((item) => `${item.base} → ${item.note}`) };
}

export function WpsLingxiPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("WpsLingxiPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const browserLauncher =
    typeof explicitOptions?.browserLauncher === "function" ? explicitOptions.browserLauncher : undefined;
  let activeBrowserLogin = null;

  async function fetchProfile(cookie, base, timeoutMs) {
    const sid = extractSid(cookie);
    const hit = profileCache.get(sid);
    if (hit && now() - hit.at < 3600_000) return hit.value;
    try {
      const res = await fetchImpl(`${base}${PROFILE_PATH}`, {
        headers: basicHeaders(cookie, base),
        signal: AbortSignal.timeout(timeoutMs ?? 20_000),
      });
      if (!res.ok) return {};
      const json = await res.json().catch(() => ({}));
      const value = { id: String(json?.data?.id ?? ""), name: String(json?.data?.name ?? "").trim() };
      profileCache.set(sid, { at: now(), value });
      return value;
    } catch {
      return {};
    }
  }

  function successRecord(cred, host, name) {
    const metadata = {
      sid: cred.sid,
      ...(cred.uid ? { uid: cred.uid } : {}),
      cookie: cred.cookie,
      cookieTail: cred.tail,
      accountId: cred.accountId,
      host,
      ...(name ? { name } : {}),
    };
    return {
      type: "success",
      access: cred.sid,
      refresh: "",
      expires: now() + 360 * 24 * 3600 * 1000,
      cookie: cred.cookie,
      accountId: cred.accountId,
      metadata,
    };
  }

  async function checkinCookie(getAuth) {
    const auth = await getAuth();
    const cookie = resolveCookie(auth);
    if (!cookie) return { outcome: "failed", message: "未配置 WPS Cookie，无法签到", signIn: "expired" };
    const options = readOptions();
    const base = baseOf(auth, options);
    return runCheckin(cookie, base, { fetchImpl, timeoutMs: options.timeoutMs, now });
  }

  const plugin = {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      const defaults = configModels();
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: `${options.baseURL}/api`,
        website: WEBSITE,
        patience: 240,
        models: defaults,
      };
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const cookie = resolveCookie(context?.auth);
        if (cookie) {
          const options = readOptions();
          const base = baseOf(context.auth, options);
          const live = await fetchModelPlans(cookie, base, { fetchImpl, timeoutMs: options.timeoutMs });
          if (live.length) return Object.fromEntries(live.map((m) => [m.id, modelOf(provider, m)]));
        }
        return Object.fromEntries(DEFAULT_MODELS.map((m) => [m.id, modelOf(provider, m)]));
      },
    },

    auth: {
      provider: ID,
      icon: ICON,

      async checkin(getAuth) {
        return checkinCookie(getAuth);
      },

      async usage(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { error: `读取 WPS 账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        const cookie = resolveCookie(auth);
        if (!cookie) return { error: "未检测到有效 WPS 登录凭证", signIn: "expired" };
        const options = readOptions();
        const base = baseOf(auth, options);
        const profile = await fetchProfile(cookie, base, options.timeoutMs);
        const result = await fetchBalance(cookie, base, { fetchImpl, timeoutMs: options.timeoutMs });
        if (!result.ok) return { error: result.error, windows: [], signIn: result.signIn || "kept" };
        try {
          const usage = buildUsage(result.data, { profile, auth, nowMs: now() });
          if (profile?.name) usage.user = profile.name;
          return usage;
        } catch (error) {
          return { error: error?.message ?? String(error), windows: [], signIn: "kept" };
        }
      },

      methods: [
        {
          type: "oauth",
          label: "浏览器登录（打开 WPS 登录页）",
          async authorize(_inputs, context = {}) {
            const options = readOptions();
            if (activeBrowserLogin) activeBrowserLogin.cancel();
            const flow = startBrowserLoginFlow({
              loginUrl: LOGIN_URL,
              cookieURL: BASE,
              timeoutMs: options.browserLoginTimeoutMs,
              pollMs: options.browserPollMs,
              label: "WPS 灵犀",
              signal: context?.signal,
              ...(browserLauncher ? { browserLauncher } : {}),
              browserPath: options.browserPath,
              env: explicitOptions?.env,
              platform: explicitOptions?.platform,
              launcherOptions: {
                ...(explicitOptions?.launcherOptions ?? {}),
                envVars: ["MAGPIE_LINGXI_BROWSER", "WPS_BROWSER_PATH", "MAGPIE_BROWSER_PATH"],
                profilePrefix: "magpie-wps-lingxi-login-",
                guidance:
                  "请安装 Chrome / Edge / Chromium / Brave，或通过 MAGPIE_LINGXI_BROWSER / browser_path 指定浏览器，也可以改用「粘贴 Cookie 登录」。",
              },
              validate: async ({ cookieHeader }) => {
                const cred = parseCookieInput(cookieHeader);
                if (!cred) return { type: "failed", error: "等待登录完成（尚未检测到 wps_sid Cookie）。" };
                const normalized = normalizeCredential(cred.sid + (cred.uid ? `; uid=${cred.uid}` : "") + (cred.region ? `; copilot_server_branch=${cred.region}` : ""));
                if (normalized.error) return { type: "failed", error: normalized.error };
                const check = await verifyCookie(normalized.cookie, { fetchImpl, timeoutMs: options.timeoutMs });
                if (!check.ok) return { type: "failed", error: `等待登录完成（Cookie 尚未通过校验${check.tried?.length ? `：${check.tried.join("；")}` : ""}）。` };
                return { type: "success", account: { cred: normalized, host: check.host, name: check.name } };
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
              instructions: "已在浏览器打开 WPS 灵犀登录页。请登录 WPS 账号；插件会自动捕获 wps_sid Cookie，成功后关闭浏览器窗口。",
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
                  return successRecord(result.account.cred, result.account.host, result.account.name);
                } catch (error) {
                  if (canceled || signal?.aborted || error?.name === "AbortError") {
                    return { type: "failed", error: "登录已取消。" };
                  }
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
                } finally {
                  signal?.removeEventListener?.("abort", cancel);
                }
              },
            };
          },
        },
        {
          type: "oauth",
          label: "粘贴 Cookie 登录（wps_sid）",
          prompts: [
            {
              type: "text",
              key: "cookie",
              message: "WPS 的 wps_sid（也可粘整段 Cookie：wps_sid=…; uid=…）",
              placeholder: "wps_sid=…; uid=…",
              validate: (value) => normalizeCredential(value)?.error,
            },
          ],
          async authorize(inputs) {
            const raw = String(inputs?.cookie ?? inputs?.key ?? "");
            const cred = normalizeCredential(raw);
            if (cred?.error) throw new Error(cred.error);
            const options = readOptions();
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在校验 WPS Cookie…",
              async callback() {
                const check = await verifyCookie(cred.cookie, { fetchImpl, timeoutMs: options.timeoutMs });
                if (!check.ok) {
                  const detail = check.tried?.length ? `（${check.tried.join("；")}）` : "";
                  return { type: "failed", error: `Cookie 无效或已过期${detail}` };
                }
                return successRecord(cred, check.host, check.name);
              },
            };
          },
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        const cookie = resolveCookie(initial);
        if (!cookie) return {};
        const options = readOptions();
        const base = baseOf(initial, options);
        const client = createLingxiClient({ getAuth, readOptions, fetchImpl, now });
        return {
          baseURL: `${base}/api`,
          apiKey: "cookie",
          fetch: (fetchInput, init) => client.fetch(fetchInput, init),
        };
      },
    },
  };
  return plugin;
}

export const _wpsLingxi = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  KDOCS_BASE,
  WEBSITE,
  LOGIN_URL,
  DEFAULT_MODELS,
  parseCookieInput,
  extractSid,
  extractUid,
  identityOf,
  normalizeCredential,
  resolveCookie,
  basicHeaders,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseOf,
  resolveTargetURL,
  isChatModelId,
  variantsOf,
  rateOf,
  configModels,
  modelOf,
  fetchModelPlans,
  toIso: (value) => {
    const text = String(value ?? "").trim();
    if (!text) return "";
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? `${text.replace(" ", "T")}+08:00` : text;
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
  },
  creditDateLabel,
  getTodayString,
  summarizeExpiring,
  buildUsage,
  fetchBalance,
  runCheckin,
  wireModel,
  lastUserText,
  buildAgentBody,
  LingxiTranslator,
  foldFrames,
  isAuditError,
  createLingxiClient,
  verifyCookie,
  verifyHost,
  isObject,
};
