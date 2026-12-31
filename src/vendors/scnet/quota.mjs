// SCNet free-credit statistics and usage windows.

import { ACX_PATH, DEFAULT_MODEL_ID } from "./constants.mjs";
import { acx, isSessionError, normalizeCookies, ScnetError } from "./http.mjs";

const CREDIT_TIMEOUT_MS = 15_000;

function strictNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function nonNegative(value) {
  const parsed = strictNumber(value);
  return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function cleanText(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function parsePlatformTimestamp(raw) {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  const zoneless = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text);
  const ms = Date.parse(zoneless ? `${text.replace(" ", "T")}+08:00` : text);
  return Number.isFinite(ms) ? ms : undefined;
}

export function parseClaimedStatus(entry) {
  if (typeof entry === "boolean") return entry;
  if (!entry || typeof entry !== "object") return undefined;
  if (entry.status === 0) return false;
  if (entry.status === 20) return true;
  return undefined;
}

const round2 = (n) => Math.round(n * 100) / 100;
const clampPercent = (n) => Math.max(0, Math.min(100, round2(n)));
const grouped = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");

export function humanTokens(n) {
  const value = Number(n) || 0;
  if (value >= 1e8) return `${(value / 1e8).toFixed(2).replace(/\.?0+$/, "")} 亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(1).replace(/\.0$/, "")} 万`;
  return String(value);
}

function callPlatform(cookies, path, { method = "POST", body, fetchImpl, signal, timeoutMs } = {}) {
  if (!normalizeCookies(cookies)) return Promise.resolve({ ok: false, reason: "no-session", error: "还没有平台登录会话" });
  return acx(cookies, path, { method, body, fetchImpl, signal, timeoutMs })
    .then(({ data }) => ({ ok: true, data }))
    .catch((error) => {
      if (isSessionError(error)) return { ok: false, reason: "expired", error: "平台登录会话已过期，请重新登录" };
      if (error instanceof ScnetError) {
        const code = String(error.code ?? "");
        return { ok: false, reason: code ? "rejected" : "invalid-response", code, error: error.message };
      }
      return { ok: false, reason: "network", error: error?.message ?? String(error) };
    });
}

async function resolveAccountId(cookies, opts) {
  let lastFailure;
  const status = await callPlatform(cookies, ACX_PATH.accountStatus, { ...opts, method: "GET" });
  if (!status.ok) {
    if (status.reason === "expired" || status.reason === "no-session") return status;
    lastFailure = status;
  } else {
    const id = String(status.data?.accountId ?? "").trim();
    if (id) return { ok: true, accountId: id };
  }
  const groups = await callPlatform(cookies, ACX_PATH.groupList, { ...opts, method: "GET" });
  if (!groups.ok) {
    if (groups.reason === "expired" || groups.reason === "no-session") return groups;
    lastFailure = groups;
  } else {
    const rows = Array.isArray(groups.data) ? groups.data : Array.isArray(groups.data?.list) ? groups.data.list : [];
    const leader = rows.find((row) => row && row.isGroupLeader === "Leader") ?? rows[0];
    const id = String(leader?.accountId ?? "").trim();
    if (id) return { ok: true, accountId: id };
  }
  const cluster = await callPlatform(cookies, ACX_PATH.clusterUser, { ...opts, method: "GET" });
  if (!cluster.ok) {
    if (cluster.reason === "expired" || cluster.reason === "no-session") return cluster;
    lastFailure = cluster;
  } else {
    const rows = Array.isArray(cluster.data) ? cluster.data : Array.isArray(cluster.data?.list) ? cluster.data.list : [];
    const id = String(rows[0]?.accountId ?? "").trim();
    if (id) return { ok: true, accountId: id };
  }
  return lastFailure ?? { ok: false, reason: "invalid-response", error: "三个来源都读不到账号 ID" };
}

export async function fetchCreditStatistics(cookies, { fetchImpl, signal, timeoutMs = CREDIT_TIMEOUT_MS } = {}) {
  if (!normalizeCookies(cookies)) return { ok: false, reason: "no-session", error: "还没有平台登录会话" };
  const opts = { fetchImpl, signal, timeoutMs };
  const account = await resolveAccountId(cookies, opts);
  if (!account.ok) return account;
  const stat = await callPlatform(cookies, ACX_PATH.creditList, {
    ...opts,
    method: "POST",
    body: { accountId: account.accountId },
  });
  if (!stat.ok) return stat;
  const rows = Array.isArray(stat.data?.records)
    ? stat.data.records
    : Array.isArray(stat.data?.list)
      ? stat.data.list
      : null;
  if (!rows) return { ok: false, reason: "invalid-response", error: "免费额度统计缺少 records/list 数组" };
  const activeList = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || row.status !== "enable") continue;
    const balance = nonNegative(row.balance);
    const purchaseCount = nonNegative(row.purchaseCount);
    if (balance === undefined || purchaseCount === undefined) continue;
    activeList.push({
      model: cleanText(row.resourceId) || "未知模型",
      balance,
      purchaseCount,
      expireTime: cleanText(row.expireTime),
    });
  }
  const target = DEFAULT_MODEL_ID.trim().toLowerCase();
  let totalBalance = 0;
  let totalPurchaseCount = 0;
  let scnetMaxBalance = 0;
  let earliestScnetMaxExpiryMs;
  for (const item of activeList) {
    totalBalance += item.balance;
    totalPurchaseCount += item.purchaseCount;
    if (item.model.trim().toLowerCase() !== target) continue;
    scnetMaxBalance += item.balance;
    if (item.balance > 0) {
      const ms = parsePlatformTimestamp(item.expireTime);
      if (ms !== undefined && (earliestScnetMaxExpiryMs === undefined || ms < earliestScnetMaxExpiryMs)) {
        earliestScnetMaxExpiryMs = ms;
      }
    }
  }
  return {
    ok: true,
    credits: {
      activeList,
      totalBalance,
      totalPurchaseCount,
      totalUsed: Math.max(0, totalPurchaseCount - totalBalance),
      scnetMaxBalance,
      earliestScnetMaxExpiryMs,
    },
  };
}

