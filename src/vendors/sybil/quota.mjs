// Sybil account quota / credits / usage reading.
//
// Sybil inference is OpenAI-compatible, but account data lives on sybil.com
// behind the Hub session cookie (captured by the browser login flow):
//   GET /api/account/me           -> { id, email, credits, unbilled, canInfer, ... }
//   GET /api/account/subscription -> { status, plan, interval, priceKeys,
//                                      allowance: { totalCredits, remainingCredits,
//                                      resetsAt, weekCapCredits, weekRemainingCredits,
//                                      weekResetsAt }, paygOverflow, ... }
//   GET /api/platform/account/usage?days=30&tz=UTC
//                                 -> { totals, rankings, series, accountingMode, ... }
//
// Credits are integer micro-dollars: 1 credit = $0.00000001 (CREDIT_USD = 1e-8),
// so 100,000,000 credits = $1.00. The Hub APIs require Origin/Referer headers
// from https://sybil.com in addition to the session cookie.

import { FREE_PREVIEW_END, ORIGIN, USER_AGENT } from "./constants.mjs";
import { consoleCookieOf, keyOf } from "./auth.mjs";
import { consoleOriginOf } from "./config.mjs";
import { isObject, sanitizeMessage, toNumber } from "./http.mjs";

export const CREDIT_USD = 1e-8;
export const WINDOW_NAME = "Credits 余额";
export const USAGE_DAYS = 30;

export function creditsToUsd(credits) {
  const value = toNumber(credits);
  return value === undefined ? undefined : value * CREDIT_USD;
}

