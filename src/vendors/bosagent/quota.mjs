// Credits / points and daily check-in for BosAgent's official channel.
//
// BosAgent bills the official channel in Credits ("积分"). The live data
// comes from signed endpoints on https://bos-agent-api.bosagent.cn:
//   GET  /user/growth/overview     points balance + token windows + check-in
//   GET  /user/billing/entitlement plan name / limits
//   POST /user/growth/checkin      perform a daily check-in
//
// Public rules (from https://bosagent.cn/events):
//   daily check-in      +20 Credits, resets at UTC 00:00
//   consecutive streak  day 3 +30, day 5 +50, day 7 +80
//   newcomer first bind +500 (one-time)
//   invite a friend     inviter +200, invitee +600 (+100 first-bind bonus)

import { isObject, toNumber } from "../../shared/util.mjs";
import { credentialOf, signRequest } from "./auth.mjs";

export const UNIT = "credits";

const WINDOW_LABELS = {
  18000: "5 小时 Token",
  604800: "7 天 Token",
};

export function parseCredits(value) {
  if (value == null) return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const text = String(value).trim().replace(/,/g, "");
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
}

export function parseResetTime(value) {
  if (!value) return 0;
  if (typeof value === "number" && value > 0) return value;
  const text = String(value).trim();
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : 0;
}

function windowLabel(seconds) {
  const s = Number(seconds);
  if (WINDOW_LABELS[s]) return WINDOW_LABELS[s];
  if (Number.isFinite(s) && s > 0) {
    if (s % 86400 === 0) return `${s / 86400} 天额度`;
    if (s % 3600 === 0) return `${s / 3600} 小时额度`;
    return `${s} 秒额度`;
  }
  return "额度";
}

/** Map a /user/growth/overview payload into Magpie usage windows. */
export function usageFromOverview(payload) {
  if (!isObject(payload)) return { windows: [], plan: "", checkin: null, balance: 0 };
  const data = isObject(payload.data) ? payload.data : payload;
  const balance = isObject(data.balance) ? data.balance : {};
  const points = parseCredits(balance.points);
  const windows = [];
  if (points > 0 || balance.points != null) {
    windows.push({
      label: "Credits 积分",
      remaining: points,
      used: 0,
      limit: points,
      unit: UNIT,
      resetsAt: 0,
    });
  }
  if (Array.isArray(balance.windows)) {
    for (const row of balance.windows) {
      if (!isObject(row)) continue;
      const limit = parseCredits(row.limit);
      const used = parseCredits(row.used ?? row.consumed);
      const remaining = parseCredits(row.remaining ?? Math.max(0, limit - used));
      windows.push({
        label: windowLabel(row.window_seconds),
        used,
        limit,
        remaining,
        unit: "tokens",
        resetsAt: parseResetTime(row.reset_at ?? row.resetsAt ?? row.resetAt),
      });
    }
  }
  const progress = isObject(data.checkin_progress) ? data.checkin_progress : {};
  const state = isObject(data.state) ? data.state : {};
  const checkin = {
    checked: Boolean(progress.today_checked ?? state.checked_in_today ?? state.checked_in_today === true),
    canCheckin: Boolean(state.can_checkin),
    streak: Math.max(0, toNumber(progress.streak_days)),
    nextMilestoneDay: Math.max(0, toNumber(progress.next_milestone_day)),
    nextMilestoneBonus: parseCredits(progress.next_milestone_bonus),
  };
  return { windows, plan: "", checkin, balance: points };
}

/** Map /user/billing/entitlement into { plan, maxPc, maxPhone, maxTasks }. */
export function planFromEntitlement(payload) {
  if (!isObject(payload)) return { plan: "", details: null };
  const data = isObject(payload.data) ? payload.data : payload;
  const ent = isObject(data.entitlement) ? data.entitlement : {};
  return {
    plan: String(data.plan_name ?? data.plan_code ?? ""),
    details: {
      code: String(data.plan_code ?? ""),
      maxPcDevices: toNumber(ent.max_pc_devices),
      maxPhoneDevices: toNumber(ent.max_phone_devices),
      maxParallelTasks: toNumber(ent.max_parallel_tasks),
      maxScheduledTasks: toNumber(ent.max_scheduled_tasks),
    },
  };
}

/** Public check-in reward schedule (streak day -> bonus credits). */
export function checkinBonusForStreak(streak) {
  const n = Math.max(0, Math.floor(Number(streak) || 0));
  if (n >= 7) return 80;
  if (n >= 5) return 50;
  if (n >= 3) return 30;
  return 20;
}

export function formatAmount(credits) {
  if (credits == null || credits === "") return "";
  const n = parseCredits(credits);
  if (!Number.isFinite(n)) return "";
  if (n >= 10000) return `${(n / 10000).toFixed(2)} 万`;
  return String(n);
}

/** Signed GET helper for the growth/billing endpoints. */
export async function signedGet({ fetchImpl, baseURL, auth, path, signal }) {
  const credential = credentialOf(auth);
  if (!credential) throw new Error("BosAgent 尚未登录");
  const headers = signRequest(credential, { method: "GET", target: path, body: "" });
  headers["content-type"] = "application/json";
  headers["accept"] = "application/json";
  const response = await fetchImpl(`${baseURL}${path}`, { method: "GET", headers, signal, redirect: "error" });
  if (!response.ok) {
    const error = new Error(`BosAgent ${path} returned ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export async function readUsage({ fetchImpl, baseURL, auth, signal } = {}) {
  const overview = await signedGet({ fetchImpl, baseURL, auth, path: "/user/growth/overview", signal });
  const usage = usageFromOverview(overview);
  try {
    const entitlement = await signedGet({ fetchImpl, baseURL, auth, path: "/user/billing/entitlement", signal });
    usage.plan = planFromEntitlement(entitlement).plan;
  } catch {
    /* entitlement is best-effort */
  }
  return usage;
}

export async function readCheckin({ fetchImpl, baseURL, auth, signal } = {}) {
  const overview = await signedGet({ fetchImpl, baseURL, auth, path: "/user/growth/overview", signal });
  return usageFromOverview(overview).checkin;
}

export async function performCheckin({ fetchImpl, baseURL, auth, signal } = {}) {
  const credential = credentialOf(auth);
  if (!credential) throw new Error("BosAgent 尚未登录");
  const body = "{}";
  const headers = signRequest(credential, { method: "POST", target: "/user/growth/checkin", body });
  headers["content-type"] = "application/json";
  headers["accept"] = "application/json";
  const response = await fetchImpl(`${baseURL}/user/growth/checkin`, {
    method: "POST",
    headers,
    body,
    signal,
    redirect: "error",
  });
  if (!response.ok) throw new Error(`BosAgent checkin returned ${response.status}`);
  return response.json();
}