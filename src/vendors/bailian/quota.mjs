// Bailian usage/quota mapping and auth.usage implementation.
//
// Bailian sk- API keys have no balance/quota endpoint. What we can show:
//   - Coding Plan (sk-sp- against coding.* host): plan limits (informational);
//   - optional Alibaba Cloud AccessKey: BSS QueryAccountBalance account balance.

import { CODING_PLAN_LIMITS, NO_QUOTA_HELP } from "./constants.mjs";
import { aliyunAccessKeyOf, keyOf } from "./auth.mjs";
import { isCodingPlanAuth } from "./config.mjs";
import { BailianError, sanitizeMessage, toNumber } from "./http.mjs";
import { queryAccountBalance } from "./aliyun.mjs";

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

export function formatMoney(value, currency = "CNY") {
  const amount = formatAmount(value);
  if (!amount) return "";
  const code = String(currency ?? "").trim().toUpperCase();
  if (code === "CNY" || code === "RMB") return `¥${amount}`;
  if (code === "USD") return `$${amount}`;
  if (code === "JPY") return `JP¥${amount}`;
  return code ? `${code} ${amount}` : amount;
}

export function codingPlanWindow() {
  const limits = CODING_PLAN_LIMITS;
  return {
    name: "Coding Plan 限额",
    aside: true,
    display:
      `5 小时 ${limits.fiveHourRequests.toLocaleString("en-US")} 次请求 · 每周 ${limits.weeklyRequests.toLocaleString("en-US")} 次 · ` +
      `每月 ${limits.monthlyRequests.toLocaleString("en-US")} 次（实际余量以百炼控制台为准）`,
  };
}

export function balanceWindow(balance) {
  if (!balance || typeof balance !== "object") return null;
  const available = toNumber(balance.availableAmount) ?? toNumber(balance.availableCashAmount);
  if (available === undefined) return null;
  const currency = String(balance.currency ?? "").trim().toUpperCase();
  const parts = [`可用额度 ${formatMoney(available, currency)}`];
  const cash = toNumber(balance.availableCashAmount);
  if (cash !== undefined && cash !== available) parts.push(`现金 ${formatMoney(cash, currency)}`);
  const credit = toNumber(balance.creditAmount);
  if (credit !== undefined && credit > 0) parts.push(`信控 ${formatMoney(credit, currency)}`);
  return {
    name: "阿里云账户余额",
    aside: true,
    display: `${parts.join(" · ")}（阿里云账户，不含代金券与储值卡）`,
  };
}

/** Pure mapping used by readUsage and tests. */
export function usageFromData({ balance = null, coding = false } = {}) {
  const windows = [];
  if (coding) windows.push(codingPlanWindow());
  const win = balanceWindow(balance);
  if (win) windows.push(win);
  return {
    plan: coding ? "Coding Plan" : "按量付费",
    windows,
  };
}

export function usageError(message, { secrets = [], signIn = "kept" } = {}) {
  return {
    windows: [],
    error: sanitizeMessage(message, secrets, 500),
    signIn,
  };
}

/**
 * auth.usage hook implementation.
 */
export async function readUsage(
  getAuth,
  { fetchImpl, readOptions, now = () => Date.now(), signal } = {},
) {
  let auth;
  try {
    auth = await getAuth();
  } catch (error) {
    return usageError(`读取阿里云百炼账号失败：${error?.message ?? error}`);
  }
  const apiKey = keyOf(auth);
  if (!auth || auth.type !== "api" || !apiKey) return usageError("未登录阿里云百炼，请先添加 API Key。");

  const options = readOptions();
  const coding = isCodingPlanAuth(auth, options);
  const accessKey = aliyunAccessKeyOf(auth);
  const secrets = [apiKey, accessKey.accessKeySecret, accessKey.securityToken].filter(Boolean);
  const windows = [];
  const errors = [];

  if (coding) windows.push(codingPlanWindow());

  if (accessKey.accessKeyId && accessKey.accessKeySecret) {
    try {
      const balance = await queryAccountBalance({
        fetchImpl,
        endpoint: options.bssEndpoint,
        accessKeyId: accessKey.accessKeyId,
        accessKeySecret: accessKey.accessKeySecret,
        securityToken: accessKey.securityToken,
        timeoutMs: options.timeoutMs,
        signal,
        now,
      });
      const win = balanceWindow(balance);
      if (win) windows.push(win);
      else errors.push(new BailianError("阿里云 BSS 返回的余额字段为空", { kind: "format" }));
    } catch (error) {
      if (error?.name === "AbortError" && error?.kind === "abort") {
        return usageError("额度读取已取消。", { secrets, signIn: "kept" });
      }
      const prefix =
        error?.kind === "aliyun_auth"
          ? "阿里云 AccessKey 无效或签名校验失败"
          : error?.kind === "aliyun_permission"
            ? "阿里云 AccessKey 无权读取账户余额（需要 bss:DescribeAcccount，建议只读 AliyunBSSReadOnlyAccess）"
            : "阿里云账户余额读取失败";
      errors.push(new BailianError(`${prefix}：${error?.message ?? error}`, {
        kind: error?.kind,
        code: error?.code,
        cause: error,
      }));
    }
  }

  if (windows.length) {
    const mapped = usageFromData({ coding });
    // usageFromData(coding=true) already includes the Coding Plan window; append the live balance window.
    const balanceWin = windows.find((win) => win.name === "阿里云账户余额");
    if (balanceWin) mapped.windows.push(balanceWin);
    if (errors.length) mapped.error = sanitizeMessage(errors[0].message, secrets, 500);
    return { ...mapped, signIn: "kept" };
  }

  if (errors.length) return usageError(errors[0].message, { secrets, signIn: "kept" });
  return usageError(NO_QUOTA_HELP, { secrets: [apiKey], signIn: "kept" });
}
