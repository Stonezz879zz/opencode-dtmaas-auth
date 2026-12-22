import test from "node:test";
import assert from "node:assert/strict";
import { DtmaasPlugin } from "../../src/vendors/dtmaas/index.mjs";
import { DtmaasError } from "../../src/vendors/dtmaas/http.mjs";
import {
  consoleSessionOf,
  fetchCreditOverview,
  formatCredits,
  isValidConsoleCookie,
  isValidTenantId,
  normalizeConsoleCookie,
  normalizeTenantId,
  readUsage,
  resolveTenantFromSession,
  unwrapConsole,
  usageError,
  usageFromOverview,
  verifyConsoleSession,
} from "../../src/vendors/dtmaas/quota.mjs";
import {
  CONSOLE_BASE,
  TEST_KEY,
  authWithConsole,
  jsonResponse,
  textResponse,
} from "./helpers.mjs";

const COOKIE = "sid=console-session; token=console-token";
const NOW = Date.UTC(2026, 11, 22, 0, 0, 0);

const OVERVIEW = {
  totalCredit: 10000,
  totalRemainingCredit: 8999.9913,
  totalConsumedCredit: 1000.0087,
  monthlyConsumedCredit: 0.0087,
  activePackages: [
    {
      packageDisplayName: "MaaS 探索版 Credit 套餐",
      totalCredit: 2000,
      remainingCredit: 1999.9913,
      expireDays: 30,
    },
    {
      packageName: "构建版",
      packageCode: "build",
      totalCredit: 3750,
      remainingCredit: 1000,
      usedCredit: 2750,
      expireTime: "2027-01-18T00:00:00.000Z",
    },
    { packageCode: "free", remainingCredit: 5 },
    null,
    { packageName: "empty" },
  ],
};

test("tenant id and console cookie normalization accepts console copy-paste formats", () => {
  assert.equal(normalizeTenantId(' tenantId: "tenant-123" '), "tenant-123");
  assert.equal(normalizeTenantId("'tenant-456'"), "tenant-456");
  assert.equal(normalizeTenantId("tenantId=tenant-789"), "tenant-789");
  assert.equal(normalizeTenantId(null), "");

  assert.equal(isValidTenantId("tenant-123"), true);
  assert.equal(isValidTenantId("tenant/abc_1"), true);
  assert.equal(isValidTenantId("bad tenant"), false);
  assert.equal(isValidTenantId('"quoted"'), true, "normalizes first");
  assert.equal(isValidTenantId("bad{tenant}"), false);
  assert.equal(isValidTenantId("a".repeat(129)), false);
  assert.equal(isValidTenantId(""), false);

  assert.equal(normalizeConsoleCookie(`Cookie: ${COOKIE}\n`), COOKIE);
  assert.equal(normalizeConsoleCookie('"sid=a; token=b"'), "sid=a; token=b");
  assert.equal(normalizeConsoleCookie(undefined), "");

  assert.equal(isValidConsoleCookie(COOKIE), true);
  assert.equal(isValidConsoleCookie("sid=a=b; token=c"), true);
  assert.equal(isValidConsoleCookie("not-a-cookie"), false);
  assert.equal(isValidConsoleCookie("=value"), false);
  assert.equal(isValidConsoleCookie('{"sid":"a"}'), false);
  assert.equal(isValidConsoleCookie("[a=b]"), false);
  assert.equal(isValidConsoleCookie(""), false);
  assert.equal(isValidConsoleCookie(`sid=${"x".repeat(17000)}`), false);
});

test("consoleSessionOf reads metadata aliases and returns empty defaults", () => {
  assert.deepEqual(consoleSessionOf(authWithConsole({ tenantId: "t-1", cookie: COOKIE })), {
    cookie: COOKIE,
    tenantId: "t-1",
  });
  assert.deepEqual(
    consoleSessionOf({ type: "api", key: TEST_KEY, metadata: { cookie: COOKIE, tenant_id: "t-2" } }),
    { cookie: COOKIE, tenantId: "t-2" },
  );
  assert.deepEqual(consoleSessionOf({ type: "api", key: TEST_KEY }), { cookie: "", tenantId: "" });
  assert.deepEqual(consoleSessionOf(null), { cookie: "", tenantId: "" });
});

