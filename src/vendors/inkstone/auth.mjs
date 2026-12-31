// Credential helpers for the InkStone provider: an optional TokenPlan API Key
// (for model calls) plus an optional console `uaa-token` (for credits and the
// free daily grant).

export function normalizeApiKey(value) {
  let s = String(value ?? "").trim();
  if (/^bearer\s+/i.test(s)) s = s.replace(/^bearer\s+/i, "");
  return s.replace(/^["'`]|["'`]$/g, "").trim();
}

export function normalizeToken(value) {
  let s = String(value ?? "").trim();
  s = s.replace(/^cookie:\s*/i, "");
  s = s.replace(/^["']|["']$/g, "");
  for (const part of s.split(";")) {
    const item = part.trim();
    if (/^uaa-token=/i.test(item)) return item.slice(item.indexOf("=") + 1).trim();
  }
  if (s.includes("=")) return "";
  return s;
}

export function apiKeyOf(auth) {
  if (!auth) return "";
  const raw = auth.key ?? auth.apiKey ?? auth.access ?? auth.metadata?.apiKey ?? "";
  return normalizeApiKey(raw);
}

export function uaaTokenOf(auth) {
  if (!auth) return "";
  const metadata = auth.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const candidates = [metadata.uaaToken, auth.uaaToken, auth.cookie, metadata.cookie];
  for (const candidate of candidates) {
    const token = normalizeToken(candidate);
    if (token) return token;
  }
  return "";
}

export function keyTokenValid(token) {
  return typeof token === "string" && token.length >= 8;
}

function cookieHeaderOf({ token, cookieHeader }) {
  const raw = String(cookieHeader ?? "").trim();
  if (/uaa-token=/i.test(raw)) return raw;
  const value = String(token ?? "").trim() || normalizeToken(raw);
  return value ? `uaa-token=${value}` : "";
}

function idempotencyKey() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return `magpie-${c.randomUUID()}`;
  return `magpie-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 通过控制台会话（uaa-token Cookie）自动获取或创建 TokenPlan API Key。
 * 控制台只回传 masked_key，所以拿不到明文时删除旧的 Magpie-Login Key 再新建一把。
 */
export async function createApiKeyIfMissing({ token, cookieHeader, consoleOrigin = "https://discovery.intern-ai.org.cn", fetchImpl = globalThis.fetch, timeoutMs = 20000, name = "Magpie-Login", rotate = false } = {}) {
  const cookie = cookieHeaderOf({ token, cookieHeader });
  if (!cookie) return { created: false, error: "缺少控制台 Cookie（uaa-token）" };
  const base = consoleOrigin;
  const headers = {
    Cookie: cookie,
    accept: "application/json",
    "content-type": "application/json",
    origin: base,
    referer: `${base}/token-plan/home`,
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
  };
  const request = (path, init = {}) =>
    fetchImpl(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  try {
    const listRes = await request("/api/tokenplan/v1/keys?page=1&page_size=50", { method: "GET" });
    const listBody = await listRes.json().catch(() => null);
    if (listRes.status === 401 || listRes.status === 403 || (typeof listBody?.code === "number" && listBody.code !== 0)) {
      return { created: false, error: "会话 Cookie 无效或已过期" };
    }
    const items = Array.isArray(listBody?.data?.items) ? listBody.data.items : [];
    if (!rotate) {
      const existing = items.find((k) => typeof k?.key === "string" && k.key.trim() && String(k.name || "").toLowerCase().startsWith("magpie"));
      if (existing) return { created: false, key: existing.key.trim(), existing: true, info: existing };
    }
    // 控制台只回传 masked_key，所以把旧的 Magpie-Login Key 删掉再建，避免占满 50 把配额。
    for (const item of items) {
      const itemName = String(item?.name || "").toLowerCase();
      if (!itemName.startsWith("magpie") || !item?.id) continue;
      try {
        await request(`/api/tokenplan/v1/keys/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      } catch {
        /* 删除失败不阻塞新建 */
      }
    }
    const createRes = await request("/api/tokenplan/v1/keys", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey() },
      body: JSON.stringify({ name }),
    });
    const createBody = await createRes.json().catch(() => null);
    const key = String(createBody?.data?.key ?? createBody?.data?.api_key ?? "").trim();
    if (createRes.status === 200 && typeof createBody?.code === "number" && createBody.code === 0 && key) {
      return { created: true, key, info: createBody.data };
    }
    if (createRes.status === 200 && key) return { created: true, key, info: createBody?.data };
    return { created: false, error: createBody?.msg || `创建 API Key 失败（HTTP ${createRes.status}）` };
  } catch (error) {
    return { created: false, error: `创建 API Key 失败：${error?.message ?? error}` };
  }
}
