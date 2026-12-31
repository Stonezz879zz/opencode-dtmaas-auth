// Qiniu monthly usage/cost from the API Key billing endpoint, with an
// optional Qiniu AK/SK account balance profile.

import { createHmac } from "node:crypto";

import { BALANCE_URL, COST_QUERY, COST_URL } from "./constants.mjs";

export class AccountError extends Error {
  constructor(message, { signIn = "kept", forbidden = false } = {}) {
    super(message);
    this.name = "AccountError";
    this.signIn = signIn;
    this.forbidden = forbidden;
  }
}

function deadline(signal, timeoutMs = 15_000) {
  const timer = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}

// 配置归一化会剥掉查询串，这里显式补上账单必需的类型参数。
function billURL(costURL) {
  const text = String(costURL ?? "").trim();
  if (!text) return `${COST_URL}${COST_QUERY}`;
  if (/[?&]type=/.test(text)) return text;
  return `${text.replace(/#.*$/, "")}${text.includes("?") ? "&" : "?"}type=month`;
}

export async function readBill({ key, fetchImpl, costURL = COST_URL, timeoutMs = 15_000, signal }) {
  const res = await fetchImpl(billURL(costURL), {
    method: "GET",
    headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    signal: deadline(signal, timeoutMs),
    redirect: "error",
  });
  if (res.status === 401) throw new AccountError("七牛云 API Key 无效或已过期", { signIn: "expired" });
  if (res.status === 403) throw new AccountError("七牛云 API Key 无权查询账单（403）", { forbidden: true });
  if (!res.ok) throw new AccountError(`七牛云账单接口返回 HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  const rows = body?.data?.api_keys === null ? [] : body?.data?.api_keys;
  if (body?.status !== true || !Array.isArray(rows) || rows.length > 1) {
    throw new AccountError("七牛云账单返回格式异常");
  }
  if (rows.length === 0) return null;
  const row = rows[0];
  if (!Number.isSafeInteger(row?.api_key_id) || row.api_key_id <= 0 || !Number.isFinite(row.total_fee)) {
    throw new AccountError("七牛云账单缺少 Key 或费用字段");
  }
  const amounts = new Map();
  if (Array.isArray(row.models)) {
    for (const model of row.models) {
      for (const item of Array.isArray(model?.items) ? model.items : []) {
        const usage = item?.usage;
        if (typeof usage?.unit !== "string" || !usage.unit || !Number.isFinite(usage.count)) continue;
        amounts.set(usage.unit, (amounts.get(usage.unit) ?? 0) + usage.count);
      }
    }
  }
  return { id: Number(row.api_key_id), fee: Number(row.total_fee), amounts };
}

async function readBalance({ fetchImpl, timeoutMs = 15_000, signal }) {
  const ak = process.env.MAGPIE_QINIU_AK?.trim();
  const sk = process.env.MAGPIE_QINIU_SK?.trim();
  if (!ak || !sk) return undefined;
  const target = new URL(BALANCE_URL);
  const type = "application/x-www-form-urlencoded";
  const signed = `GET ${target.pathname}\nHost: ${target.host}\nContent-Type: ${type}\n\n`;
  const digest = createHmac("sha1", sk).update(signed).digest("base64").replaceAll("+", "-").replaceAll("/", "_");
  const res = await fetchImpl(BALANCE_URL, {
    method: "GET",
    redirect: "error",
    signal: deadline(signal, timeoutMs),
    headers: { authorization: `Qiniu ${ak}:${digest}`, "content-type": type },
  });
  if (!res.ok) throw new Error("balance unavailable");
  const body = await res.json().catch(() => null);
  const data = body?.data;
  const raw = data?.available_balance ?? data?.balance;
  if (body?.code !== 0 || !Number.isSafeInteger(raw) || !["CNY", "USD"].includes(data?.currency)) {
    throw new Error("invalid finance response");
  }
  return `${data.currency} ${(raw / 1e8).toFixed(2)}`;
}

export async function accountUsage({ key, fetchImpl, costURL = COST_URL, timeoutMs = 15_000, signal }) {
  try {
    const bill = await readBill({ key, fetchImpl, costURL, timeoutMs, signal });
    const windows = [];
    if (!bill) return { plan: "七牛云（本月暂无用量）", windows: [], signIn: "kept" };
    windows.push({ name: "本月预估费用", display: `¥${bill.fee.toFixed(2)}`, aside: true });
    for (const [unit, value] of bill.amounts) {
      windows.push({ name: `本月用量（${unit}）`, display: `${value.toLocaleString("en-US")} ${unit}`, aside: true });
    }
    let balance;
    try {
      balance = await readBalance({ fetchImpl, timeoutMs, signal });
    } catch {
      windows.push({ name: "七牛云账户余额", display: "余额不可用", aside: true });
    }
    return { plan: `七牛云 · Key ID ${bill.id}`, windows, ...(balance ? { balance } : {}), signIn: "kept" };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "七牛云账单读取失败",
      windows: [],
      signIn: error instanceof AccountError ? error.signIn : "kept",
    };
  }
}