test("unwrapConsole handles envelopes, direct payloads and error codes", () => {
  assert.deepEqual(unwrapConsole({ success: true, data: { totalCredit: 1 } }), { totalCredit: 1 });
  assert.deepEqual(unwrapConsole({ totalCredit: 2 }), { totalCredit: 2 });

  assert.throws(
    () => unwrapConsole({ success: false, errorCode: 10002, errorMsg: "Forbidden" }),
    (error) => error instanceof DtmaasError && error.kind === "console_session" && error.code === "10002",
  );
  assert.throws(
    () => unwrapConsole({ success: false, errorCode: 50001, errorMsg: "quota backend busy" }),
    (error) => error.kind === "console_error" && /quota backend busy/.test(error.message),
  );
  assert.throws(() => unwrapConsole(null), (error) => error.kind === "format");
  assert.throws(() => unwrapConsole({ success: true, data: null }), (error) => error.kind === "format");
});

test("formatCredits keeps two decimals, thousands separators and no fake rounding to zero", () => {
  assert.equal(formatCredits(0), "0");
  assert.equal(formatCredits(1000), "1,000");
  assert.equal(formatCredits(8999.9913), "8,999.99");
  assert.equal(formatCredits(0.0087), "0.01");
  assert.equal(formatCredits(1234567.891), "1,234,567.89");
  assert.equal(formatCredits("12.50"), "12.5");
  assert.equal(formatCredits(-12.5), "-12.5");
  assert.equal(formatCredits(undefined), "");
  assert.equal(formatCredits("not a number"), "");
});

test("usageFromOverview maps remaining Credits as a prepaid wallet and packages as aside windows", () => {
  const usage = usageFromOverview(OVERVIEW, { tenantId: "tenant-001", now: NOW });

  assert.equal(usage.plan, "Token Plan for Agent");
  assert.equal(usage.user, "tenant-001");
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 5);

  const credits = usage.windows[0];
  assert.deepEqual(credits, {
    name: "Credits",
    balance: 8999.9913,
    balanceText: "8,999.99",
    unit: "credits",
    display: "剩余 8,999.99 / 10,000 credits",
  });
  assert.equal("used" in credits, false);
  assert.equal("limit" in credits, false);
  assert.equal("aside" in credits, false, "the Credits balance must participate in routing");

  const monthly = usage.windows[1];
  assert.deepEqual(monthly, {
    name: "本月已消费 Credits",
    aside: true,
    amount: 0.0087,
    unit: "credits",
    display: "0.01 credits",
  });

  const firstPackage = usage.windows[2];
  assert.equal(firstPackage.name, "MaaS 探索版 Credit 套餐");
  assert.equal(firstPackage.aside, true);
  assert.equal(firstPackage.unit, "credits");
  assert.equal(firstPackage.limit, 2000);
  assert.ok(Math.abs(firstPackage.amount - 0.0087) < 1e-9);
  assert.ok(Math.abs(firstPackage.used - (100 * 0.0087) / 2000) < 1e-9);
  assert.equal(firstPackage.display, "1,999.99 / 2,000 credits");
  assert.equal(firstPackage.resetsAt, new Date(NOW + 30 * 86_400_000).toISOString());

  const secondPackage = usage.windows[3];
  assert.equal(secondPackage.name, "构建版");
  assert.equal(secondPackage.limit, 3750);
  assert.equal(secondPackage.amount, 2750);
  assert.ok(Math.abs(secondPackage.used - (100 * 2750) / 3750) < 1e-9);
  assert.equal(secondPackage.display, "1,000 / 3,750 credits");
  assert.equal(secondPackage.resetsAt, "2027-01-18T00:00:00.000Z");

  const thirdPackage = usage.windows[4];
  assert.equal(thirdPackage.name, "free");
  assert.equal(thirdPackage.display, "剩余 5 credits");
  assert.equal("used" in thirdPackage, false);
  assert.equal("limit" in thirdPackage, false);
  assert.equal("resetsAt" in thirdPackage, false);
});

