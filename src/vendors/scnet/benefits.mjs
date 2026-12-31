// SCNet daily benefits (每日福利): published daily-token activities, claim
// status verification and fixed coupons.

import { createCipheriv } from "node:crypto";
import { ACX_PATH, COUPON_AES_KEY, FIXED_COUPONS } from "./constants.mjs";
import { acx, isSessionError, normalizeCookies, ScnetError } from "./http.mjs";
import { parseClaimedStatus } from "./quota.mjs";

const ACTIVITY_TIMEOUT_MS = 20_000;
const ACTIVITY_PAGE_SIZE = 20;
const MAX_ACTIVITY_PAGES = 10;

function nonNegative(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

function cleanText(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function giftTokens(n) {
  if (n >= 1e8) return `${(n / 1e8).toFixed(n % 1e8 ? 1 : 0)} 亿`;
  if (n >= 1e4) return `${Math.round(n / 1e4)} 万`;
  return String(n);
}

async function callPlatform(cookies, path, { method = "POST", body, fetchImpl, signal, timeoutMs } = {}) {
  if (!normalizeCookies(cookies)) return { ok: false, reason: "no-session", error: "还没有平台登录会话" };
  try {
    const { data } = await acx(cookies, path, { method, body, fetchImpl, signal, timeoutMs });
    return { ok: true, data };
  } catch (error) {
    if (isSessionError(error)) return { ok: false, reason: "expired", error: "平台登录会话已过期，请重新登录" };
    if (error instanceof ScnetError) {
      const code = String(error.code ?? "");
      return { ok: false, reason: code ? "rejected" : "invalid-response", code, error: error.message };
    }
    return { ok: false, reason: "network", error: error?.message ?? String(error) };
  }
}

function normalizeActivity(record) {
  if (!record || typeof record !== "object") return undefined;
  const id = cleanText(record.marketActivityId);
  if (!id || record.status !== "enable") return undefined;
  return {
    id,
    name: cleanText(record.activityName) || id,
    title: cleanText(record.activityGoals) || cleanText(record.activityName) || id,
    description: cleanText(record.plainActivityContent),
    badge: cleanText(record.contentLinkExtra),
    hasResource: record.hasResource === true,
    eligible: record.eligible === true,
  };
}

export function isDailyTokenActivity(activity) {
  if (!activity || typeof activity !== "object" || activity.hasResource !== true) return false;
  const badge = String(activity.badge ?? "");
  const heading = `${String(activity.name ?? "")} ${String(activity.title ?? "")}`;
  const desc = String(activity.description ?? "");
  if (badge.includes("每日")) return true;
  if (heading.includes("每日") && (/token/i.test(heading) || heading.includes("免费") || heading.includes("积分"))) return true;
  return /scnet-max/i.test(desc) && (desc.includes("每日") || desc.includes("领取"));
}

export async function fetchPublishedActivities(cookies, { fetchImpl, signal, timeoutMs = ACTIVITY_TIMEOUT_MS } = {}) {
  const activities = [];
  const seen = new Set();
  for (let page = 1; page <= MAX_ACTIVITY_PAGES; page += 1) {
    const res = await callPlatform(cookies, ACX_PATH.activities, {
      method: "POST",
      body: {
        activityName: "",
        activityType: "clientActivity",
        createBy: "",
        endTime: "",
        page,
        size: ACTIVITY_PAGE_SIZE,
        startTime: "",
        status: "enable",
        timeType: "activityTime",
      },
      fetchImpl,
      signal,
      timeoutMs,
    });
    if (!res.ok) return res;
    if (!Array.isArray(res.data?.records)) {
      return { ok: false, reason: "invalid-response", error: "活动列表缺少 records 数组" };
    }
    for (const raw of res.data.records) {
      const item = normalizeActivity(raw);
      if (!item || seen.has(item.id) || !isDailyTokenActivity(item)) continue;
      seen.add(item.id);
      activities.push(item);
    }
    const pages = Number(res.data?.pages);
    if (!Number.isFinite(pages) || pages <= 0 || page >= pages) break;
  }
  return { ok: true, activities };
}

async function querySingleStatus(cookies, id, opts) {
  const res = await callPlatform(cookies, ACX_PATH.redeemStatus, { ...opts, method: "POST", body: { activityCode: id } });
  if (!res.ok) return res;
  const data = res.data;
  if (data && typeof data === "object" && Array.isArray(data.activityStatusList)) {
    const match = data.activityStatusList.find((row) => cleanText(row?.activityCode) === id);
    const claimed = parseClaimedStatus(match);
    if (claimed === undefined) return { ok: false, reason: "invalid-response", error: `活动 ${id} 的领取状态缺失` };
    return { ok: true, claimed };
  }
  const code = cleanText(data?.activityCode);
  if (code && code !== id) return { ok: false, reason: "invalid-response", error: "领取状态与请求的活动不一致" };
  const claimed = parseClaimedStatus(data);
  if (claimed === undefined) return { ok: false, reason: "invalid-response", error: `无法解析活动 ${id} 的领取状态` };
  return { ok: true, claimed };
}

function giftSummaryOf(data) {
  let list;
  try {
    list = JSON.parse(typeof data?.giftConfig === "string" ? data.giftConfig : "[]");
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) return "";
  const parts = [];
  for (const gift of list) {
    if (!gift || typeof gift !== "object") continue;
    const amount = nonNegative(gift.tokenAmount);
    if (amount === undefined) continue;
    const model = cleanText(gift.modelName) || "未知模型";
    const until = cleanText(gift.validTime) || "时间未知";
    parts.push(`${model} ${giftTokens(amount)} tokens（至 ${until}）`);
  }
  return parts.join("、");
}

export async function claimActivityOnce(cookies, activityId, { fetchImpl, signal, timeoutMs = ACTIVITY_TIMEOUT_MS } = {}) {
  const id = cleanText(activityId);
  if (!id || id.length > 128) return { ok: false, outcome: "failed", error: "无效的活动 ID" };
  const opts = { fetchImpl, signal, timeoutMs };
  const claim = await callPlatform(cookies, ACX_PATH.claim, { ...opts, method: "POST", body: { activityCode: id } });
  if (!claim.ok && (claim.reason === "expired" || claim.reason === "no-session")) {
    return { ok: false, outcome: "failed", error: claim.error };
  }
  const verify = await querySingleStatus(cookies, id, opts);
  if (verify.ok && verify.claimed === true) {
    const gift = claim.ok ? giftSummaryOf(claim.data) : "";
    return { ok: true, outcome: "claimed", ...(gift ? { giftSummary: gift } : {}) };
  }
  if (!claim.ok && claim.reason === "rejected" && verify.ok && verify.claimed === false) {
    return { ok: false, outcome: "rejected", error: claim.error || "领取被拒绝" };
  }
  if (!verify.ok && (verify.reason === "expired" || verify.reason === "no-session")) {
    return { ok: false, outcome: "failed", error: verify.error };
  }
  return {
    ok: false,
    outcome: "unconfirmed",
    error: claim.ok ? "领取请求已提交，但暂未确认到账" : claim.error || "领取请求已提交，但暂未确认到账",
  };
}

export function couponCodeOf(serial) {
  const text = String(serial ?? "").trim();
  if (!text) return "";
  const cipher = createCipheriv("aes-128-ecb", Buffer.from(COUPON_AES_KEY, "utf8"), null);
  return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString("hex");
}

export async function redeemFixedCoupons(cookies, { serial = "", fetchImpl, signal, timeoutMs = ACTIVITY_TIMEOUT_MS } = {}) {
  const results = [];
  for (const coupon of FIXED_COUPONS) {
    const couponCode = coupon.needsSerial ? couponCodeOf(serial) : "";
    if (coupon.needsSerial && !couponCode) {
      results.push({ activityCode: coupon.activityCode, ok: false, already: false, skipped: true, message: "未配置 BIOS 序列号，跳过序列号券" });
      continue;
    }
    const res = await callPlatform(cookies, ACX_PATH.redeemCoupon, {
      method: "POST",
      body: { activityCode: coupon.activityCode, couponCode },
      fetchImpl,
      signal,
      timeoutMs,
    });
    if (res.ok) results.push({ activityCode: coupon.activityCode, ok: true, already: false, message: "已领取" });
    else if (res.code === "1001") results.push({ activityCode: coupon.activityCode, ok: true, already: true, message: "已领过或当前不可领（1001）" });
    else results.push({ activityCode: coupon.activityCode, ok: false, already: false, message: res.error || "领取失败" });
  }
  return results;
}

export async function claimDaily(cookies, { fetchImpl, serial = "", signal, timeoutMs } = {}) {
  if (!normalizeCookies(cookies)) {
    return { outcome: "ineligible", message: "福利领取需要平台登录会话（账号密码、短信或浏览器 Cookie 登录）" };
  }
  const opts = { fetchImpl, signal, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
  const listed = await fetchPublishedActivities(cookies, opts);
  if (!listed.ok) return { outcome: "failed", message: `活动列表读取失败：${listed.error}` };

  const eligible = listed.activities.filter((activity) => activity.eligible === true);
  const claimedParts = [];
  const failures = [];
  let alreadyCount = 0;
  for (const activity of eligible) {
    const status = await querySingleStatus(cookies, activity.id, opts);
    if (!status.ok) {
      if (status.reason === "expired" || status.reason === "no-session") {
        return { outcome: "failed", message: `活动领取状态查询失败：${status.error}` };
      }
      failures.push(`${activity.name}：${status.error}`);
      continue;
    }
    if (status.claimed === true) {
      alreadyCount += 1;
      continue;
    }
    const result = await claimActivityOnce(cookies, activity.id, opts);
    if (result.ok && result.outcome === "claimed") {
      claimedParts.push(result.giftSummary ? `${activity.name}（${result.giftSummary}）` : activity.name);
    } else {
      failures.push(`${activity.name}：${result.error || result.outcome}`);
    }
  }

  const coupons = await redeemFixedCoupons(cookies, { ...opts, serial });
  const couponWon = coupons.filter((item) => item.ok && !item.already);
  const couponAlready = coupons.filter((item) => item.ok && item.already);
  for (const item of coupons.filter((entry) => !entry.ok && !entry.skipped)) failures.push(`固定券 ${item.activityCode}：${item.message}`);

  const parts = [];
  if (!listed.activities.length) parts.push("当前没有可参与的每日活动");
  else if (!eligible.length) parts.push(`${listed.activities.length} 项活动当前不可参与`);
  if (claimedParts.length) parts.push(`已领取 ${claimedParts.length} 项活动：${claimedParts.join("；")}`);
  if (alreadyCount) parts.push(`${alreadyCount} 项活动今日已领取`);
  if (couponWon.length) parts.push(`固定券已领取 ${couponWon.length} 张`);
  if (couponAlready.length) parts.push(`固定券 ${couponAlready.length} 张已领过`);
  if (failures.length) parts.push(`失败 ${failures.length} 项：${failures.join("；")}`);
  const outcome = failures.length ? "failed" : claimedParts.length || couponWon.length ? "claimed" : "done";
  return { outcome, message: parts.join(" | ") };
}