export function formatUsd(value) {
  const number = toNumber(value);
  if (number === undefined) return "";
  if (number === 0) return "$0.00";
  if (number > 0 && number < 0.01) return "<$0.01";
  const negative = number < 0;
  const fixed = Math.abs(number).toFixed(2);
  const [whole, fraction] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${grouped}.${fraction}`;
}

export function formatTokens(value) {
  const number = toNumber(value);
  return number === undefined ? "" : Math.trunc(number).toLocaleString("en-US");
}

export function formatCredits(value) {
  const number = toNumber(value);
  if (number === undefined) return "";
  return Number.isInteger(number) ? number.toLocaleString("en-US") : String(number);
}

function isoOf(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString();
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "";
    if (/^\d+(\.\d+)?$/.test(text)) return isoOf(Number(text));
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString();
  }
  return "";
}

export function parseAccountMe(payload) {
  const data = isObject(payload?.account)
    ? payload.account
    : isObject(payload?.data)
      ? payload.data
      : isObject(payload)
        ? payload
        : {};
  const id = data.id === undefined || data.id === null ? "" : String(data.id).trim();
  return {
    id,
    email: typeof data.email === "string" ? data.email.trim() : "",
    role: typeof data.role === "string" ? data.role.trim() : "",
    credits: toNumber(data.credits),
    unbilled: typeof data.unbilled === "boolean" ? data.unbilled : undefined,
    canInfer: typeof data.canInfer === "boolean" ? data.canInfer : undefined,
    planRequests: toNumber(data.planRequests),
  };
}

const PLAN_LABELS = Object.freeze({
  starter: "Starter",
  pro: "Pro",
  max: "Max",
});

export function planLabelOf(planId) {
  const id = typeof planId === "string" ? planId.trim().toLowerCase() : "";
  return PLAN_LABELS[id] ?? "";
}

export function parseSubscription(payload) {
  const data = isObject(payload?.subscription)
    ? payload.subscription
    : isObject(payload?.data)
      ? payload.data
      : isObject(payload)
        ? payload
        : {};
  const allowanceSource = isObject(data.allowance) ? data.allowance : data;
  const planId = typeof data.plan === "string" ? data.plan.trim().toLowerCase() : "";
  const status = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const subscribed = Boolean(status && status !== "none" && planId);
  return {
    status,
    subscribed,
    planId,
    plan: planLabelOf(planId),
    interval: typeof data.interval === "string" ? data.interval.trim() : "",
    priceKeys: Array.isArray(data.priceKeys) ? data.priceKeys.map((key) => String(key)) : [],
    paygOverflow: data.paygOverflow === true,
    currentPeriodEnd: isoOf(data.currentPeriodEnd),
    allowance: {
      totalCredits: toNumber(allowanceSource.totalCredits),
      remainingCredits: toNumber(allowanceSource.remainingCredits),
      resetsAt: isoOf(allowanceSource.resetsAt),
      weekCapCredits: toNumber(allowanceSource.weekCapCredits),
      weekRemainingCredits: toNumber(allowanceSource.weekRemainingCredits),
      weekResetsAt: isoOf(allowanceSource.weekResetsAt),
    },
  };
}

export function parseUsageTotals(payload) {
  const data = isObject(payload?.data) ? payload.data : isObject(payload) ? payload : {};
  const totals = isObject(data.totals) ? data.totals : null;
  const rankings = Array.isArray(data.rankings) ? data.rankings : [];
  const series = Array.isArray(data.series) ? data.series : [];
  const sum = (list, key) =>
    list.reduce((acc, item) => {
      const value = toNumber(item?.[key]);
      return acc + (value ?? 0);
    }, 0);
  const pick = (key) => (totals && totals[key] !== undefined && totals[key] !== null ? toNumber(totals[key]) : undefined);
  const hasRankings = rankings.length > 0;
  const hasSeries = series.length > 0;

  const requests = pick("requests") ?? (hasRankings ? sum(rankings, "requests") : undefined);
  const inputTokens = pick("inputTokens") ?? (hasRankings ? sum(rankings, "inputTokens") : undefined);
  const outputTokens = pick("outputTokens") ?? (hasRankings ? sum(rankings, "outputTokens") : undefined);
  const credits = pick("credits") ?? (hasSeries ? sum(series, "credits") : undefined);
  const succeeded = pick("succeeded");
  const failed = pick("failed");
  const canceled = pick("canceled");
  const available =
    requests !== undefined || inputTokens !== undefined || outputTokens !== undefined || credits !== undefined;

  return {
    available,
    requests,
    succeeded,
    failed,
    canceled,
    inputTokens,
    outputTokens,
    totalTokens:
      inputTokens !== undefined || outputTokens !== undefined ? (inputTokens ?? 0) + (outputTokens ?? 0) : undefined,
    credits,
    ttftP50Ms: pick("ttftP50Ms"),
    tokensPerSecond: pick("tokensPerSecond"),
    accountingMode: typeof data.accountingMode === "string" ? data.accountingMode.trim() : "",
    asOf: isoOf(data.asOf),
    through: isoOf(data.through),
  };
}

export function freePreviewWindow() {
  return {
    name: "免费预览期",
    aside: true,
    display: `预览期推理免费至 ${FREE_PREVIEW_END}，不扣套餐额度与 Credits；${FREE_PREVIEW_END} 起按模型单价计费。`,
  };
}

export function noCookieWindow() {
  return {
    name: "Sybil 额度",
    aside: true,
    display:
      `未保存 Sybil 控制台会话 Cookie，无法读取套餐额度与 Credits 余额；当前推理免费至 ${FREE_PREVIEW_END}。` +
      "请重新登录并选择「浏览器登录（自动获取 Cookie）+ 手动 API Key」以显示额度。",
  };
}

export function planOf(subscription) {
  if (!subscription || !subscription.subscribed) return "Free";
  return planLabelOf(subscription.planId) || planLabelOf(subscription.plan) || subscription.plan || "Subscription";
}

function allowanceWindow({ name, totalCredits, remainingCredits, resetsAt, unbilled }) {
  const total = toNumber(totalCredits);
  const remaining = toNumber(remainingCredits);
  if (total === undefined || total <= 0 || remaining === undefined) return null;
  const safeRemaining = Math.max(0, remaining);
  const usedCredits = Math.max(0, total - safeRemaining);
  const remainingUsd = safeRemaining * CREDIT_USD;
  const totalUsd = total * CREDIT_USD;
  const window = {
    name,
    unit: "usd",
    limit: totalUsd,
    amount: usedCredits * CREDIT_USD,
    used: (usedCredits / total) * 100,
    balance: remainingUsd,
    balanceText: formatUsd(remainingUsd),
    display: `${name.replace("额度", "剩余")} ${formatUsd(remainingUsd)} / ${formatUsd(totalUsd)}${unbilled ? "（预览期未计费）" : ""}`,
  };
  if (resetsAt) window.resetsAt = resetsAt;
  return window;
}

/** Pure mapping used by readUsage and tests. */
export function windowsFromData({ account = null, subscription = null, usage = null } = {}) {
  const windows = [];
  const plan = planOf(subscription);
  const unbilled = account?.unbilled === true || usage?.accountingMode === "unbilled";
  const allowance = subscription?.allowance ?? {};

  const monthly = allowanceWindow({
    name: "本月套餐额度",
    totalCredits: allowance.totalCredits,
    remainingCredits: allowance.remainingCredits,
    resetsAt: allowance.resetsAt,
    unbilled,
  });
  if (monthly) windows.push(monthly);

  const weekly = allowanceWindow({
    name: "本周套餐额度",
    totalCredits: allowance.weekCapCredits,
    remainingCredits: allowance.weekRemainingCredits,
    resetsAt: allowance.weekResetsAt,
    unbilled,
  });
  if (weekly) windows.push(weekly);

  const credits = toNumber(account?.credits);
  if (credits !== undefined) {
    const usd = credits * CREDIT_USD;
    windows.push({
      name: WINDOW_NAME,
      unit: "usd",
      aside: true,
      balance: usd,
      balanceText: formatUsd(usd),
      display: `Credits 余额 ${formatUsd(usd)}（${formatCredits(credits)} credits，1 credit = $0.00000001）`,
    });
  }

  if (usage?.available) {
    const parts = [];
    if (usage.requests !== undefined) parts.push(`请求 ${formatTokens(usage.requests)} 次`);
    if (usage.succeeded !== undefined || usage.failed !== undefined || usage.canceled !== undefined) {
      const detail = [];
      if (usage.succeeded !== undefined) detail.push(`成功 ${formatTokens(usage.succeeded)}`);
      if (usage.failed !== undefined) detail.push(`失败 ${formatTokens(usage.failed)}`);
      if (usage.canceled !== undefined) detail.push(`取消 ${formatTokens(usage.canceled)}`);
      if (detail.length) parts.push(detail.join(" / "));
    }
    if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
      parts.push(`输入 ${formatTokens(usage.inputTokens ?? 0)} / 输出 ${formatTokens(usage.outputTokens ?? 0)} tokens`);
    }
    if (usage.accountingMode === "unbilled") parts.push("预览期未计费");
    else if (usage.credits !== undefined) parts.push(`花费 ${formatUsd(usage.credits * CREDIT_USD)}`);
    if (parts.length) windows.push({ name: `近 ${USAGE_DAYS} 天用量`, aside: true, display: parts.join(" · ") });
  }

  if (unbilled) windows.push(freePreviewWindow());

  if (!windows.length) {
    windows.push({
      name: "Sybil 额度",
      aside: true,
      display: "账号未返回套餐额度或 Credits 余额，请打开 https://sybil.com/billing 查看。",
    });
  }
  return { plan, windows };
}

function hubError(message, kind, { status = 0, cause } = {}) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  error.kind = kind;
  error.status = status;
  return error;
}

function abortError(cause) {
  const error = hubError("额度读取已取消。", "abort", { cause });
  error.name = "AbortError";
  return error;
}

/**
 * GET {origin}/api/... with the Hub session cookie and the Origin/Referer
 * headers the Hub checks. 401 -> kind "auth"; 403 -> kind "forbidden".
 */
export async function fetchHubJson(
  pathname,
  { origin = ORIGIN, cookie, fetchImpl = globalThis.fetch, timeoutMs = 20_000, signal, secrets = [] } = {},
) {
  const base = String(origin || ORIGIN).replace(/\/+$/, "");
  const url = `${base}${pathname}`;
  if (typeof fetchImpl !== "function") throw hubError("缺少 fetch 实现", "config");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener?.("abort", onAbort, { once: true });
  const combined = signal ? AbortSignal.any?.([signal, controller.signal]) ?? controller.signal : controller.signal;

  let response;
  let text = "";
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        cookie: String(cookie ?? ""),
        origin: base,
        referer: `${base}/keys`,
        "user-agent": USER_AGENT,
      },
      signal: combined,
      redirect: "error",
    });
    text = await response.text().catch(() => "");
  } catch (error) {
    if (signal?.aborted) throw abortError(error);
    if (error?.name === "AbortError" || combined?.aborted) {
      throw hubError("Sybil 控制台请求超时", "timeout", { cause: error });
    }
    throw hubError(`无法连接 Sybil 控制台：${sanitizeMessage(error?.message ?? error, secrets)}`, "network", {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }

  if (response.status === 401 || response.status === 403) {
    const detail = sanitizeMessage(text.slice(0, 200), secrets);
    throw hubError(
      `Sybil 控制台鉴权失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`,
      response.status === 401 ? "auth" : "forbidden",
      { status: response.status },
    );
  }
  if (!response.ok) {
    const detail = sanitizeMessage(text.slice(0, 200), secrets);
    throw hubError(
      `Sybil 控制台请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`,
      "upstream",
      { status: response.status },
    );
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw hubError("Sybil 控制台响应不是合法 JSON", "format", { status: response.status });
  }
}

export async function fetchAccountMe(options = {}) {
  return parseAccountMe(await fetchHubJson("/api/account/me", options));
}

export async function fetchSubscription(options = {}) {
  return parseSubscription(await fetchHubJson("/api/account/subscription", options));
}

export async function fetchUsage(options = {}) {
  return parseUsageTotals(
    await fetchHubJson(`/api/platform/account/usage?days=${USAGE_DAYS}&tz=UTC`, options),
  );
}

export function usageError(message, { secrets = [], signIn = "kept" } = {}) {
  return { windows: [], error: sanitizeMessage(message, secrets, 500), signIn };
}

/**
 * auth.usage hook implementation.
 *
 * Without a captured Hub cookie we only show the free-preview notice (no
 * network call). With a cookie we read account/me, subscription and the last
 * 30 days of usage in parallel; a failed optional endpoint keeps the rest.
 */
export async function readUsage(
  getAuth,
  { fetchImpl, readOptions, now = () => Date.now(), signal } = {},
) {
  let auth;
  try {
    auth = await getAuth();
  } catch (error) {
    return usageError(`读取 Sybil 账号失败：${error?.message ?? error}`);
  }
  const apiKey = keyOf(auth);
  if (!auth || auth.type !== "api" || !apiKey) return usageError("未登录 Sybil，请先添加 API Key。");

  const options = readOptions();
  const cookie = consoleCookieOf(auth);
  if (!cookie) {
    return { plan: "Free", windows: [noCookieWindow()], signIn: "kept" };
  }

  const origin = consoleOriginOf(auth, options);
  const secrets = [apiKey, cookie];
  const baseOptions = {
    origin,
    cookie,
    fetchImpl,
    timeoutMs: options.timeoutMs,
    signal,
    secrets,
  };

  const [meResult, subResult, usageResult] = await Promise.allSettled([
    fetchAccountMe(baseOptions),
    fetchSubscription(baseOptions),
    fetchUsage(baseOptions),
  ]);

  const authFailure = [meResult, subResult].find(
    (result) => result.status === "rejected" && result.reason?.kind === "auth",
  );
  if (authFailure) {
    return usageError(
      "Sybil 控制台登录会话已过期，请重新使用「浏览器登录（自动获取 Cookie）+ 手动 API Key」登录。",
      { secrets, signIn: "kept" },
    );
  }

  const account = meResult.status === "fulfilled" ? meResult.value : null;
  const subscription = subResult.status === "fulfilled" ? subResult.value : null;
  const usage = usageResult.status === "fulfilled" ? usageResult.value : null;
  const errors = [];
  if (meResult.status === "rejected") errors.push(meResult.reason);
  if (subResult.status === "rejected") errors.push(subResult.reason);

  if (!account && !subscription) {
    return usageError(errors[0]?.message ?? "读取 Sybil 额度失败", { secrets, signIn: "kept" });
  }

  const result = windowsFromData({ account, subscription, usage });
  if (errors.length) result.error = sanitizeMessage(errors[0].message, secrets, 500);
  return { ...result, signIn: "kept" };
}
