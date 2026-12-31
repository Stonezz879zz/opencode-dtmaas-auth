// WPS 灵犀 credits usage and task-center check-in.

import { BALANCE_PATH, BASE, TEMP_CREDIT_WINDOW_MS, TASKS_PATH } from "./constants.mjs";
import { basicHeaders } from "./auth.mjs";
import { isObject } from "../../shared/util.mjs";

function toIso(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(" ", "T")}+08:00`
    : text;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

export function creditDateLabel(value) {
  const ms = Date.parse(toIso(value));
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
  return date;
}

export function getTodayString(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export function summarizeExpiring(items, nowMs = Date.now(), windowMs = TEMP_CREDIT_WINDOW_MS) {
  let balance = 0;
  let value = 0;
  let consumed = 0;
  let earliest = "";
  for (const item of Array.isArray(items) ? items : []) {
    if (!(Number(item?.balance) > 0) || !item?.expire_time) continue;
    const expireMs = Date.parse(toIso(item.expire_time));
    if (!Number.isFinite(expireMs) || expireMs <= nowMs || expireMs - nowMs > windowMs) continue;
    balance += Number(item.balance) || 0;
    value += Number(item.value) || 0;
    consumed += Number(item.consumed) || 0;
    if (!earliest || expireMs < Date.parse(toIso(earliest))) earliest = item.expire_time;
  }
  return { balance, value, consumed, earliest };
}

/**
 * Maps /credits/balance into Magpie usage. Returns { error, signIn } shapes
 * for failures so a transient error never marks the account signed out.
 */
export function buildUsage(data, { profile = {}, auth = {}, nowMs = Date.now() } = {}) {
  const totalBalance = Number(data?.total_balance ?? data?.balance ?? 0);
  const summary = isObject(data?.bonus_summary) ? data.bonus_summary : {};
  const totalValue = Number(summary.total_value ?? 0);
  const totalConsumed = summary.total_consumed === null || summary.total_consumed === undefined
    ? null
    : Number(summary.total_consumed);
  if (!Number.isFinite(totalBalance) || totalBalance < 0 || !Number.isFinite(totalValue) || totalValue < 0) {
    throw new Error("Invalid upstream credit values");
  }
  if (totalConsumed !== null && (!Number.isFinite(totalConsumed) || totalConsumed < 0)) {
    throw new Error("Invalid upstream credit values");
  }
  const bonusItems = Array.isArray(data?.bonus_credits) ? data.bonus_credits : Array.isArray(summary?.items) ? summary.items : [];
  let earliestExpire = "";
  for (const item of bonusItems) {
    if (!(Number(item?.balance) > 0) || !item?.expire_time) continue;
    const expireMs = Date.parse(toIso(item.expire_time));
    if (!Number.isFinite(expireMs) || expireMs <= nowMs) continue;
    if (!earliestExpire || expireMs < Date.parse(toIso(earliestExpire))) earliestExpire = item.expire_time;
  }
  const hasQuota = totalValue > 0 && totalConsumed !== null;
  const usedPct = hasQuota ? Math.max(0, Math.min(100, (totalConsumed / totalValue) * 100)) : 0;
  const expiring = summarizeExpiring(bonusItems, nowMs);
  const windows = [];
  if (expiring.balance > 0) {
    windows.push({
      name: "临时积分",
      used: expiring.value > 0 ? Math.max(0, Math.min(100, (expiring.consumed / expiring.value) * 100)) : 0,
      remaining: expiring.balance,
      ...(expiring.value > 0 ? { amount: expiring.consumed, limit: expiring.value } : {}),
      display: `${expiring.balance.toLocaleString()} 智点 · ${creditDateLabel(expiring.earliest)} 到期`,
      unit: "智点",
      resetsAt: toIso(expiring.earliest),
    });
  }
  windows.push({
    name: "智点",
    used: usedPct,
    remaining: totalBalance,
    ...(hasQuota ? { amount: totalConsumed, limit: totalValue } : {}),
    display: hasQuota
      ? `${totalBalance.toLocaleString()} / ${totalValue.toLocaleString()} 智点`
      : `${totalBalance.toLocaleString()} 智点`,
    unit: "智点",
  });
  return {
    plan: "WPS 灵犀",
    user: profile?.name || auth.accountId || "WPS 账户",
    balance: `${totalBalance.toLocaleString()} 智点`,
    windows,
    ...(earliestExpire ? { until: toIso(earliestExpire) } : {}),
    signIn: "kept",
  };
}

export async function fetchBalance(cookie, base = BASE, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const res = await fetchImpl(`${base}${BALANCE_PATH}`, {
    headers: basicHeaders(cookie, base),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401 || res.status === 403) {
    return { ok: false, status: res.status, error: "登录态失效，请重新登录", signIn: "expired" };
  }
  if (!res.ok) return { ok: false, status: res.status, error: `读取智点余额失败（HTTP ${res.status}）`, signIn: "kept" };
  const payload = await res.json().catch(() => null);
  if (!payload?.data) return { ok: false, error: "上游缺少智点数据", signIn: "kept" };
  return { ok: true, data: payload.data };
}

export async function balanceTotal(cookie, base = BASE, opts = {}) {
  try {
    const res = await opts.fetchImpl(`${base}${BALANCE_PATH}`, {
      headers: basicHeaders(cookie, base),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    if (!res.ok) return null;
    const payload = await res.json().catch(() => null);
    const value = Number(payload?.data?.total_balance ?? payload?.data?.balance);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export async function listTasks(cookie, base = BASE, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  try {
    const res = await fetchImpl(`${base}${TASKS_PATH}`, {
      headers: basicHeaders(cookie, base),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, signIn: "expired" };
    if (!res.ok) return { ok: false, error: `任务中心响应 HTTP ${res.status}` };
    const json = await res.json().catch(() => null);
    if (json?.result === "UserUnauthorized") return { ok: false, status: 401, signIn: "expired", error: "WPS 登录凭据失效，请重新登录" };
    return { ok: true, tasks: Array.isArray(json?.data?.tasks) ? json.data.tasks : [] };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

export async function claimTask(cookie, base, key, date, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  const suffix = date ? `?date=${encodeURIComponent(date)}` : "";
  const res = await fetchImpl(`${base}${TASKS_PATH}/${encodeURIComponent(key)}/claim${suffix}`, {
    method: "POST",
    headers: { ...basicHeaders(cookie, base), "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401 || res.status === 403) {
    return { ok: false, status: res.status, error: "WPS 登录态已失效，请重新登录" };
  }
  const text = await res.text().catch(() => "");
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { message: text };
  }
  if (!res.ok) return { ok: false, status: res.status, error: payload?.hint || payload?.message || `HTTP ${res.status}` };
  return { ok: true, payload };
}

export function claimDate(daily, now = Date.now()) {
  const today = getTodayString(now);
  const days = daily?.extra?.check_in_days;
  if (Array.isArray(days)) {
    const hit = days.find((day) => day?.date === today && typeof day?.date === "string");
    if (hit) return hit.date;
    const available = days.find((day) => day?.status === "available" && typeof day?.date === "string");
    if (available) return available.date;
  }
  return today;
}

/**
 * Daily check-in: reads the task center, claims daily_check_in (idempotent on
 * the upstream side; before/after balance delta gives today's reward), then
 * claims any one-time task the upstream already marked claimable.
 */
export async function runCheckin(cookie, base = BASE, { fetchImpl = globalThis.fetch, timeoutMs = 20_000, now = Date.now() } = {}) {
  const listed = await listTasks(cookie, base, { fetchImpl, timeoutMs });
  if (!listed.ok) {
    return {
      outcome: "failed",
      message: listed.error || "读取 WPS 任务中心失败",
      ...(listed.signIn ? { signIn: listed.signIn } : {}),
    };
  }
  const tasks = listed.tasks;
  const daily = tasks.find((task) => task?.task_key === "daily_check_in");
  if (!daily) return { outcome: "failed", message: "上游任务中心里没有每日签到" };
  const streak = Number(daily?.extra?.consecutive_days) || undefined;
  let outcome;
  if (daily.status === "claimed") {
    outcome = { outcome: "done", message: "今日已签到", ...(streak ? { streak } : {}) };
  } else {
    const before = await balanceTotal(cookie, base, { fetchImpl, timeoutMs });
    const claim = await claimTask(cookie, base, "daily_check_in", claimDate(daily, now()), { fetchImpl, timeoutMs });
    if (!claim.ok) {
      return {
        outcome: claim.status === 401 || claim.status === 403 ? "failed" : "failed",
        message: claim.error || "签到失败",
        ...(claim.status === 401 || claim.status === 403 ? { signIn: "expired" } : {}),
      };
    }
    if (claim.payload?.result && claim.payload.result !== "ok") {
      return { outcome: "failed", message: claim.payload.hint || `签到失败：${claim.payload.result}` };
    }
    const after = await balanceTotal(cookie, base, { fetchImpl, timeoutMs });
    const delta = before !== null && after !== null
      ? after - before
      : Number(claim.payload?.data?.extra?.today_reward ?? daily.reward_amount ?? 0);
    outcome = delta > 0
      ? { outcome: "claimed", credit: delta, ...(streak ? { streak: streak + 1 } : {}) }
      : { outcome: "done", message: "今日已签到（上游幂等，余额未变化）", ...(streak ? { streak } : {}) };
  }

  let bonus = 0;
  const extras = [];
  for (const task of tasks) {
    if (!task || task.task_key === "daily_check_in") continue;
    if (task.status !== "claimable" && task.claimable !== true) continue;
    const key = task.task_key || task.key;
    if (!key) continue;
    const claim = await claimTask(cookie, base, key, undefined, { fetchImpl, timeoutMs });
    if (claim.ok && claim.payload?.result !== "failed") {
      const reward = Number(task.reward_amount ?? claim.payload?.data?.extra?.today_reward ?? 0);
      if (Number.isFinite(reward) && reward > 0) bonus += reward;
      extras.push(task.name || key);
    }
  }
  if (bonus > 0) {
    outcome.credit = Number(outcome.credit || 0) + bonus;
    outcome.outcome = "claimed";
  }
  if (extras.length) {
    outcome.message = outcome.message ? `${outcome.message}；已领取一次性任务：${extras.join("、")}` : `已领取一次性任务：${extras.join("、")}`;
  }
  return outcome;
}