test("usageFromOverview derives remaining, falls back to a ratio window and rejects empty payloads", () => {
  const derived = usageFromOverview(
    { totalCredit: 100, totalConsumedCredit: 25, activePackages: [] },
    { now: NOW },
  );
  assert.equal(derived.windows.length, 1);
  assert.deepEqual(derived.windows[0], {
    name: "Credits",
    balance: 75,
    balanceText: "75",
    unit: "credits",
    display: "剩余 75 / 100 credits",
  });
  assert.equal("user" in derived, false);

  const ratio = usageFromOverview(
    { totalCredit: 200, totalConsumedCredit: 50, activePackages: [] },
    { now: NOW },
  );
  // totalConsumedCredit exists, so remaining is derived (200 - 50).
  assert.equal(ratio.windows[0].balance, 150);

  const ratioOnly = usageFromOverview({ totalCredit: 200, monthlyConsumedCredit: 10 }, { now: NOW });
  assert.deepEqual(ratioOnly.windows, [
    {
      name: "本月已消费 Credits",
      aside: true,
      amount: 10,
      unit: "credits",
      display: "10 credits",
    },
  ]);

  const clamped = usageFromOverview({ totalCredit: 10, totalRemainingCredit: -3 }, { now: NOW });
  assert.equal(clamped.windows[0].balance, 0);
  assert.equal(clamped.windows[0].balanceText, "0");

  assert.throws(() => usageFromOverview({ activePackages: [] }), /缺少剩余 Credits/);
  assert.throws(() => usageFromOverview(null), /格式异常/);
});

