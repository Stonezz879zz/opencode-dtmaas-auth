// CodeArts credits usage and daily benefit claim.

import {
  BENEFIT_CLAIM_URL,
  SNAP_HOST,
  STATISTICS_URL,
} from "./constants.mjs";
import { isObject } from "../../shared/util.mjs";

const CREDIT_METRIC_LABELS = {
  usageTotalPackageCredit: "总积分",
  usageBasicPackageCredit: "基础积分包",
  usageOnDemandPackageCredit: "按需积分包",
  usageBonusPackageCredit: "赠送积分包",
};
const TOTAL_METRIC = "usageTotalPackageCredit";
const SNAP_UNSIGNED_HEADERS = Object.freeze({ "Agent-Type": "PromptCenter", "X-Language": "zh-cn" });

function firstNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function compact(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, "");
}

function iso(ms) {
  const t = Number(ms);
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : undefined;
}

export function usageFromStatistics(payload) {
  const raw = payload;
  let data = raw;
  if (raw && typeof raw.code === "number") {
    if (raw.code !== 0) return { windows: [], error: raw.message || raw.msg || `CodeArts code ${raw.code}`, signIn: "kept" };
    data = raw.data ?? {};
  }
  if (!isObject(data)) return { windows: [], error: "CodeArts 额度响应无法解析", signIn: "kept" };
  const pkg = isObject(data.package) ? data.package : {};
  const plan = pkg.package_name_cn || pkg.package_name_en || pkg.spec_code || undefined;
  const metrics = Array.isArray(data.metrics) ? data.metrics : [];
  const endMs = Date.parse(String(data.end_date ?? "").replace(" ", "T")) || undefined;
  const windows = [];
  for (const metric of metrics) {
    if (!isObject(metric)) continue;
    const name = CREDIT_METRIC_LABELS[metric.name];
    if (!name) continue;
    const limit = firstNumber(metric.package_credit_amount, metric.package_token_amount);
    const remain = firstNumber(metric.package_credit_remain);
    if ((limit === undefined || limit <= 0) && (remain === undefined || remain <= 0)) continue;
    const lim = Math.max(0, limit ?? 0);
    const left = Math.max(0, remain ?? 0);
    const used = Math.max(0, firstNumber(metric.package_credit_used, lim - left) ?? 0);
    const w = {
      name,
      ...(lim > 0
        ? { used: Math.max(0, Math.min(100, (used / lim) * 100)), amount: used, limit: lim, display: `${compact(used)} / ${compact(lim)} · 剩 ${compact(left)}` }
        : { balance: left, display: `剩 ${compact(left)}` }),
      unit: "积分",
      ...(metric.name === TOTAL_METRIC || metric.name === "usageBasicPackageCredit" ? (iso(endMs) ? { resetsAt: iso(endMs) } : {}) : {}),
    };
    windows.push(w);
  }
  windows.sort((a, b) => (a.name === CREDIT_METRIC_LABELS[TOTAL_METRIC] ? 1 : b.name === CREDIT_METRIC_LABELS[TOTAL_METRIC] ? -1 : 0));
  if (pkg.is_token_package === true) {
    for (const metric of metrics) {
      if (!isObject(metric)) continue;
      const lim = firstNumber(metric.package_token_amount);
      if (!lim || lim <= 0) continue;
      const used = Math.max(0, firstNumber(metric.usage_token_num) ?? 0);
      windows.push({
        name: metric.name === "usageTokenChatMessages" ? "Tokens" : String(metric.name || "Tokens"),
        used: Math.max(0, Math.min(100, (used / lim) * 100)),
        amount: used,
        limit: lim,
        unit: "tokens",
        display: `${Math.round(used).toLocaleString("en-US")} / ${Math.round(lim).toLocaleString("en-US")}`,
        ...(iso(endMs) ? { resetsAt: iso(endMs) } : {}),
        aside: windows.some((w) => !w.aside),
      });
    }
  }
  if (!windows.length) {
    const pkgName = plan ? `（${plan}）` : "";
    return { plan, windows: [], error: pkg.is_token_package === true ? "该账号无 token 额度" : `该账号当前没有可用积分额度${pkgName}`, signIn: "kept" };
  }
  return { ...(plan ? { plan } : {}), windows, signIn: "kept" };
}

export async function readUsage({ cred, signedFetch, fetchImpl, timeoutMs = 20_000 }) {
  try {
    const res = await signedFetch(cred, "GET", STATISTICS_URL, {
      fetchImpl,
      timeoutMs,
      unsignedHeaders: SNAP_UNSIGNED_HEADERS,
    });
    if (res.status === 401) return { windows: [], error: "CodeArts 凭据已失效，请重新登录华为云", signIn: "expired" };
    if (!res.ok) return { windows: [], error: `读取 CodeArts 额度失败（HTTP ${res.status}）`, signIn: "kept" };
    const payload = await res.json().catch(() => null);
    return usageFromStatistics(payload);
  } catch (error) {
    return { windows: [], error: `读取 CodeArts 额度失败：${error?.message ?? error}`, signIn: "kept" };
  }
}

export async function claimBenefit({ cred, signedFetch, fetchImpl, timeoutMs = 20_000 }) {
  try {
    const res = await signedFetch(cred, "POST", BENEFIT_CLAIM_URL, {
      body: JSON.stringify({}),
      headers: { maas_type: "benefit" },
      fetchImpl,
      timeoutMs,
    });
    const text = await res.text().catch(() => "");
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (res.status === 401) return { outcome: "failed", message: "CodeArts 凭据已失效，请重新登录华为云", signIn: "expired" };
    const code = String(payload?.code ?? payload?.result_code ?? payload?.error_code ?? "");
    const message = String(payload?.message ?? payload?.msg ?? payload?.error_message ?? "").slice(0, 200);
    if (res.status === 404) return { outcome: "inactive", message: "该站点（国际站）没有每日免费额度领取" };
    if (!res.ok) return { outcome: "failed", message: `CodeArts 每日领取失败：${message || `HTTP ${res.status}`}` };
    if (code === "0000" || code === "0" || (res.ok && !code)) {
      const credits = firstNumber(payload?.data?.credits, payload?.data?.amount, payload?.data?.token_amount);
      return { outcome: "claimed", ...(credits > 0 ? { credit: Math.floor(credits) } : {}), message: "已领取今日 CodeArts 免费额度" };
    }
    if (code === "4004") return { outcome: "ineligible", message: `今日免费额度不可领取${message ? `：${message}` : ""}` };
    if (code === "4006") return { outcome: "done", message: "今日免费额度已领取完毕（名额已用完）" };
    return { outcome: "failed", message: `CodeArts 每日领取失败（${code}）${message ? `：${message}` : ""}` };
  } catch (error) {
    return { outcome: "failed", message: `CodeArts 每日领取失败：${error?.message ?? error}` };
  }
}

export { SNAP_HOST, isObject };
