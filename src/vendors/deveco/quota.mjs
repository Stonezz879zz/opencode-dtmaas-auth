// DevEco Code credits / quota usage.

export function windowsFromCredit(body) {
  const num = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));
  const balance = num(body?.data?.availableCredit);
  if (!Number.isFinite(balance)) throw new Error("DevEco Code 未返回积分余额");
  const used = num(body?.data?.totalUsedCredit);
  const total = num(body?.data?.totalGrantedCredit);
  return {
    plan: "DevEco Code",
    windows: [
      {
        name: "Credits",
        balance: Math.max(0, balance),
        unit: "credits",
        ...(Number.isFinite(used) && Number.isFinite(total) && total > 0
          ? { display: `${used} / ${total} used · ${balance} left` }
          : {}),
      },
    ],
    signIn: "kept",
  };
}

export function parseResetTime(value) {
  if (typeof value !== "string") return NaN;
  const text = value.trim();
  if (!text) return NaN;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    const normalized = text.replace(" ", "T") + (text.length === 16 ? ":00" : "");
    return Date.parse(`${normalized}+08:00`);
  }
  return Date.parse(text);
}

export function windowsFromQuota(quota) {
  const windows = [];
  for (const [key, name] of [["userHourly", "Hourly"], ["userWeekly", "Weekly"], ["userMonthly", "Monthly"]]) {
    const w = quota?.data?.[key];
    if (!w?.enabled) continue;
    const u = Object.values(w.usage ?? {})[0];
    if (!u || !(Number(u.total) > 0)) continue;
    const at = parseResetTime(w.nextResetTime);
    windows.push({
      name,
      used: Math.min(100, (Number(u.used) / Number(u.total)) * 100),
      amount: Number(u.used),
      limit: Number(u.total),
      ...(Number.isFinite(at) ? { resetsAt: new Date(at).toISOString() } : {}),
    });
  }
  if (!windows.length) throw new Error("DevEco Code 未返回可用额度窗口");
  return { plan: "DevEco Code", windows, signIn: "kept" };
}

export async function readUsage({ studio, access, fetchImpl, timeoutMs = 15_000 }) {
  const post = (path, headers = {}) =>
    fetchImpl(`${studio}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, lang: "cn", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
  const res = await post("/codeGenie/credit/query", { "Content-Type": "application/json;charset=UTF-8" });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (body?.code === 401 || body?.errorCode === 4016 || body?.errorCode === 5002) {
    return { windows: [], error: "DevEco Code 拒绝了这次登录，请重新登录华为账号", signIn: "expired" };
  }
  const notBuilt = res.status === 404 || res.status === 501 || (res.status === 401 && body?.code === 124002);
  const disabled = res.status === 200 && body?.code === 409;
  if (!notBuilt && !disabled) {
    if (res.status !== 200 || body?.code !== 200) {
      return { windows: [], error: body?.message || `DevEco Code 积分接口 HTTP ${res.status}`, signIn: "kept" };
    }
    try {
      return windowsFromCredit(body);
    } catch (error) {
      return { windows: [], error: error.message, signIn: "kept" };
    }
  }
  // Credits not enabled: hourly / weekly / monthly quota windows.
  try {
    const q = await post("/sse/codeGenie/queryUsageQuota", { "Content-Type": "application/json", "Chat-Id": crypto.randomUUID().replace(/-/g, "") });
    let quota = null;
    try {
      quota = await q.json();
    } catch {
      quota = null;
    }
    if (!q.ok) throw new Error(`DevEco Code 额度接口 HTTP ${q.status}`);
    return windowsFromQuota(quota);
  } catch (error) {
    return { windows: [], error: `读取额度失败：${error?.message ?? error}`, signIn: "kept" };
  }
}