function usageWindow(name, left, total, earliestMs, extra = {}) {
  const used = clampPercent(total > 0 ? (100 * (total - left)) / total : 0);
  const amount = Math.max(0, Math.round(left));
  const limit = Math.max(1, Math.round(total));
  return {
    name,
    ...extra,
    unit: "tokens",
    used,
    amount,
    limit,
    display: `${grouped(amount)} / ${grouped(limit)} tokens · 剩余 ${round2(100 - used)}%`,
    ...(earliestMs !== undefined && earliestMs > 0 ? { runsOutAt: new Date(earliestMs).toISOString() } : {}),
  };
}

export function buildUsage(credits) {
  const rows = Array.isArray(credits?.activeList) ? credits.activeList : [];
  const groups = new Map();
  for (const row of rows) {
    const purchase = nonNegative(row?.purchaseCount);
    if (purchase === undefined || purchase <= 0) continue;
    const balance = nonNegative(row?.balance) ?? 0;
    const label = cleanText(row?.model) || "未知模型";
    const key = label.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { label, key, balance: 0, purchase: 0, earliestMs: undefined };
      groups.set(key, group);
    }
    group.balance += balance;
    group.purchase += purchase;
    if (balance > 0) {
      const ms = parsePlatformTimestamp(row?.expireTime);
      if (ms !== undefined && (group.earliestMs === undefined || ms < group.earliestMs)) group.earliestMs = ms;
    }
  }
  if (!groups.size) return { windows: [], balance: "" };
  const target = DEFAULT_MODEL_ID.trim().toLowerCase();
  let totalLeft = 0;
  let totalAll = 0;
  let earliestAll;
  for (const group of groups.values()) {
    totalLeft += group.balance;
    totalAll += group.purchase;
    if (group.earliestMs !== undefined && (earliestAll === undefined || group.earliestMs < earliestAll)) {
      earliestAll = group.earliestMs;
    }
  }
  const perModel = [...groups.values()].sort((a, b) => {
    const aDefault = a.key === target;
    const bDefault = b.key === target;
    if (aDefault !== bDefault) return aDefault ? -1 : 1;
    const usedOf = (g) => clampPercent(g.purchase > 0 ? (100 * (g.purchase - g.balance)) / g.purchase : 0);
    return usedOf(b) - usedOf(a);
  });
  const windows = [
    usageWindow("免费额度合计", totalLeft, totalAll, earliestAll, { aside: true }),
    ...perModel.map((g) => usageWindow(`${g.label} 免费额度`, g.balance, g.purchase, g.earliestMs, { models: [g.label] })),
  ];
  const usedAll = Math.max(0, totalAll - totalLeft);
  return {
    windows,
    balance: `可用 ${humanTokens(totalLeft)} / ${humanTokens(totalAll)}（已用 ${humanTokens(usedAll)}）`,
  };
}
