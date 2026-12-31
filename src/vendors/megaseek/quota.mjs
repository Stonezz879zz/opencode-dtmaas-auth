// Daily allowance math for MegaSeek, read from the quota headers.
//
// MegaSeek exposes no usage endpoint (GET /v1/models carries no quota
// headers). Responses that reach the quota check carry:
//   x-quota-limit      daily limit in tokens (Free: 100,000,000)
//   x-quota-used       tokens used BEFORE the request that carried it
//   x-quota-remaining  tokens left
//   x-quota-reset      reset instant as Unix *seconds* (not an ISO string)
//
// The window is per UTC day; the ledger adds each request's own
// usage.total_tokens to x-quota-used so the displayed spend is current.

export const DAY_MS = 86_400_000;
export const DAY_SECONDS = 86_400;
export const BASE_DAILY_TOKENS = 100_000_000;
export const WINDOW_NAME = "今日 Tokens（UTC）";

/** A header value as a whole count, or null when absent / invalid. */
export function count(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

export function formatTokens(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n).toLocaleString("en-US") : "";
}

export function nextUtcMidnight(now = Date.now()) {
  return new Date((Math.floor(now / DAY_MS) + 1) * DAY_MS);
}

/**
 * An instant from x-quota-reset: Unix seconds (the documented shape), with
 * ISO strings and millisecond epochs tolerated. A reset in the past is stale
 * (the window has rolled over) and falls back to the coming midnight UTC.
 */
export function resetInstant(value, now = Date.now()) {
  let at = NaN;
  if (typeof value === "number" && Number.isFinite(value)) {
    at = value > 1e12 ? value : value * 1000;
  } else if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      at = n > 1e12 ? n : n * 1000;
    } else {
      at = Date.parse(trimmed);
    }
  }
  return Number.isFinite(at) && at > now ? new Date(at) : nextUtcMidnight(now);
}

/**
 * Builds a Magpie usage window from one response's x-quota-* headers, or
 * undefined when the response carried none. `used` is left out (never 0)
 * when the spend is unknown, because a made-up 0% would attract routing.
 */
export function quotaWindow(headers, now = Date.now()) {
  const get = (name) => (typeof headers?.get === "function" ? headers.get(name) : undefined);
  const limit = count(get("x-quota-limit"));
  const used = count(get("x-quota-used"));
  const remaining = count(get("x-quota-remaining"));
  if (limit === null && used === null && remaining === null) return undefined;

  const total = limit ?? (used !== null && remaining !== null ? used + remaining : null);
  const spent =
    used !== null ? used : total !== null && remaining !== null ? Math.max(0, total - remaining) : null;
  const reset = resetInstant(get("x-quota-reset"), now);

  const window = {
    name: WINDOW_NAME,
    span: DAY_SECONDS,
    unit: "tokens",
    resetsAt: reset.toISOString(),
  };
  if (total !== null) window.limit = total;
  if (spent !== null) window.amount = spent;
  if (total !== null && spent !== null) {
    if (total > 0) window.used = (100 * spent) / total;
  } else if (spent !== null) {
    window.display = `今日已用 ${formatTokens(spent)} tokens（服务端未上报每日上限）`;
  } else if (total !== null) {
    window.display = `每天 ${formatTokens(total)} tokens（服务端未上报今日用量）`;
  } else {
    window.display = `今日还剩 ${formatTokens(remaining)} tokens`;
  }
  return window;
}

/** One ledger entry as a Magpie usage window. */
export function windowFromEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const used = Number(entry.used);
  const limit = Number(entry.limit);
  const window = {
    name: WINDOW_NAME,
    span: DAY_SECONDS,
    resetsAt: entry.resetsAt,
    unit: "tokens",
    amount: Number.isFinite(used) ? used : 0,
  };
  if (Number.isFinite(limit) && limit > 0) {
    window.limit = limit;
    window.used = (100 * window.amount) / limit;
  } else {
    window.display = `今日已用 ${formatTokens(window.amount)} tokens（服务端未上报每日上限）`;
  }
  return window;
}

/** Plan label: the API reports no tier name, so infer only from the limit. */
export function planOf(window) {
  const limit = window?.limit;
  if (!Number.isFinite(limit) || limit <= BASE_DAILY_TOKENS) return "Free";
  return `Raised allowance (${formatTokens(limit)}/day)`;
}

/** Shown when nothing has been counted yet today (no `used`, never routed on). */
export function informationalWindow(now = Date.now()) {
  return {
    name: WINDOW_NAME,
    span: DAY_SECONDS,
    resetsAt: nextUtcMidnight(now).toISOString(),
    unit: "tokens",
    display:
      "每天 1 亿 tokens，UTC 00:00（北京时间 08:00）重置。用量在本地统计，收到 MegaSeek 首次响应后显示真实数值。",
  };
}

export function usageError(message, { secrets = [], signIn = "kept" } = {}) {
  const text = String(message ?? "");
  let clean = text;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) clean = clean.split(secret).join("[redacted]");
  }
  clean = clean.replace(/\s+/g, " ").trim();
  if (clean.length > 500) clean = `${clean.slice(0, 499)}…`;
  return { windows: [], error: clean, signIn };
}
