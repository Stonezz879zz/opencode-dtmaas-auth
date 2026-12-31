// Usage windows and daily voucher check-in for freecode.sh.

import { errorText } from "./auth.mjs";

export function usageWindows(data) {
  const today = data?.today || {};
  const totals = data?.totals || {};
  const windows = [];
  if (typeof today.usedRatio === "number" && Number.isFinite(today.usedRatio)) {
    windows.push({
      name: "今日额度",
      used: Math.max(0, Math.min(100, Math.round(today.usedRatio * 100))),
      ...(today.resetsAt !== undefined ? { resetsAt: today.resetsAt } : {}),
      span: 24 * 3600,
    });
  }
  const display =
    totals.tokens !== undefined && totals.tokens !== null
      ? `${totals.tokens} tokens · ${totals.messages ?? 0} 条消息`
      : undefined;
  return {
    plan: typeof data?.plan === "string" && data.plan.trim() ? data.plan.trim() : "FreeCode",
    ...(display ? { display } : {}),
    windows,
    signIn: "kept",
  };
}

export async function readUsage(client) {
  try {
    const data = await client.usage();
    return usageWindows(data);
  } catch (error) {
    return { windows: [], error: `读取 FreeCode 用量失败：${errorText(error)}`, signIn: "kept" };
  }
}

export async function claimDailyVoucher(client) {
  try {
    const catalog = await client.fundedModels();
    const voucher = catalog.ergoVoucher || {};
    if (voucher.activeVoucher) return { outcome: "done", message: "今日模型凭证已领取" };
    const voucherId = voucher.nextClaimableVoucherId;
    if (!voucherId) return { outcome: "inactive", message: "当前没有可领的模型凭证" };
    const result = await client.claimVoucher(voucherId);
    if (!result.ok) return { outcome: result.status === 409 ? "done" : "inactive", message: "模型凭证当前不可领取" };
    const claimed = result.voucher || {};
    if (claimed.status && claimed.status !== "active") return { outcome: "done", message: "今日模型凭证已领取" };
    return {
      outcome: "claimed",
      ...(claimed.expiresAt ? { message: `模型凭证有效期至 ${claimed.expiresAt}` } : {}),
    };
  } catch (error) {
    return { outcome: "failed", message: `FreeCode 签到失败：${errorText(error)}` };
  }
}
