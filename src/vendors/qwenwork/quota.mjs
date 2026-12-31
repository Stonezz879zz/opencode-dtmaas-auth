// QwenWork account quota / credits reading.
//
// Both sites expose GET /api/v1/adapter/user/account-context and
// GET /api/v1/adapter/user/wallets with a plain `Authorization: Bearer <token>`
// (no COSY envelope). account-context's quota.remaining is clamped at 0 and can
// be missing for personal free plans, especially on the international site, so
// wallets buckets (daily / monthly / longterm credits, which may be decimals
// and even slightly negative after overuse) are the authoritative balance.

import { isObject } from "../../shared/util.mjs";

export const ACCOUNT_CONTEXT_PATH =
  "/api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing";
export const USER_WALLETS_PATH = "/api/v1/adapter/user/wallets";
export const WINDOW_NAME = "积分余额";

/** Parses a finite decimal (may be negative), preserving up to 4 decimals. */
function decimalOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatCredits(value) {
  const n = decimalOrNull(value);
  return n === null ? "0" : String(n);
}

function readBucket(data, key) {
  const bucket = isObject(data[key]) ? data[key] : null;
  if (!bucket) return null;
  return decimalOrNull(bucket.total_balance ?? bucket.totalBalance ?? bucket.balance);
}

/** Extracts daily / monthly / longterm credit buckets from a wallets payload. */
export function parseWallets(payload) {
  const data = isObject(payload?.data) ? payload.data : (isObject(payload) ? payload : {});
  const daily = readBucket(data, "daily_credits");
  const monthly = readBucket(data, "monthly_credits");
  const longterm = readBucket(data, "longterm_credits");
  const available = daily !== null || monthly !== null || longterm !== null;
  const balance = available ? (daily ?? 0) + (monthly ?? 0) + (longterm ?? 0) : null;
  return {
    daily,
    monthly,
    longterm,
    balance: decimalOrNull(balance),
    available,
  };
}

export function windowsFromContext(payload, { site, wallets } = {}) {
  const data = isObject(payload?.data) ? payload.data : (isObject(payload) ? payload : {});
  const quota = isObject(data.quota) ? data.quota : {};
  const plan = isObject(data.plan) ? data.plan : {};
  const remaining = decimalOrNull(quota.remaining ?? quota.remaining_quota ?? quota.left);
  const total = decimalOrNull(quota.total ?? quota.total_quota ?? quota.limit);
  const used = decimalOrNull(quota.used ?? quota.used_quota);
  const amount = used ?? (total !== null && remaining !== null ? Math.max(0, total - remaining) : null);
  const planName = typeof plan.name === "string" && plan.name.trim() ? plan.name.trim() : "Free";

  const walletInfo = parseWallets(wallets);
  if (!walletInfo.available && amount === null && total === null && remaining === null) {
    return {
      plan: planName,
      windows: [
        {
          name: WINDOW_NAME,
          unit: "credits",
          display: `${site.shortName}：服务端未返回积分明细，请打开 ${site.website} 查看账户余额。`,
        },
      ],
    };
  }

  const window = { name: WINDOW_NAME, unit: "credits" };
  let display = `${site.shortName} 积分`;

  if (walletInfo.available) {
    // Wallet total_balance can carry a tiny negative residue after overuse
    // (e.g. -0.0021). QwenWork's UI reports available credits as non-negative,
    // so clamp the display while keeping the raw values in parseWallets().
    const shown = (value) => Math.max(0, value ?? 0);
    const balance = shown(walletInfo.balance);
    const parts = [
      `每日 ${formatCredits(shown(walletInfo.daily))}`,
      `每月 ${formatCredits(shown(walletInfo.monthly))}`,
      `长期 ${formatCredits(shown(walletInfo.longterm))}`,
    ];
    window.balance = balance;
    window.balanceText = formatCredits(balance);
    display = `积分余额 ${formatCredits(balance)} 积分（${parts.join(" · ")}）`;
  } else {
    if (total !== null) window.limit = total;
    if (amount !== null) {
      window.amount = amount;
      if (total !== null && total > 0) window.used = (100 * amount) / total;
    }
    if (amount !== null) {
      display = total !== null
        ? `已用 ${formatCredits(amount)} / ${formatCredits(total)} 积分`
        : `已用 ${formatCredits(amount)} 积分`;
    } else if (remaining !== null) {
      display = total !== null
        ? `剩余 ${formatCredits(remaining)} / ${formatCredits(total)} 积分`
        : `剩余 ${formatCredits(remaining)} 积分`;
    }
  }
  window.display = display;
  return { plan: planName, windows: [window] };
}

async function fetchAdapterJson(pathname, { credential, gateway, fetchImpl = globalThis.fetch, timeoutMs = 20_000, signal }) {
  const url = `${gateway.replace(/\/+$/, "")}${pathname}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener?.("abort", onAbort, { once: true });
  const combined = signal ? AbortSignal.any?.([signal, controller.signal]) ?? controller.signal : controller.signal;
  try {
    const response = await fetchImpl(url, {
      headers: {
        authorization: `Bearer ${credential.token}`,
        accept: "application/json",
      },
      signal: combined,
      redirect: "error",
    });
    const text = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      const error = new Error(`QwenWork 登录已失效（HTTP ${response.status}）：${text.slice(0, 200)}`);
      error.kind = "auth";
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`QwenWork 额度读取失败（HTTP ${response.status}）：${text.slice(0, 200)}`);
      error.kind = "upstream";
      error.status = response.status;
      throw error;
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      const error = new Error("QwenWork 额度响应不是合法 JSON");
      error.kind = "upstream";
      throw error;
    }
  } catch (error) {
    if (error?.name === "AbortError" && !signal?.aborted) {
      const timeout = new Error("QwenWork 额度读取超时");
      timeout.kind = "upstream";
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}

export async function fetchAccountContext(options) {
  return fetchAdapterJson(ACCOUNT_CONTEXT_PATH, options);
}

/** Wallets may be absent on older deployments (404) — callers fall back to account-context. */
export async function fetchWallets(options) {
  try {
    return await fetchAdapterJson(USER_WALLETS_PATH, options);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

/**
 * Fetches account-context and wallets in parallel. A wallets failure (including
 * auth failure on older gateways) never breaks usage: account-context alone is
 * still returned; account-context failures surface normally.
 */
export async function fetchAccountOverview(options) {
  const [contextResult, walletsResult] = await Promise.allSettled([
    fetchAccountContext(options),
    fetchWallets(options),
  ]);
  if (contextResult.status === "rejected") throw contextResult.reason;
  const wallets = walletsResult.status === "fulfilled" ? walletsResult.value : null;
  return { payload: contextResult.value, wallets };
}

export function usageError(message, { signIn = "kept" } = {}) {
  return { windows: [], error: String(message ?? "").slice(0, 500), signIn };
}
