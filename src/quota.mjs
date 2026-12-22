// Remaining Credits (quota) reading for DTMaaS.
//
// DTMaaS has no public endpoint that accepts a MaaS API key and returns the
// account's remaining Credits. The console endpoint
// GET /api/v1/tenants/{tenantId}/credit/plan/overview is authenticated by the
// maas.antdigital.com console session (AntCloud IAM Cookie). The plugin
// therefore keeps the API key for models/inference and asks for the console
// session alongside it when quota display is wanted.

import {
  CONSOLE_PLAN_PATH,
  USER_AGENT,
} from "./constants.mjs";
import { keyOf } from "./auth.mjs";
import { consoleBaseURLOf } from "./config.mjs";
import {
  DtmaasError,
  fetchJson,
  isObject,
  sanitizeMessage,
  toNumber,
} from "./http.mjs";

const MAX_TENANT_LENGTH = 128;
const MAX_COOKIE_LENGTH = 16_384;

export function normalizeTenantId(value) {
  let tenantId = value === null || value === undefined ? "" : String(value).trim();
  tenantId = tenantId.replace(/^tenantId\s*[:=]\s*/i, "").trim();
  if (
    (tenantId.startsWith('"') && tenantId.endsWith('"')) ||
    (tenantId.startsWith("'") && tenantId.endsWith("'"))
  ) {
    tenantId = tenantId.slice(1, -1).trim();
  }
  return tenantId;
}

