// TokenHub usage/quota mapping and auth.usage implementation.
//
// Data sources (all TokenHub control-plane APIs, using the OAuth-backed
// temporary CAM credential):
//   - DescribeTokenPlanPersonalPackage: common / Hy personal Token Plan credits
//   - DescribeApiKey: per-API-key Token quota (daily / monthly / lifetime)
//   - DescribeUsageRankList: last-30-day account token usage (display only)

import {
  ID,
  MISSING_CONTROL_HELP,
  PERSONAL_PLAN_SERIES,
  PLAN_TIER_LABELS,
} from "./constants.mjs";
import { cloudOf, keyOf, keyTypeOf, oauthOf, regionOf, siteOf } from "./auth.mjs";
import { cloudContextOf } from "./config.mjs";
import {
  describeCloudApiKey,
  describeUsageRank,
  describeTokenPlanPersonalPackage,
} from "./cloud.mjs";
import { isObject, sanitizeMessage, toNumber } from "./http.mjs";
import { ensureTencentCloudCredential } from "../../shared/tencent/oauth.mjs";

export function formatAmount(value, { digits = 2 } = {}) {
  const number = toNumber(value);
  if (number === undefined) return "";
  const negative = number < 0;
  const factor = 10 ** digits;
  const rounded = Math.round((Math.abs(number) + Number.EPSILON) * factor) / factor;
  const [whole, fraction] = rounded.toFixed(digits).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = (fraction ?? "").replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${trimmed ? `.${trimmed}` : ""}`;
}

export function formatTokens(value) {
  return formatAmount(value, { digits: 0 });
}

/** Tencent Cloud times without an offset are Beijing time (as THCLI parses them). */
export function parseTime(value) {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value > 1e12 ? value : value * 1000);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const text = String(value).trim();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) return parseTime(Number(text));
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(text);
  const parsed = local ? Date.parse(`${local[1]}T${local[2]}+08:00`) : Date.parse(text);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

/** `sv_lmp_tokenplan_eh_pro` -> "Pro"; unknown shapes return "". */
export function tierLabelOf(prepayInquiryKey) {
  const tail = String(prepayInquiryKey ?? "").trim().toLowerCase().split("_").pop() ?? "";
  return PLAN_TIER_LABELS[tail] ?? "";
}

function personalPlanInfo(series, pkg) {
  if (!isObject(pkg)) return null;
  const status = String(pkg.PackageStatus ?? "").trim().toLowerCase();
  if (status !== "active" && status !== "used_up") return null;
  const total = toNumber(pkg.TotalCredits);
  const used = toNumber(pkg.TotalUsed) ?? 0;
  const cycle = toNumber(pkg.CycleCredits);
  const limit = total ?? cycle;
  if (limit === undefined || limit <= 0) return null;
  const remaining = Math.max(0, limit - used);
  const tier = tierLabelOf(pkg.PrepayInquiryKey);
  const name = `${series.label}${tier ? ` · ${tier}` : ""}`;
  const window = {
    name,
    balance: remaining,
    balanceText: formatAmount(remaining),
    unit: "credits",
  };
  const parts = [`剩余 ${formatAmount(remaining)} / ${formatAmount(limit)} 积分`];
  if (cycle !== undefined && total !== undefined && Math.abs(cycle - total) > 1e-9) {
    parts.push(`本周期 ${formatAmount(cycle)} 积分`);
  }
  const current = toNumber(pkg.CurrentCycle);
  const cycles = toNumber(pkg.TotalCycles);
  if (current !== undefined && cycles !== undefined) parts.push(`第 ${current}/${cycles} 期`);
  window.display = parts.join(" · ");
  const resetsAt = parseTime(pkg.PeriodEndDate) ?? parseTime(pkg.ExpireTime);
  if (resetsAt) window.resetsAt = resetsAt;
  return {
    window,
    label: series.label,
    expireAt: parseTime(pkg.ExpireTime),
    autoRenew: Number(pkg.AutoRenewFlag) === 1,
  };
}

function keyQuotaWindows(keyDetail, keyType) {
  const windows = [];
  if (!isObject(keyDetail) || keyType === "personal_plan") return windows;
  const quotas = Array.isArray(keyDetail.QuotaSet) ? keyDetail.QuotaSet : [];
  for (const quota of quotas) {
    if (!isObject(quota)) continue;
    const total = toNumber(quota.CycleCredits);
    if (total === undefined || total <= 0) continue;
    let used = toNumber(quota.CycleUsed) ?? 0;
    const status = toNumber(quota.Status);
    if (status === 3) used = Math.max(used, total);
    const unit = String(quota.CycleUnit ?? "").toLowerCase();
    const name =
      unit === "d"
        ? "每日 Token 限额"
        : unit === "m"
          ? "每月 Token 限额"
          : unit === "lifetime"
            ? "总额度 Token 限额"
            : `Token 限额（${quota.CycleUnit || "未知周期"}）`;
    const exhausted = used >= total;
    const window = {
      name,
      used: total > 0 ? (100 * used) / total : 100,
      amount: used,
      limit: total,
      unit: "tokens",
      display: `已用 ${formatTokens(used)} / ${formatTokens(total)} tokens${exhausted ? "（已耗尽）" : ""}`,
    };
    if (unit !== "lifetime") {
      const resetsAt = parseTime(quota.ExpireTime);
      if (resetsAt) window.resetsAt = resetsAt;
    }
    windows.push(window);
  }
  if (!windows.length && String(keyDetail.QuotaStatus ?? "").toLowerCase() === "inactive") {
    windows.push({
      name: "API Key 限额",
      aside: true,
      display: "API Key 额度已耗尽或被停用（按量付费）",
    });
  }
  return windows;
}

function usageStatsWindow(stats) {
  if (!isObject(stats)) return null;
  const total = toNumber(stats.TotalToken);
  const input = toNumber(stats.InputTotalToken);
  const output = toNumber(stats.OutputTotalToken);
  const cache = toNumber(stats.CacheTotalToken);
  if (total === undefined && input === undefined && output === undefined && cache === undefined) return null;
  const totalValue = total ?? (input ?? 0) + (output ?? 0);
  const parts = [];
  if (input !== undefined) {
    parts.push(
      `输入 ${formatTokens(input)}${cache !== undefined ? `（含缓存 ${formatTokens(cache)}）` : ""}`,
    );
  } else if (cache !== undefined) {
    parts.push(`缓存 ${formatTokens(cache)}`);
  }
  if (output !== undefined) parts.push(`输出 ${formatTokens(output)}`);
  parts.push(`合计 ${formatTokens(totalValue)} tokens`);
  return {
    name: "近 30 天 Token 用量",
    aside: true,
    unit: "tokens",
    display: parts.join(" · "),
  };
}

/**
 * Pure mapping from control-plane payloads to Magpie's auth.usage shape.
 * `packages` is keyed by ProductType ("personal" / "personal-hunyuan").
 */
export function usageFromData({
  packages = {},
  keyDetail = null,
  usageStats = null,
  keyType = "api_key",
  user = "",
} = {}) {
  const windows = [];
  const activeLabels = [];
  const expiries = [];
  let autoRenew = false;

  for (const series of PERSONAL_PLAN_SERIES) {
    const info = personalPlanInfo(series, packages?.[series.productType]);
    if (!info) continue;
    windows.push(info.window);
    activeLabels.push(info.label);
    if (info.expireAt) expiries.push(info.expireAt);
    autoRenew = autoRenew || info.autoRenew;
  }

  const quotaWindows = keyQuotaWindows(keyDetail, keyType);
  windows.push(...quotaWindows);

  const usageWindow = usageStatsWindow(usageStats);
  if (usageWindow) windows.push(usageWindow);

  const hasRoutingWindow = windows.some((window) => !window.aside);
  if (!hasRoutingWindow && keyType !== "personal_plan" && isObject(keyDetail) && !quotaWindows.length) {
    windows.push({
      name: "API Key 限额",
      aside: true,
      display: "未配置 Token 限额（按量付费）",
    });
  }
  if (!hasRoutingWindow && keyType === "personal_plan" && !activeLabels.length) {
    windows.push({
      name: "Token Plan",
      aside: true,
      display: "未检测到生效中的个人版 Token Plan 套餐",
    });
  }

  expiries.sort();
  const result = {
    plan: activeLabels.length ? activeLabels.join(" + ") : "按量付费",
    windows,
  };
  if (user) result.user = user;
  if (activeLabels.length) {
    result.renew = autoRenew ? "auto" : "off";
    if (expiries[0]) result.until = expiries[0];
  }
  return result;
}

export function usageError(message, { secrets = [], signIn = "kept" } = {}) {
  return {
    windows: [],
    error: sanitizeMessage(message, secrets, 500),
    signIn,
  };
}

export function browserSessionExpiredMessage() {
  return (
    "TokenHub 登录会话已过期或被注销（OAuth 登录态已失效）。" +
    "请重新登录；已保存的 API Key 不会因登录态过期而被清除。"
  );
}

async function saveAuthMetadata(client, auth, metadata) {
  try {
    const set = client?.auth?.set;
    if (typeof set !== "function") return;
    await set.call(client.auth, { path: { id: ID }, body: { ...auth, metadata } });
  } catch {
    // Persisting refreshed metadata is best-effort; the in-memory cache still works.
  }
}

function credentialErrorResult(error, secrets) {
  const kind = error?.kind;
  if (kind === "oauth_expired" || kind === "oauth_missing" || kind === "oauth_access") {
    return usageError(browserSessionExpiredMessage(), { secrets, signIn: "expired" });
  }
  if (error?.name === "AbortError" && error?.kind === "abort") {
    return usageError("额度读取已取消。", { secrets, signIn: "kept" });
  }
  return usageError(`TokenHub 登录态续期失败：${sanitizeMessage(error?.message ?? error, secrets)}`, {
    secrets,
    signIn: "kept",
  });
}

function rfc3339(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function settle(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * auth.usage hook implementation.
 */
export async function readUsage(
  getAuth,
  { fetchImpl, readOptions, now = Date.now, signal, cache = new Map(), client, withLock } = {},
) {
  let auth;
  try {
    auth = await getAuth();
  } catch (error) {
    return usageError(`读取 TokenHub 账号失败：${error?.message ?? error}`);
  }
  const apiKey = keyOf(auth);
  if (!auth || auth.type !== "api" || !apiKey) return usageError("未登录 TokenHub，请先添加 API Key。");

  const options = readOptions();
  const oauth = oauthOf(auth);
  const storedCloud = cloudOf(auth);
  if (!oauth.refreshToken && !oauth.accessToken) {
    return usageError(MISSING_CONTROL_HELP, { secrets: [apiKey] });
  }

  const nowMs = typeof now === "function" ? now() : Number(now) || Date.now();
  const nowFn = () => nowMs;
  const meta = isObject(auth.metadata) ? auth.metadata : {};
  const site = siteOf(auth, options);
  const region = regionOf(auth, options);
  const cloudCtx = cloudContextOf(auth, options);
  const keyType = keyTypeOf(auth);
  const user = String(meta.uin ?? meta.ownerUin ?? oauth.openId ?? "").trim();
  const baseSecrets = [
    apiKey,
    oauth.accessToken,
    oauth.refreshToken,
    storedCloud.secretId,
    storedCloud.secretKey,
    storedCloud.token,
  ].filter(Boolean);

  const loadCredential = async (force) => {
    const run = async (targetAuth) => {
      const target = isObject(targetAuth) ? targetAuth : auth;
      const tOauth = oauthOf(target);
      const tCloud = cloudOf(target);
      const tMeta = isObject(target.metadata) ? target.metadata : {};
      const state = await ensureTencentCloudCredential(
        { oauth: tOauth, cloud: tCloud, site: siteOf(target, options), portal: cloudContextOf(target, options).portal, force },
        { fetchImpl, timeoutMs: options.timeoutMs, signal, now: nowFn, cache },
      );
      if (state.changed) {
        const nextMeta = {
          ...tMeta,
          site: tMeta.site ?? site,
          region: tMeta.region ?? region,
          oauth: state.oauth,
          cloud: state.cloud,
        };
        await saveAuthMetadata(client, target, nextMeta);
      }
      return state;
    };
    return typeof withLock === "function" ? withLock(auth, run) : run(auth);
  };

  const runCalls = async (state) => {
    const ctx = {
      fetchImpl,
      cloud: state.cloud,
      site: cloudCtx.site,
      region: cloudCtx.region,
      apiEndpoint: cloudCtx.apiEndpoint,
      apiVersion: cloudCtx.apiVersion,
      apiRegion: cloudCtx.apiRegion,
      camEndpoint: cloudCtx.camEndpoint,
      portal: cloudCtx.portal,
      timeoutMs: options.timeoutMs,
      signal,
      now: nowFn,
      secrets: [
        ...baseSecrets,
        state.cloud.secretId,
        state.cloud.secretKey,
        state.cloud.token,
      ].filter(Boolean),
    };

    const packagePromises = PERSONAL_PLAN_SERIES.map((series) =>
      settle(describeTokenPlanPersonalPackage(ctx, series.productType)),
    );

    let keyDetailPromise = Promise.resolve({ ok: true, value: null, skipped: true });
    if (keyType !== "personal_plan") {
      const apiKeyId = typeof meta.apiKeyId === "string" ? meta.apiKeyId.trim() : "";
      if (apiKeyId) {
        keyDetailPromise = settle(describeCloudApiKey(ctx, { apiKeyId }));
      } else if (/^sk-/i.test(apiKey)) {
        keyDetailPromise = settle(describeCloudApiKey(ctx, { apiKey }));
      }
    }

    let usagePromise = Promise.resolve({ ok: true, value: null, skipped: true });
    if (options.showUsageStats) {
      usagePromise = settle(
        describeUsageRank(ctx, {
          startTime: rfc3339(nowMs - 30 * 86_400_000),
          endTime: rfc3339(nowMs),
        }),
      );
    }

    const [packageResults, keyDetailResult, usageResult] = await Promise.all([
      Promise.all(packagePromises),
      keyDetailPromise,
      usagePromise,
    ]);
    return { ctx, packageResults, keyDetailResult, usageResult };
  };

  let state;
  try {
    state = await loadCredential(false);
  } catch (error) {
    return credentialErrorResult(error, baseSecrets);
  }

  let results = await runCalls(state);
  const allSettledResults = () => [
    ...results.packageResults,
    results.keyDetailResult,
    results.usageResult,
  ];
  if (allSettledResults().some((entry) => !entry.ok && entry.error?.kind === "cloud_auth")) {
    try {
      state = await loadCredential(true);
    } catch (error) {
      return credentialErrorResult(error, baseSecrets);
    }
    results = await runCalls(state);
  }
  if (allSettledResults().some((entry) => !entry.ok && entry.error?.kind === "cloud_auth")) {
    return usageError(browserSessionExpiredMessage(), { secrets: baseSecrets, signIn: "expired" });
  }

  const errors = [];
  const packages = {};
  for (let index = 0; index < PERSONAL_PLAN_SERIES.length; index++) {
    const series = PERSONAL_PLAN_SERIES[index];
    const entry = results.packageResults[index];
    if (entry.ok) {
      packages[series.productType] = entry.value;
    } else {
      packages[series.productType] = null;
      if (entry.error?.kind !== "not_found") errors.push(entry.error);
    }
  }

  let keyDetail = null;
  if (results.keyDetailResult.ok) {
    keyDetail = results.keyDetailResult.value;
  } else if (results.keyDetailResult.error?.kind !== "not_found") {
    errors.push(results.keyDetailResult.error);
  }

  const usageStats = results.usageResult.ok ? results.usageResult.value?.TotalStats ?? null : null;
  if (!results.usageResult.ok && results.usageResult.error?.kind !== "not_found") {
    errors.push(results.usageResult.error);
  }

  const mapped = usageFromData({ packages, keyDetail, usageStats, keyType, user });
  if (!mapped.windows.length) {
    const firstError = errors[0];
    return usageError(
      firstError
        ? `TokenHub 额度读取失败：${firstError.message ?? firstError}`
        : "TokenHub 没有返回可显示的额度信息（未购买个人版 Token Plan、API Key 未配置限额且用量统计为空）。",
      { secrets: baseSecrets },
    );
  }
  return { ...mapped, signIn: "kept" };
}