test("fetchCreditOverview reads the tenant credit endpoint with console session headers", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({
      url: String(url),
      cookie: headers.get("cookie"),
      referer: headers.get("referer"),
      accept: headers.get("accept"),
      userAgent: headers.get("user-agent"),
    });
    return jsonResponse({ success: true, data: { totalCredit: 100, totalRemainingCredit: 60 } });
  };

  const data = await fetchCreditOverview("tenant-001", COOKIE, { fetchImpl, consoleBaseURL: CONSOLE_BASE });
  assert.deepEqual(data, { totalCredit: 100, totalRemainingCredit: 60 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${CONSOLE_BASE}/api/v1/tenants/tenant-001/credit/plan/overview`);
  assert.equal(calls[0].cookie, COOKIE);
  assert.equal(calls[0].referer, `${CONSOLE_BASE}/console/token-plan`);
  assert.equal(calls[0].accept, "application/json");
  assert.match(calls[0].userAgent, /^magpie-dtmaas\//);
});

test("fetchCreditOverview maps IAM session failures to console_session without leaking secrets", async () => {
  const forbidden = async () =>
    jsonResponse(
      {
        success: false,
        errorCode: 10002,
        errorMsg: "Forbidden",
        errorDetail: "[AntCloudIamClientImpl] verifyUserSession failed",
      },
      403,
    );
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", COOKIE, { fetchImpl: forbidden, consoleBaseURL: CONSOLE_BASE }),
    (error) => {
      assert.equal(error instanceof DtmaasError, true);
      assert.equal(error.kind, "console_session");
      assert.match(error.message, /控制台会话无效、已过期或无权访问该租户/);
      assert.equal(error.message.includes(COOKIE), false);
      assert.equal(error.message.includes(TEST_KEY), false);
      return true;
    },
  );

  const envelopeFailure = async () =>
    jsonResponse({ success: false, errorCode: 10002, errorMsg: "Forbidden", data: null });
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", COOKIE, { fetchImpl: envelopeFailure, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "console_session",
  );

  const backendFailure = async () =>
    jsonResponse({ success: false, errorCode: 50001, errorMsg: "overview backend busy" });
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", COOKIE, { fetchImpl: backendFailure, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "console_error" && /overview backend busy/.test(error.message),
  );

  const offline = async () => {
    throw new TypeError("connection reset");
  };
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", COOKIE, { fetchImpl: offline, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "network" && !error.message.includes(COOKIE),
  );
});

test("fetchCreditOverview validates inputs before calling the network", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return jsonResponse({ data: {} });
  };
  await assert.rejects(
    () => fetchCreditOverview("bad tenant", COOKIE, { fetchImpl, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "config" && /tenantId 格式不正确/.test(error.message),
  );
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", "not-a-cookie", { fetchImpl, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "config" && /Cookie 格式不正确/.test(error.message),
  );
  await assert.rejects(
    () => fetchCreditOverview("tenant-001", COOKIE, { consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "config" && /缺少 fetch 实现/.test(error.message),
  );
  assert.equal(calls, 0);
});

test("resolveTenantFromSession discovers tenantId and email from userInfo", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), cookie: headers.get("cookie") });
    return jsonResponse({
      success: true,
      data: { userInfo: { userId: "user-9", userEmail: "user@example.com" } },
    });
  };
  const session = await resolveTenantFromSession(COOKIE, { fetchImpl, consoleBaseURL: CONSOLE_BASE });
  assert.deepEqual(session, { tenantId: "user-9", email: "user@example.com" });
  assert.deepEqual(calls, [{ url: `${CONSOLE_BASE}/onexapi/common/spi/userInfo`, cookie: COOKIE }]);

  const nestedTenant = async () =>
    jsonResponse({ success: true, data: { id: "profile-id", userInfo: { tenantId: "tenant-nested" } } });
  const preferred = await resolveTenantFromSession(COOKIE, {
    fetchImpl: nestedTenant,
    consoleBaseURL: CONSOLE_BASE,
  });
  assert.equal(preferred.tenantId, "tenant-nested", "explicit tenantId fields win over generic id fallbacks");

  const noTenant = async () => jsonResponse({ success: true, data: { nickname: "nobody" } });
  await assert.rejects(
    () => resolveTenantFromSession(COOKIE, { fetchImpl: noTenant, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "console_identity" && /没有返回租户 ID/.test(error.message),
  );

  const forbidden = async () =>
    jsonResponse({ success: false, errorCode: 10002, errorMsg: "Forbidden" }, 403);
  await assert.rejects(
    () => resolveTenantFromSession(COOKIE, { fetchImpl: forbidden, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "console_session",
  );
});

test("verifyConsoleSession resolves tenantId when omitted and validates existing tenantId", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target === `${CONSOLE_BASE}/onexapi/common/spi/userInfo`) {
      return jsonResponse({ success: true, data: { tenantId: "tenant-auto", email: "auto@example.com" } });
    }
    if (target === `${CONSOLE_BASE}/api/v1/tenants/tenant-auto/credit/plan/overview`) {
      return jsonResponse({ success: true, data: { totalCredit: 100, totalRemainingCredit: 40 } });
    }
    throw new Error(`unexpected ${target}`);
  };

  const resolved = await verifyConsoleSession(
    { cookie: COOKIE, tenantId: "", apiKey: TEST_KEY },
    { fetchImpl, consoleBaseURL: CONSOLE_BASE },
  );
  assert.equal(resolved.tenantId, "tenant-auto");
  assert.equal(resolved.cookie, COOKIE);
  assert.equal(resolved.email, "auto@example.com");
  assert.deepEqual(resolved.overview, { totalCredit: 100, totalRemainingCredit: 40 });
  assert.deepEqual(calls.length, 2);

  calls.length = 0;
  const explicitFetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ data: { totalCredit: 5, totalRemainingCredit: 2 } });
  };
  const explicit = await verifyConsoleSession(
    { cookie: COOKIE, tenantId: "tenant-explicit", apiKey: TEST_KEY },
    { fetchImpl: explicitFetch, consoleBaseURL: CONSOLE_BASE },
  );
  assert.equal(explicit.tenantId, "tenant-explicit");
  assert.equal(explicit.email, "");
  assert.deepEqual(calls, [`${CONSOLE_BASE}/api/v1/tenants/tenant-explicit/credit/plan/overview`]);

  const emptyOverview = async () => jsonResponse({ success: true, data: { activePackages: [] } });
  await assert.rejects(
    () =>
      verifyConsoleSession(
        { cookie: COOKIE, tenantId: "tenant-empty", apiKey: TEST_KEY },
        { fetchImpl: emptyOverview, consoleBaseURL: CONSOLE_BASE },
      ),
    (error) => error.kind === "format" && /缺少剩余 Credits/.test(error.message),
  );

  let networkCalls = 0;
  const never = async () => {
    networkCalls++;
    return jsonResponse({});
  };
  await assert.rejects(
    () => verifyConsoleSession({ cookie: "", tenantId: "" }, { fetchImpl: never, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "config" && /请粘贴/.test(error.message),
  );
  await assert.rejects(
    () => verifyConsoleSession({ cookie: "oops", tenantId: "" }, { fetchImpl: never, consoleBaseURL: CONSOLE_BASE }),
    (error) => error.kind === "config" && /Cookie 格式不正确/.test(error.message),
  );
  await assert.rejects(
    () =>
      verifyConsoleSession(
        { cookie: COOKIE, tenantId: "bad tenant" },
        { fetchImpl: never, consoleBaseURL: CONSOLE_BASE },
      ),
    (error) => error.kind === "config" && /tenantId 格式不正确/.test(error.message),
  );
  assert.equal(networkCalls, 0);
});

test("readUsage explains that an API key alone cannot read Credits", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return jsonResponse({});
  };
  const usage = await readUsage(async () => ({ type: "api", key: TEST_KEY }), {
    fetchImpl,
    readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
  });
  assert.deepEqual(usage.windows, []);
  assert.equal(usage.signIn, "kept");
  assert.match(usage.error, /当前账号只有 MaaS API Key/);
  assert.match(usage.error, /浏览器登录（自动获取 Cookie 与 API Key）/);
  assert.match(usage.error, /API Key \+ 浏览器登录（自动获取 Cookie）/);
  assert.equal(usage.error.includes(TEST_KEY), false);
  assert.equal(calls, 0);
});

test("readUsage returns no-account errors when getAuth fails or yields nothing", async () => {
  const noAuth = await readUsage(async () => undefined, {
    fetchImpl: async () => jsonResponse({}),
    readOptions: () => ({}),
  });
  assert.equal(noAuth.signIn, "kept");
  assert.equal(noAuth.windows.length, 0);
  assert.match(noAuth.error, /未登录 DTMaaS/);

  const thrown = await readUsage(
    async () => {
      throw new Error("host store unavailable");
    },
    { fetchImpl: async () => jsonResponse({}), readOptions: () => ({}) },
  );
  assert.match(thrown.error, /读取 DTMaaS 账号失败：host store unavailable/);
  assert.equal(thrown.signIn, "kept");
});

test("readUsage reads overview for a console-enabled account and passes the abort signal", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), hasSignal: init.signal instanceof AbortSignal });
    return jsonResponse({ success: true, data: OVERVIEW });
  };
  const controller = new AbortController();
  const usage = await readUsage(
    async () => authWithConsole({ tenantId: "tenant-001", cookie: COOKIE }),
    {
      fetchImpl,
      readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
      signal: controller.signal,
      now: () => NOW,
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${CONSOLE_BASE}/api/v1/tenants/tenant-001/credit/plan/overview`);
  assert.equal(calls[0].hasSignal, true);
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.plan, "Token Plan for Agent");
  assert.equal(usage.user, "tenant-001");
  assert.equal(usage.windows[0].balance, 8999.9913);
  assert.equal(usage.windows[2].resetsAt, new Date(NOW + 30 * 86_400_000).toISOString());
});

