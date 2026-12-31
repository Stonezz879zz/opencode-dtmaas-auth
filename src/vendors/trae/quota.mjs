// Usage (credits / dollar entitlements) and daily check-in for Trae realms.

import { ideHeaders, lapsedCode, ugHeaders } from "./auth.mjs";
import { ugDevice } from "./device.mjs";
import { authHostOf } from "./config.mjs";
import { whenOf } from "./auth.mjs";

const round = (n) => Math.round(n * 100) / 100;

export function creditsOf(payload, now = Date.now(), plans = []) {
  let limit = 0;
  let used = 0;
  let unlimited = false;
  let soonest = 0;
  let free = false;
  const paid = new Set((Array.isArray(plans) ? plans : []).filter(([, id]) => id !== 0).map(([type]) => type));
  for (const p of payload?.user_entitlement_pack_list ?? []) {
    const info = p?.entitlement_base_info ?? {};
    const l = Number(info?.quota?.credits_limit);
    if (!Number.isFinite(l)) continue;
    const u = Number(p?.usage?.credits_amount) || 0;
    if (l === -1) unlimited = true;
    else if (l >= 0) limit += l;
    if (u > 0) used += u;
    const end = whenOf(info.end_time ?? info.expire_time ?? p.end_time);
    if (end && end > now && l !== 0 && (l === -1 || u < l)) {
      soonest = soonest ? Math.min(soonest, end) : end;
      if (l > 0 && info.charge_amount !== undefined && info.charge_amount !== null && Number(info.charge_amount) === 0 && !paid.has(Number(info.product_type))) {
        free = true;
      }
    }
  }
  return { limit, used, unlimited, until: soonest, free };
}

export function dollarOf(payload) {
  const pack = (payload?.user_entitlement_pack_list ?? []).find((p) => p?.usage || p?.entitlement_base_info?.quota);
  const quota = pack?.entitlement_base_info?.quota;
  if (!pack || !quota) return null;
  const basic = Number(quota.basic_usage_limit) || 0;
  const bonus = Number(quota.bonus_usage_limit) || 0;
  const used = Number(pack.usage?.basic_usage_amount) || 0;
  const usedBonus = Number(pack.usage?.bonus_usage_amount) || 0;
  const end = whenOf(pack.entitlement_base_info.end_time);
  return { plan: String(pack.display_desc ?? ""), total: basic + bonus, used: used + usedBonus, end };
}

export function windowsFromCredits(c, plan, signIn = "kept") {
  const windows = [];
  if (!c.unlimited && c.limit > 0) {
    windows.push({
      name: "Credits",
      used: Math.max(0, Math.min(100, round((c.used / c.limit) * 100))),
      display: `${round(c.used)} / ${round(c.limit)}`,
      amount: round(c.used),
      limit: round(c.limit),
      unit: "credits",
      ...(c.until ? { resetsAt: new Date(c.until).toISOString() } : {}),
      ...(c.free ? { free: true } : {}),
    });
  }
  return {
    plan: plan || "Free",
    ...(c.unlimited ? { balance: "unlimited" } : {}),
    windows,
    signIn,
  };
}