export function isValidTenantId(value) {
  const tenantId = normalizeTenantId(value);
  return Boolean(tenantId) && tenantId.length <= MAX_TENANT_LENGTH && !/[\s{}"'`=;]/.test(tenantId);
}

export function normalizeConsoleCookie(value) {
  let cookie = value === null || value === undefined ? "" : String(value).trim();
  cookie = cookie.replace(/^cookie\s*:\s*/i, "").trim();
  cookie = cookie.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (
    (cookie.startsWith('"') && cookie.endsWith('"')) ||
    (cookie.startsWith("'") && cookie.endsWith("'"))
  ) {
    cookie = cookie.slice(1, -1).trim();
  }
  return cookie;
}

export function isValidConsoleCookie(value) {
  const cookie = normalizeConsoleCookie(value);
  if (!cookie || cookie.length > MAX_COOKIE_LENGTH || /^[[{]/.test(cookie)) return false;
  const pairs = cookie.split(";").map((part) => part.trim()).filter(Boolean);
  if (!pairs.length) return false;
  return pairs.every((pair) => {
    const eq = pair.indexOf("=");
    if (eq <= 0) return false;
    const name = pair.slice(0, eq).trim();
    return Boolean(name) && !/[\s,;]/.test(name);
  });
}

export function consoleHeaders(cookie, consoleBaseURL) {
  return {
    Accept: "application/json",
    Cookie: cookie,
    Referer: `${consoleBaseURL}${CONSOLE_PLAN_PATH}`,
    "User-Agent": USER_AGENT,
  };
}

export function consoleSessionOf(auth) {
  const md = isObject(auth?.metadata) ? auth.metadata : {};
  const rawCookie = md.consoleCookie ?? md.cookie ?? md.sessionCookie ?? "";
  const rawTenant = md.tenantId ?? md.tenant_id ?? "";
  const sessionCookie = normalizeConsoleCookie(rawCookie);
  return { cookie: sessionCookie, tenantId: normalizeTenantId(rawTenant) };
}

export function unwrapConsole(json) {
  if (!isObject(json)) {
    throw new DtmaasError("DTMaaS 控制台返回了无法识别的响应", { kind: "format" });
  }
  if (json.success === false) {
    const code = String(json.errorCode ?? "");
    const message = sanitizeMessage(json.errorMsg || json.errorDetail || "控制台请求失败");
    const sessionError = code === "10002" || /verifyUserSession|Forbidden/i.test(message);
    throw new DtmaasError(`DTMaaS 控制台返回错误${code ? ` [${code}]` : ""}：${message}`, {
      kind: sessionError ? "console_session" : "console_error",
      code,
      detail: message,
    });
  }
  if ("data" in json && json.data !== undefined) {
    if (json.data === null) throw new DtmaasError("DTMaaS 控制台返回了空数据", { kind: "format" });
    return json.data;
  }
  return json;
}

function toSessionError(error) {
  if (error instanceof DtmaasError) {
    if (
      error.kind === "console_session" ||
      error.status === 401 ||
      error.status === 403 ||
      error.code === "10002" ||
      /verifyUserSession|Forbidden|AntCloudIam/i.test(error.message)
    ) {
      return new DtmaasError(
        "控制台会话无效、已过期或无权访问该租户。请重新登录 maas.antdigital.com，从 Network 面板复制完整 Cookie（含 HttpOnly）后更新账号。",
        { kind: "console_session", status: error.status, code: error.code, cause: error },
      );
    }
    return error;
  }
  return new DtmaasError(sanitizeMessage(error?.message ?? error), { kind: "console_error", cause: error });
}

function pickTenantId(data) {
  const candidates = [data, data.userInfo, data.user, data.account, data.tenant, data.member].filter(isObject);
  for (const key of ["tenantId", "tenantID", "tenant_id"]) {
    for (const item of candidates) {
      const value = normalizeTenantId(item[key]);
      if (value && isValidTenantId(value)) return value;
    }
  }
  for (const key of ["userId", "uid", "id"]) {
    for (const item of candidates) {
      const value = normalizeTenantId(item[key]);
      if (value && isValidTenantId(value)) return value;
    }
  }
  return "";
}

function pickEmail(data) {
  const candidates = [data, data.userInfo, data.user, data.account].filter(isObject);
  for (const item of candidates) {
    for (const key of ["email", "userEmail", "mail", "userMail"]) {
      const value = item[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
    }
  }
  return "";
}

/**
 * Reads /onexapi/common/spi/userInfo with the console cookie to discover the
 * tenant ID when the user pasted only the Cookie.
 */
export async function resolveTenantFromSession(
  cookie,
  { fetchImpl, consoleBaseURL, timeoutMs, signal, secrets = [] } = {},
) {
  if (typeof fetchImpl !== "function") throw new DtmaasError("缺少 fetch 实现", { kind: "config" });
  const normalizedCookie = normalizeConsoleCookie(cookie);
  if (!isValidConsoleCookie(normalizedCookie)) {
    throw new DtmaasError("控制台 Cookie 格式不正确", { kind: "console_session" });
  }
  const url = `${consoleBaseURL}/onexapi/common/spi/userInfo`;
  try {
    const { json } = await fetchJson(fetchImpl, url, {
      headers: consoleHeaders(normalizedCookie, consoleBaseURL),
      signal,
      timeoutMs,
      secrets: [normalizedCookie, ...secrets],
    });
    const data = unwrapConsole(json);
    if (!isObject(data)) throw new DtmaasError("控制台账号信息返回格式异常", { kind: "format" });
    const tenantId = pickTenantId(data);
    if (!tenantId) {
      throw new DtmaasError("控制台会话没有返回租户 ID（tenantId），请同时填写 tenantId", {
        kind: "console_identity",
      });
    }
    return { tenantId, email: pickEmail(data) };
  } catch (error) {
    throw toSessionError(error);
  }
}

/**
 * Reads the Token Plan for Agent credit overview for a tenant.
 */
export async function fetchCreditOverview(
  tenantId,
  cookie,
  { fetchImpl, consoleBaseURL, timeoutMs, signal, secrets = [] } = {},
) {
  if (typeof fetchImpl !== "function") throw new DtmaasError("缺少 fetch 实现", { kind: "config" });
  const normalizedTenant = normalizeTenantId(tenantId);
  const normalizedCookie = normalizeConsoleCookie(cookie);
  if (!isValidTenantId(normalizedTenant)) {
    throw new DtmaasError("tenantId 格式不正确：请填单个 ID，不要带引号、空格或 tenantId: 前缀", {
      kind: "config",
    });
  }
  if (!isValidConsoleCookie(normalizedCookie)) {
    throw new DtmaasError("控制台 Cookie 格式不正确", { kind: "config" });
  }
  const url = `${consoleBaseURL}/api/v1/tenants/${encodeURIComponent(normalizedTenant)}/credit/plan/overview`;
  try {
    const { json } = await fetchJson(fetchImpl, url, {
      headers: consoleHeaders(normalizedCookie, consoleBaseURL),
      signal,
      timeoutMs,
      secrets: [normalizedCookie, ...secrets],
    });
    const data = unwrapConsole(json);
    if (!isObject(data)) throw new DtmaasError("额度接口返回格式异常", { kind: "format" });
    return data;
  } catch (error) {
    throw toSessionError(error);
  }
}

/**
 * Validates a console session for login: resolves tenantId when omitted,
 * fetches the overview once so a bad Cookie/tenantId fails at sign-in time.
 */
export async function verifyConsoleSession(
  { cookie, tenantId, apiKey = "" },
  { fetchImpl, consoleBaseURL, timeoutMs, signal } = {},
) {
  const normalizedCookie = normalizeConsoleCookie(cookie);
  const normalizedTenant = normalizeTenantId(tenantId);
  const secrets = [apiKey, normalizedCookie].filter(Boolean);

  if (!normalizedCookie) throw new DtmaasError("请粘贴 maas.antdigital.com 控制台 Cookie", { kind: "config" });
  if (!isValidConsoleCookie(normalizedCookie)) {
    throw new DtmaasError(
      "Cookie 格式不正确：请填写 name1=value1; name2=value2; ...（单行，不含 Cookie: 前缀）",
      { kind: "config" },
    );
  }
  if (normalizedTenant && !isValidTenantId(normalizedTenant)) {
    throw new DtmaasError("tenantId 格式不正确：请填单个 ID，不要带引号、空格或 tenantId: 前缀", {
      kind: "config",
    });
  }

  let resolvedTenant = normalizedTenant;
  let email = "";
  if (!resolvedTenant) {
    const session = await resolveTenantFromSession(normalizedCookie, {
      fetchImpl,
      consoleBaseURL,
      timeoutMs,
      signal,
      secrets,
    });
    resolvedTenant = session.tenantId;
    email = session.email;
  }
  const overview = await fetchCreditOverview(resolvedTenant, normalizedCookie, {
    fetchImpl,
    consoleBaseURL,
    timeoutMs,
    signal,
    secrets,
  });
  // Make sure the session returned a usable credit overview, not an empty or
  // unrelated payload, before Magpie stores this account as quota-capable.
  usageFromOverview(overview, { tenantId: resolvedTenant });
  return { tenantId: resolvedTenant, cookie: normalizedCookie, email, overview };
}

export function formatCredits(value) {
  const number = toNumber(value);
  if (number === undefined) return "";
  const negative = number < 0;
  const rounded = Math.round((Math.abs(number) + Number.EPSILON) * 100) / 100;
  const [whole, fraction] = rounded.toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${trimmed ? `.${trimmed}` : ""}`;
}

function parseExpiry(value) {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const text = String(value).trim();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) return parseExpiry(Number(text));
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

/**
 * Maps the console credit overview to Magpie's auth.usage shape.
 * The main "Credits" window is a prepaid wallet (balance) so Magpie's routing
 * can prefer accounts with more Credits left; packages and monthly spend are
 * aside windows that never gate routing.
 */
export function usageFromOverview(data, { tenantId = "", now = Date.now() } = {}) {
  if (!isObject(data)) throw new DtmaasError("额度接口返回格式异常", { kind: "format" });

  const total = toNumber(data.totalCredit);
  const monthly = toNumber(data.monthlyConsumedCredit);
  const consumed = toNumber(data.totalConsumedCredit);
  const explicitRemaining = toNumber(data.totalRemainingCredit) ?? toNumber(data.totalRemainCredit);
  const remaining =
    explicitRemaining ?? (total !== undefined && consumed !== undefined ? Math.max(0, total - consumed) : undefined);

  const windows = [];

  if (remaining !== undefined) {
    const balance = Math.max(0, remaining);
    const window = {
      name: "Credits",
      balance,
      balanceText: formatCredits(balance),
      unit: "credits",
    };
    if (total !== undefined) window.display = `剩余 ${formatCredits(balance)} / ${formatCredits(total)} credits`;
    windows.push(window);
  } else if (total !== undefined && consumed !== undefined) {
    windows.push({
      name: "Credits",
      used: total > 0 ? (100 * consumed) / total : 0,
      amount: consumed,
      limit: total,
      unit: "credits",
      display: `${formatCredits(consumed)} / ${formatCredits(total)} credits`,
    });
  }

  if (monthly !== undefined) {
    windows.push({
      name: "本月已消费 Credits",
      aside: true,
      amount: monthly,
      unit: "credits",
      display: `${formatCredits(monthly)} credits`,
    });
  }

  const packages = Array.isArray(data.activePackages)
    ? data.activePackages
    : Array.isArray(data.packages)
      ? data.packages
      : [];
  for (const pkg of packages) {
    if (!isObject(pkg)) continue;
    const pTotal = toNumber(pkg.totalCredit);
    const pRemain = toNumber(pkg.remainingCredit);
    const pUsed =
      toNumber(pkg.usedCredit) ??
      (pTotal !== undefined && pRemain !== undefined ? Math.max(0, pTotal - pRemain) : undefined);
    const rawName = pkg.packageDisplayName || pkg.packageName || pkg.packageCode || "Credits 套餐";
    const name = String(rawName).trim().slice(0, 80) || "Credits 套餐";

    const window = { name, aside: true, unit: "credits" };
    if (pTotal !== undefined) window.limit = pTotal;
    if (pUsed !== undefined) window.amount = pUsed;

    if (pTotal !== undefined && pUsed !== undefined) {
      const left = pRemain ?? Math.max(0, pTotal - pUsed);
      window.used = pTotal > 0 ? (100 * pUsed) / pTotal : 0;
      window.display = `${formatCredits(left)} / ${formatCredits(pTotal)} credits`;
    } else if (pRemain !== undefined) {
      window.display = `剩余 ${formatCredits(pRemain)} credits`;
    } else if (pUsed !== undefined) {
      window.display = `已用 ${formatCredits(pUsed)} credits`;
    }

    const expiry =
      parseExpiry(pkg.expireTime) ??
      (toNumber(pkg.expireDays) !== undefined
        ? new Date(now + toNumber(pkg.expireDays) * 86_400_000).toISOString()
        : parseExpiry(pkg.expiresAt));
    if (expiry) window.resetsAt = expiry;

    if (window.display || window.amount !== undefined || window.limit !== undefined) windows.push(window);
  }

  if (!windows.length) {
    throw new DtmaasError("额度响应缺少剩余 Credits 字段（totalRemainingCredit）", { kind: "format" });
  }

  return {
    plan: "Token Plan for Agent",
    ...(tenantId ? { user: tenantId } : {}),
    windows,
    signIn: "kept",
  };
}

export function usageError(message, { secrets = [], signIn = "kept" } = {}) {
  return {
    windows: [],
    error: sanitizeMessage(message, secrets),
    signIn,
  };
}

const MISSING_CONSOLE_HELP =
  "当前账号只有 MaaS API Key（仅模型与推理），没有浏览器登录会话。剩余 Credits 需要控制台会话才能读取；" +
  "请重新登录并选择“浏览器登录（自动获取 Cookie 与 API Key）”或“API Key + 浏览器登录（自动获取 Cookie）”，由插件拉起系统浏览器完成认证。";

function browserSessionExpiredMessage() {
  return (
    "浏览器登录会话已过期、被注销或无权访问该租户（控制台 Cookie 已失效）。" +
    "请重新点击登录，插件会重新拉起系统浏览器获取新的会话 Cookie；已保存的 API Key 不会因 Cookie 过期而被清除。"
  );
}

/**
 * auth.usage hook implementation.
 */
export async function readUsage(getAuth, { fetchImpl, readOptions, signal, now = Date.now } = {}) {
  let auth;
  try {
    auth = await getAuth();
  } catch (error) {
    return usageError(`读取 DTMaaS 账号失败：${error?.message ?? error}`);
  }
  const apiKey = keyOf(auth);
  if (auth?.type !== "api" || !apiKey) return usageError("未登录 DTMaaS，请先添加 API Key。");

  const options = readOptions();
  const { cookie, tenantId: storedTenant } = consoleSessionOf(auth);
  if (!cookie) return usageError(MISSING_CONSOLE_HELP, { secrets: [apiKey] });

  const secrets = [apiKey, cookie];
  const consoleBaseURL = consoleBaseURLOf(auth, options);
  const requestOptions = {
    fetchImpl,
    consoleBaseURL,
    timeoutMs: options.timeoutMs,
    signal,
    secrets,
  };

  try {
    const tenantId =
      storedTenant ||
      (
        await resolveTenantFromSession(cookie, {
          ...requestOptions,
          secrets,
        })
      ).tenantId;
    const overview = await fetchCreditOverview(tenantId, cookie, requestOptions);
    return usageFromOverview(overview, { tenantId, now: typeof now === "function" ? now() : now });
  } catch (error) {
    if (error?.kind === "console_session") {
      return usageError(browserSessionExpiredMessage(), { secrets, signIn: "expired" });
    }
    return usageError(`剩余 Credits 读取失败：${error?.message ?? error}`, { secrets });
  }
}