test("readUsage auto-resolves tenantId from Cookie when metadata lacks it", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith("/onexapi/common/spi/userInfo")) {
      return jsonResponse({ success: true, data: { tenantId: "tenant-from-cookie", email: "u@example.com" } });
    }
    if (target.endsWith("/tenants/tenant-from-cookie/credit/plan/overview")) {
      return jsonResponse({ data: { totalCredit: 200, totalRemainingCredit: 123.456 } });
    }
    throw new Error(`unexpected ${target}`);
  };
  const usage = await readUsage(
    async () => ({ type: "api", key: TEST_KEY, metadata: { consoleCookie: `Cookie: ${COOKIE}` } }),
    {
      fetchImpl,
      readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
      now: () => NOW,
    },
  );
  assert.equal(usage.user, "tenant-from-cookie");
  assert.equal(usage.windows[0].balance, 123.456);
  assert.equal(usage.windows[0].balanceText, "123.46");
  assert.deepEqual(calls.length, 2);
});

test("readUsage marks an expired browser session as signIn expired and keeps transport failures", async () => {
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.endsWith("/credit/plan/overview")) {
      if (target.includes("tenant-forbidden")) {
        return jsonResponse(
          {
            success: false,
            errorCode: 10002,
            errorMsg: "Forbidden",
            errorDetail: `verifyUserSession failed for cookie ${COOKIE}`,
          },
          403,
        );
      }
      return textResponse(`backend exploded while reading ${TEST_KEY} ${COOKIE}`, 500);
    }
    throw new Error("unexpected");
  };

  const forbidden = await readUsage(
    async () => authWithConsole({ tenantId: "tenant-forbidden", cookie: COOKIE }),
    {
      fetchImpl,
      readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
      now: () => NOW,
    },
  );
  assert.equal(forbidden.signIn, "expired");
  assert.deepEqual(forbidden.windows, []);
  assert.match(forbidden.error, /浏览器登录会话已过期/);
  assert.match(forbidden.error, /重新拉起系统浏览器/);
  assert.equal(forbidden.error.includes(COOKIE), false);
  assert.equal(forbidden.error.includes(TEST_KEY), false);

  const backend = await readUsage(
    async () => authWithConsole({ tenantId: "tenant-backend", cookie: COOKIE }),
    {
      fetchImpl,
      readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
      now: () => NOW,
    },
  );
  assert.equal(backend.signIn, "kept");
  assert.match(backend.error, /HTTP 500/);
  assert.equal(backend.error.includes(TEST_KEY), false);
  assert.equal(backend.error.includes(COOKIE), false);
  assert.match(backend.error, /\[redacted\]/);

  const offline = await readUsage(async () => authWithConsole(), {
    fetchImpl: async () => {
      throw new TypeError("socket hang up");
    },
    readOptions: () => ({ consoleBaseURL: CONSOLE_BASE, timeoutMs: 5000 }),
  });
  assert.equal(offline.signIn, "kept");
  assert.match(offline.error, /socket hang up/);
});

test("auth.usage hook wires getAuth, options and usageError shape", async () => {
  const fetchImpl = async (url) => {
    assert.equal(String(url), `${CONSOLE_BASE}/api/v1/tenants/tenant-hook/credit/plan/overview`);
    return jsonResponse({ success: true, data: { totalCredit: 50, totalRemainingCredit: 20.5 } });
  };
  const plugin = await DtmaasPlugin({}, { fetchImpl, now: () => NOW });
  const usage = await plugin.auth.usage(
    async () => authWithConsole({ tenantId: "tenant-hook" }),
    { id: "dtmaas" },
    {},
  );
  assert.equal(usage.plan, "Token Plan for Agent");
  assert.equal(usage.user, "tenant-hook");
  assert.equal(usage.windows[0].balance, 20.5);
  assert.equal(usage.windows[0].balanceText, "20.5");
  assert.deepEqual(usageError("测试错误", { secrets: ["secret-value"] }), {
    windows: [],
    error: "测试错误",
    signIn: "kept",
  });
  assert.deepEqual(usageError("登录已过期", { signIn: "expired" }), {
    windows: [],
    error: "登录已过期",
    signIn: "expired",
  });
});