export async function readUsage(auth, site, options = {}, { fetchImpl = fetch, timeoutMs = 20_000, now = () => Date.now() } = {}) {
  const host = site.usage.host(site, auth);
  const res = await fetchImpl(`${host}${site.usage.path}`, {
    method: "POST",
    headers: ideHeaders(auth, site, { Accept: "application/json" }),
    body: JSON.stringify(site.usage.body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const code = payload?.code ?? payload?.error?.code ?? "";
  if (res.status === 401 || lapsedCode(code, site)) {
    return { error: `${auth.name || auth.uid || site.id}: ${site.realm} 登录已过期，请重新登录`, signIn: "expired", user: auth.name };
  }
  if (!res.ok || (code !== "" && String(code) !== "0" && String(code) !== "200")) {
    const message = payload?.message ?? payload?.error?.message ?? text.slice(0, 160);
    return { error: `${site.realm} ${site.usage.kind} 读取失败：${message || `HTTP ${res.status}`}`, signIn: "kept", user: auth.name };
  }
  if (site.usage.kind === "credits") {
    const c = creditsOf(payload, now(), site.plans);
    return { ...windowsFromCredits(c, null, "kept"), ...(auth.name ? { user: auth.name } : {}) };
  }
  const d = dollarOf(payload);
  if (!d) return { error: `${site.realm} 用量：响应里没有权益包`, signIn: "kept", user: auth.name };
  const total = d.total;
  const used = d.used;
  const w = { name: "Dollar Usage", used: total > 0 ? round(Math.max(0, Math.min(100, (used / total) * 100))) : 0, amount: round(used), limit: round(total), unit: "usd" };
  if (d.end) w.resetsAt = new Date(d.end).toISOString();
  return { plan: d.plan || "Free", user: auth.name, windows: [w], signIn: "kept" };
}

function statusError(payload, text) {
  const code = String(payload?.code ?? "");
  return { code, message: payload?.message ?? (text || "").slice(0, 160) };
}

export async function runCheckin(auth, site, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  if (!site.checkin) return { outcome: "inactive", message: `${site.realm} 没有每日签到` };
  const host = authHostOf(auth, site);
  const checkinAuth = { ...auth, deviceId: ugDevice(auth) };
  const call = async (path) => {
    const res = await fetchImpl(`${host}${path}`, {
      method: "POST",
      headers: ugHeaders(checkinAuth, site, { Accept: "application/json" }),
      body: JSON.stringify({ req_source: 1 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => "");
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { message: text };
    }
    return { res, payload, text };
  };

  const first = await call(site.checkin.status);
  const firstErr = statusError(first.payload, first.text);
  if (first.res.status === 401 || lapsedCode(firstErr.code, site)) {
    return { outcome: "failed", message: firstErr.message || "Trae 登录已失效，请重新登录", signIn: "expired" };
  }
  if (first.res.status !== 200 || (firstErr.code && firstErr.code !== "0")) {
    return { outcome: "failed", message: firstErr.message || `签到状态 HTTP ${first.res.status}` };
  }
  const body = first.payload || {};
  if (body.checked_in) return { outcome: "done", ...(Number(body.credits) > 0 ? { credit: Number(body.credits) } : {}) };
  if (!body.enable) return { outcome: "inactive", message: "Trae 签到当前未开启" };

  const claim = await call(site.checkin.claim);
  const claimErr = statusError(claim.payload, claim.text);
  if (claim.res.status === 401 || lapsedCode(claimErr.code, site)) {
    return { outcome: "failed", message: claimErr.message || "Trae 登录已失效，请重新登录", signIn: "expired" };
  }
  if (claimErr.code === "9095") return { outcome: "ineligible", message: `${claimErr.message || "今天已经签到过"} (9095)` };
  if (claimErr.code === "9074") {
    return { outcome: "ineligible", message: `${claimErr.message || "Trae 未接受该设备的签到请求"} (9074) — 设备或账号当天被拒` };
  }
  if (claim.res.status !== 200 || (claimErr.code && claimErr.code !== "0")) {
    return { outcome: "failed", message: claimErr.message || `签到 HTTP ${claim.res.status}` };
  }
  const verify = await call(site.checkin.status);
  const verifyCode = String(verify.payload?.code ?? "");
  if (verify.res.status === 200 && verify.payload?.checked_in) {
    const credit = Number(verify.payload?.credits ?? 0);
    return { outcome: "claimed", ...(credit > 0 ? { credit } : {}), message: credit > 0 ? `今日签到成功，获得 ${credit} credits` : "今日签到成功" };
  }
  if (verifyCode === "9095" || verifyCode === "9074") {
    return { outcome: "ineligible", message: `今日签到被拒绝（${verifyCode}）` };
  }
  return { outcome: "ineligible", message: "领取请求已提交，但复查状态仍未签到" };
}
