// MiniMax Code credits ledger and daily check-in.

import { accountCall, fetchIdentity } from "./auth.mjs";
import { CHECKIN_QUERY } from "./constants.mjs";

export function amountOf(value, clampNegative = false) {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).replace(/,/g, "").trim();
  if (clampNegative && text.startsWith("-")) return /^\d+(\.\d+)?$/.test(text.slice(1)) ? 0 : null;
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export function creditsWindow(batches, now = Date.now()) {
  let total = 0;
  let left = 0;
  let soonest;
  let free = false;
  for (const batch of Array.isArray(batches) ? batches : []) {
    const granted = amountOf(batch?.granted_amount);
    const rest = amountOf(batch?.remaining_amount, true);
    const exp = Number(batch?.expire_at_ms);
    if (batch?.credit_type !== 1 && batch?.credit_type !== 2) continue;
    if (granted === null || rest === null || !Number.isFinite(exp)) return undefined;
    if (exp <= now) continue;
    total += granted;
    left += Math.min(rest, granted);
    if (batch.credit_type === 2 && Math.min(rest, granted) > 0) free = true;
    if (rest > 0 && (!soonest || exp < soonest.at)) soonest = { at: exp, n: rest };
  }
  if (!(total > 0)) return undefined;
  const round = (n) => Math.round(n * 100) / 100;
  const used = Math.max(0, total - left);
  return {
    name: "Credits",
    used: (100 * used) / total,
    display: `${round(used)} / ${round(total)}`,
    amount: round(used),
    limit: round(total),
    unit: "credits",
    ...(soonest ? { runsOutAt: new Date(soonest.at).toISOString(), runsOut: round(soonest.n) } : {}),
    ...(free ? { free: true } : {}),
  };
}

async function ledgerBatches(site, access, userID, { fetchImpl, timeoutMs }) {
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const env = await accountCall(site, "/minimax-cloud/api/v1/credit/details", {
      access,
      userID,
      origin: site.agent,
      query: { ...CHECKIN_QUERY, page_number: String(page), page_size: "20", include_expired: "true" },
      fetchImpl,
      timeoutMs,
    });
    const data = Array.isArray(env.details) ? env : env.data ?? {};
    if (!Array.isArray(data.details) || typeof data.total_count !== "number") return null;
    out.push(...data.details);
    if (out.length >= data.total_count || !data.details.length) return out.length >= data.total_count ? out : null;
  }
  return null;
}

export async function readUsage(site, auth, { fetchImpl, timeoutMs = 20_000 } = {}) {
  const access = auth?.access;
  if (!access) return { windows: [], error: `${site.name} 未登录`, signIn: "expired" };
  try {
    let userID = auth.realUserID || auth.uid || "";
    let who = null;
    if (!userID) {
      who = await fetchIdentity(site, access, { fetchImpl });
      userID = who.realUserID;
    }
    const batches = await ledgerBatches(site, access, userID, { fetchImpl, timeoutMs });
    if (!batches) return { plan: site.name, windows: [], error: "读取积分明细失败", signIn: "kept" };
    const window = creditsWindow(batches);
    return {
      plan: site.name,
      ...(auth.email || who?.email ? { user: auth.email || who?.email } : {}),
      windows: window ? [window] : [],
      signIn: "kept",
    };
  } catch (error) {
    return {
      windows: [],
      error: `${site.name} 用量读取失败：${error?.message ?? error}`,
      signIn: error?.signIn || "kept",
    };
  }
}

export async function runCheckin(site, auth, { fetchImpl, timeoutMs = 20_000 } = {}) {
  try {
    let userID = auth.realUserID || auth.uid || "";
    if (!userID) {
      const who = await fetchIdentity(site, auth.access, { fetchImpl });
      userID = who.realUserID;
    }
    const panel = await accountCall(site, "/minimax-cloud/api/v1/signin/status", {
      access: auth.access,
      userID,
      origin: site.agent,
      query: CHECKIN_QUERY,
      fetchImpl,
      timeoutMs,
    });
    const days = Array.isArray(panel?.data?.days) ? panel.data.days : null;
    if (!days?.length) return { outcome: "failed", message: "签到面板为空" };
    const sorted = [...days].sort((a, b) => (a?.day_no ?? 0) - (b?.day_no ?? 0));
    const today = sorted.find((d) => d?.is_today);
    if (!today) return { outcome: "inactive" };
    const streak = (from) => {
      let n = 0;
      for (let i = from; i >= 0 && sorted[i]?.status === 3; i -= 1) n += 1;
      return n;
    };
    if (today.status === 3) {
      const points = Number(today.points) || 0;
      return { outcome: "done", ...(points > 0 ? { credit: points } : {}), streak: streak(sorted.indexOf(today)) };
    }
    if (today.status === 2) {
      const claim = await accountCall(site, "/minimax-cloud/api/v1/signin/claim", {
        access: auth.access,
        userID,
        origin: site.agent,
        query: CHECKIN_QUERY,
        body: {},
        fetchImpl,
        timeoutMs,
      });
      const result = Number(claim?.data?.claim_result);
      const points = Number(claim?.data?.points) || 0;
      const info = { ...(points > 0 ? { credit: points } : {}), streak: streak(sorted.indexOf(today) - 1) + 1 };
      if (result === 1) return { outcome: "claimed", ...info };
      if (result === 2) return { outcome: "done", ...info };
      return { outcome: "failed", message: `签到返回未知结果 ${result}` };
    }
    if (today.status === 4) return { outcome: "ineligible", message: "今日积分不可领取" };
    return { outcome: "inactive" };
  } catch (error) {
    if (site.id === "minimax-code-global" && error?.code === "1406010471") {
      return { outcome: "ineligible", message: "MiniMax Code (Global) 当前账号不可领取每日签到积分（1406010471）" };
    }
    if (site.id === "minimax-code-global" && error?.code === "1406011050") {
      return { outcome: "ineligible", message: "MiniMax Code (Global) 每日签到需要付费套餐（1406011050）" };
    }
    return { outcome: "failed", message: `签到失败：${error?.message ?? error}`, ...(error?.signIn ? { signIn: error.signIn } : {}) };
  }
}
