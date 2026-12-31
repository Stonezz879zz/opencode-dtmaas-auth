// PhanthyCode credits usage and daily check-in.

import {
  CLAIM_PATH,
  REWARDS_PATH,
  USAGE_PATH,
  USAGE_SUMMARY_PATH,
} from "./constants.mjs";
import { isObject } from "../../shared/util.mjs";

function num(v) {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function isoOf(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export function beijingDay(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

function dayOf(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return String(value).slice(0, 10);
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

async function apiGet({ base, path, access, fetchImpl, timeoutMs = 10_000, signal }) {
  const res = await fetchImpl(`${base.replace(/\/+$/, "")}${path}`, {
    headers: { authorization: `Bearer ${access}`, accept: "application/json" },
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { status: res.status, ok: res.ok, payload, text };
}

function quotaWindow(name, entry, { balance = false, span } = {}) {
  if (!isObject(entry)) return null;
  const total = num(entry.total_credits);
  const used = num(entry.used_credits);
  const remaining = num(entry.remaining_credits);
  const centered = total ?? (used !== undefined && remaining !== undefined ? used + remaining : undefined);
  if (centered === undefined || centered <= 0) {
    if (balance && remaining !== undefined) {
      return { name, balance: Math.max(0, Math.floor(remaining)), unit: "积分", display: `${Math.floor(remaining).toLocaleString("en-US")} 积分` };
    }
    return null;
  }
  const spent = used !== undefined ? Math.max(0, used) : remaining !== undefined ? Math.max(0, centered - remaining) : 0;
  const pct = num(entry.utilization);
  const resetsAt = isoOf(entry.resets_at);
  const shown = Number.isInteger(spent) ? String(spent) : spent.toFixed(2).replace(/\.?0+$/, "");
  return {
    name,
    used: pct !== undefined ? Math.max(0, Math.min(100, pct)) : Math.max(0, Math.min(100, (spent / centered) * 100)),
    amount: spent,
    limit: centered,
    unit: "积分",
    display: `${shown} / ${Number.isInteger(centered) ? centered : centered.toFixed(2).replace(/\.?0+$/, "")}`,
    ...(resetsAt ? { resetsAt } : {}),
    ...(span ? { span } : {}),
  };
}

export function windowsFromUsage(usage) {
  if (!isObject(usage)) return [];
  const windows = [];
  const five = quotaWindow("5 小时额度", usage.five_hour, { span: 5 * 3600 });
  if (five) windows.push(five);
  const week = quotaWindow("7 天额度", usage.seven_day, { span: 7 * 24 * 3600 });
  if (week) windows.push(week);
  const plan = isObject(usage.current_plan) ? usage.current_plan : null;
  if (plan) {
    const monthly = quotaWindow(plan.window_kind === "monthly" ? "月度积分" : "积分额度", plan, { balance: true });
    if (monthly && !windows.some((w) => w.name === monthly.name)) windows.push(monthly);
  }
  return windows;
}

export async function readUsage({ base, access, fetchImpl, timeoutMs = 10_000, auth, signal }) {
  let usageRes;
  try {
    usageRes = await apiGet({ base, path: USAGE_PATH, access, fetchImpl, timeoutMs, signal });
  } catch (error) {
    return { windows: [], error: `PhanthyCode 积分读取失败：${error?.message ?? error}`, signIn: "kept" };
  }
  if (usageRes.status === 401) return { windows: [], error: "PhanthyCode 登录已失效", signIn: "expired" };
  if (!usageRes.ok || !isObject(usageRes.payload)) {
    return { windows: [], error: `PhanthyCode 积分读取失败（HTTP ${usageRes.status}）`, signIn: "kept" };
  }
  const windows = windowsFromUsage(usageRes.payload);
  let planName;
  let expiresAt;
  try {
    const summary = await apiGet({ base, path: USAGE_SUMMARY_PATH, access, fetchImpl, timeoutMs, signal });
    if (summary.ok && isObject(summary.payload?.plan)) {
      planName = typeof summary.payload.plan.name === "string" && summary.payload.plan.name.trim() ? summary.payload.plan.name.trim() : undefined;
      expiresAt = isoOf(summary.payload.plan.expires_at);
    }
  } catch {
    /* summary is optional */
  }
  const remaining = num(usageRes.payload.current_plan?.remaining_credits) ?? num(usageRes.payload.five_hour?.remaining_credits);
  const user = auth?.metadata?.email || auth?.metadata?.user || auth?.email || auth?.accountId;
  if (!windows.length) {
    return { plan: planName || "PhanthyCode", windows: [], ...(user ? { user } : {}), error: "PhanthyCode 响应中没有可用积分窗口", signIn: "kept" };
  }
  return {
    plan: planName || "PhanthyCode",
    ...(user ? { user } : {}),
    ...(remaining !== undefined ? { balance: `${Math.floor(remaining).toLocaleString("en-US")} 积分` } : {}),
    ...(expiresAt ? { until: expiresAt } : {}),
    windows,
    signIn: "kept",
  };
}

export function dailyRewardsToday(payload, day) {
  const list = Array.isArray(payload?.rewards)
    ? payload.rewards
    : Array.isArray(payload?.data?.rewards)
      ? payload.data.rewards
      : Array.isArray(payload?.bills)
        ? payload.bills
        : Array.isArray(payload?.items)
          ? payload.items
          : [];
  return list.filter((item) => {
    if (!isObject(item)) return false;
    const kind = `${item.reward_type ?? item.reason_code ?? item.event_name ?? item.biz_type ?? ""}`.toLowerCase();
    if (!/daily|login|签到|登录/.test(kind)) return false;
    const status = String(item.status ?? "").toLowerCase();
    if (status && !/granted|claimed|success|ok/.test(status)) return false;
    if (day && dayOf(item.granted_at ?? item.created_at ?? item.createdAt ?? item.date) !== day) return false;
    return true;
  });
}

export async function runCheckin({ base, access, fetchImpl, now = () => Date.now(), timeoutMs = 10_000 }) {
  const day = beijingDay(now());
  try {
    const before = await apiGet({ base, path: `${REWARDS_PATH}?type=daily_login`, access, fetchImpl, timeoutMs });
    if (before.status === 401) return { outcome: "failed", message: "PhanthyCode 登录已失效，请重新登录", signIn: "expired" };
    if (before.ok) {
      const existing = dailyRewardsToday(before.payload, day);
      if (existing.length) {
        const credit = existing.reduce((sum, item) => sum + (Number(item.points ?? item.amount ?? 0) || 0), 0);
        return { outcome: "done", ...(credit > 0 ? { credit } : {}), message: "今日已签到" };
      }
    }
    const claimRes = await fetchImpl(`${base.replace(/\/+$/, "")}${CLAIM_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, accept: "application/json", "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    const claimText = await claimRes.text().catch(() => "");
    let claim = null;
    try {
      claim = claimText ? JSON.parse(claimText) : null;
    } catch {
      claim = null;
    }
    if (claimRes.status === 401) {
      const code = claim?.error?.code || claim?.code || "";
      if (/desktop_installation_required/i.test(code) || /desktop_installation_required/i.test(claimText)) {
        return { outcome: "ineligible", message: "PhanthyCode 签到接口要求桌面端设备签名（desktop_installation_required），当前仅支持查询已领取状态" };
      }
      return { outcome: "failed", message: "PhanthyCode 登录已失效，请重新登录", signIn: "expired" };
    }
    if (!claimRes.ok) {
      const message = claim?.message ?? claim?.error?.message ?? claim?.error ?? claimText.slice(0, 160);
      if (/already|已签|已领/i.test(String(message))) return { outcome: "done", message: "今日已签到" };
      return { outcome: "failed", message: `PhanthyCode 签到失败：${message || `HTTP ${claimRes.status}`}` };
    }
    const direct = num(claim?.credit ?? claim?.points ?? claim?.data?.credit ?? claim?.data?.points ?? claim?.reward?.points);
    if (direct !== undefined && direct > 0) {
      return { outcome: "claimed", credit: Math.floor(direct), message: `今日签到 +${Math.floor(direct)} 积分` };
    }
    const after = await apiGet({ base, path: `${REWARDS_PATH}?type=daily_login`, access, fetchImpl, timeoutMs }).catch(() => null);
    const fresh = after?.ok ? dailyRewardsToday(after.payload, day) : [];
    const gained = fresh.reduce((sum, item) => sum + (Number(item.points ?? item.amount ?? 0) || 0), 0);
    if (gained > 0) return { outcome: "claimed", credit: gained, message: `今日签到 +${gained} 积分` };
    if (claim?.already_claimed || claim?.data?.already_claimed) return { outcome: "done", message: "今日已签到" };
    return { outcome: "done", message: "今日已签到（服务端未返回积分变化）" };
  } catch (error) {
    return { outcome: "failed", message: `PhanthyCode 签到失败：${error?.message ?? error}` };
  }
}
