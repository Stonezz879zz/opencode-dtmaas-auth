// InkStone console credits (墨点) and daily free grant.

import { CONSOLE, CONSOLE_API, USER_AGENT } from "./constants.mjs";

export function consoleHeaders(token, extra = {}) {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/json",
    "accept-language": "zh-CN",
    origin: CONSOLE,
    referer: `${CONSOLE}/token-plan/home`,
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    "user-agent": USER_AGENT,
    ...extra,
  };
}

async function consoleRequest(consoleOrigin, path, token, { method = "GET", body, fetchImpl, timeoutMs = 20_000, signal } = {}) {
  const res = await fetchImpl(`${consoleOrigin}${path}`, {
    method,
    headers: consoleHeaders(token, body === undefined ? {} : { "content-type": "application/json" }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw Object.assign(new Error(json?.msg || json?.message || `端砚控制台 HTTP ${res.status}`), { status: res.status, code: json?.code });
  }
  if (!json || typeof json !== "object") throw new Error("端砚控制台返回非 JSON");
  if (typeof json.code === "number" && json.code !== 0) {
    throw Object.assign(new Error(json.msg || `端砚控制台错误码 ${json.code}`), { status: res.status, code: json.code });
  }
  return json;
}

export function flexNum(value) {
  const n = Number(String(value ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function optionalNum(value) {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

export function compact(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  const s = v.toFixed(2).replace(/\.?0+$/, "");
  return s === "" ? "0" : s;
}

export function isoOf(value) {
  if (value === null || value === undefined || value === "") return undefined;
  if (/^\d+$/.test(String(value).trim())) {
    const n = Number(String(value).trim());
    if (!(n > 0)) return undefined;
    const d = new Date(n > 1e12 ? n : n * 1000);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const d = new Date(String(value).trim().replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function windowsOf(balance) {
  const out = [];
  const usage = balance?.usage_windows ?? {};
  for (const [key, name, span] of [
    ["5h", "5 hours", 5 * 3600],
    ["7d", "7 days", 7 * 24 * 3600],
  ]) {
    const w = usage[key];
    if (!w || w.enabled === false) continue;
    const limit = flexNum(w.limit_credits);
    if (limit <= 0) continue;
    const remaining = optionalNum(w.remaining_credits);
    const usedGiven = optionalNum(w.used_credits);
    const spent = usedGiven !== undefined ? Math.max(0, usedGiven) : remaining !== undefined ? Math.max(0, limit - remaining) : undefined;
    if (spent === undefined) continue;
    const round = (n) => Math.round(n * 100) / 100;
    out.push({
      name,
      used: Math.max(0, Math.min(100, (spent / limit) * 100)),
      display: `${compact(spent)} / ${compact(limit)}`,
      amount: round(spent),
      limit: round(limit),
      unit: "墨点",
      span,
      ...(isoOf(w.next_recover_at) ? { resetsAt: isoOf(w.next_recover_at) } : {}),
    });
  }
  return out;
}

export function packageRows(packages) {
  const items = Array.isArray(packages?.packages)
    ? packages.packages
    : Array.isArray(packages?.items)
      ? packages.items
      : Array.isArray(packages)
        ? packages
        : [];
  const rows = [];
  for (const p of items) {
    const remaining = flexNum(p.remaining_credits);
    const total = optionalNum(p.total_credits);
    const status = String(p.status ?? "").toLowerCase();
    if (remaining <= 0) continue;
    if (status && !["available", "unused"].includes(status)) continue;
    const expiry = isoOf(p.current_cycle?.end_at);
    const name = typeof p.remark === "string" && p.remark.trim() ? p.remark.trim() : typeof p.remark_en === "string" && p.remark_en.trim() ? p.remark_en.trim() : "";
    const spent = total > 0 ? Math.max(0, total - remaining) : undefined;
    rows.push({
      name: name || `墨点包${rows.length + 1}`,
      ...(spent !== undefined ? { used: Math.max(0, Math.min(100, (spent / total) * 100)), amount: Math.round(spent * 100) / 100, limit: Math.round(total * 100) / 100 } : {}),
      display: `剩 ${compact(remaining)}${total > 0 ? ` / ${compact(total)}` : ""}${expiry ? ` · ${expiry.slice(0, 10)} 到期` : ""}`,
      unit: "墨点",
      ...(expiry ? { runsOutAt: expiry, runsOut: Math.round(remaining * 100) / 100 } : {}),
      aside: true,
    });
  }
  return rows;
}

export async function readUsage({ token, consoleOrigin = CONSOLE, fetchImpl, timeoutMs = 20_000, signal }) {
  const opts = { fetchImpl, timeoutMs, signal };
  const [balanceRes, packsRes, userRes] = await Promise.allSettled([
    consoleRequest(consoleOrigin, `${CONSOLE_API}/credits/balance`, token, opts),
    consoleRequest(consoleOrigin, `${CONSOLE_API}/credits/packages`, token, opts),
    consoleRequest(consoleOrigin, `${CONSOLE_API}/users/validate`, token, opts),
  ]);
  if (balanceRes.status === "rejected") {
    const status = balanceRes.reason?.status;
    if (status === 401 || status === 403) {
      return { error: "端砚控制台会话已过期，请重新登录以查看墨点额度", windows: [], signIn: "expired" };
    }
    return { error: `读取墨点余额失败：${balanceRes.reason?.message ?? balanceRes.reason}`, windows: [], signIn: "kept" };
  }
  const balance = balanceRes.value?.data ?? {};
  const packages = packsRes.status === "fulfilled" ? packsRes.value?.data ?? {} : {};
  const user = userRes.status === "fulfilled" ? userRes.value?.data ?? null : null;
  const available = optionalNum(balance.available_credits);
  const packs = flexNum(balance.active_package_count);
  const windows = windowsOf(balance);
  const rows = packageRows(packages);
  if (flexNum(balance.rpm_limit) || flexNum(balance.tpm_limit)) {
    rows.push({ name: "限速", used: 0, display: `${flexNum(balance.rpm_limit) || "—"} RPM · ${flexNum(balance.tpm_limit) || "—"} TPM`, aside: true });
  }
  const name = user ? [user.username, user.nickname, user.name, user.email].find((v) => typeof v === "string" && v.trim()) : undefined;
  return {
    plan: "墨点计划 (Token Plan)",
    ...(name ? { user: name } : {}),
    ...(available !== undefined ? { balance: `${compact(available)} 墨点${packs > 0 ? ` · ${packs} 个可用包` : ""}` } : packs > 0 ? { balance: `${packs} 个可用包` } : {}),
    windows: [...windows, ...rows],
    signIn: "kept",
  };
}

export async function claimFreeGrant({ token, consoleOrigin = CONSOLE, fetchImpl, timeoutMs = 20_000 } = {}) {
  try {
    const res = await consoleRequest(consoleOrigin, `${CONSOLE_API}/users/free-grant`, token, { method: "POST", fetchImpl, timeoutMs });
    if (res?.data?.has_received === false) {
      const reason = res.data.grant_check?.reason;
      return { outcome: "ineligible", message: `端砚未向该账号发放免费墨点${typeof reason === "string" && reason.trim() ? `：${reason.trim().slice(0, 120)}` : ""}` };
    }
    return { outcome: "claimed", message: "已领取端砚每日免费墨点" };
  } catch (error) {
    if (error?.code === -15900) return { outcome: "ineligible", message: "请先在端砚控制台绑定手机号后再领取免费墨点" };
    if (error?.status === 401 || error?.status === 403) return { outcome: "failed", message: "端砚控制台登录已过期，请重新登录", signIn: "expired" };
    return { outcome: "failed", message: `领取失败：${error?.message ?? error}` };
  }
}
