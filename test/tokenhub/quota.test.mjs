import test from "node:test";
import assert from "node:assert/strict";

import {
  formatAmount,
  formatTokens,
  parseTime,
  tierLabelOf,
  usageFromData,
} from "../../src/vendors/tokenhub/quota.mjs";
import { MISSING_CONTROL_HELP } from "../../src/vendors/tokenhub/constants.mjs";
import {
  FUTURE,
  TEST_CLOUD,
  TEST_KEY,
  TEST_OAUTH,
  TEST_PLAN_KEY,
  cloudEnvelope,
  cloudError,
  jsonResponse,
  makeAuth,
  makePlugin,
} from "./helpers.mjs";

const NOW_MS = 1_798_000_000_000; // 2026-12-23T...Z
const NOW_SEC = Math.floor(NOW_MS / 1000);

function activePackage(extra = {}) {
  return {
    ProductType: "personal",
    PackageStatus: "active",
    TotalCredits: "1980",
    TotalUsed: "180.5",
    CycleCredits: "1980",
    TotalCycles: 1,
    CurrentCycle: 1,
    RemainCycles: 1,
    StartTime: "2026-12-01 00:00:00",
    ExpireTime: "2026-12-31 23:59:59",
    PeriodEndDate: "2026-12-31 23:59:59",
    AutoRenewFlag: 1,
    PrepayInquiryKey: "sv_lmp_tokenplan_eh_standard",
    ...extra,
  };
}

function usageBackend(handlers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const entry = {
      url: target.href,
      path: target.pathname,
      action: headers.get("x-tc-action"),
      token: headers.get("x-tc-token"),
      body,
    };
    calls.push(entry);

    if (target.pathname === "/cli/refresh_user_token") {
      if (handlers.refresh) return handlers.refresh(entry, calls);
      return jsonResponse({ AccessToken: "rtzts-new-at-001", ExpiresAt: NOW_SEC + 7200 });
    }
    if (target.pathname === "/cli/get_temp_cred") {
      if (handlers.temp) return handlers.temp(entry, calls);
      return jsonResponse({
        SecretId: "{{SECRET_k6iz2iui}}",
        SecretKey: "temp-new-skey-2",
        Token: "temp-new-token-2",
        ExpiresAt: NOW_SEC + 7200,
      });
    }
    if (handlers.cloud) {
      const result = await handlers.cloud(entry, calls);
      if (result) return result;
    }
    switch (entry.action) {
      case "DescribeTokenPlanPersonalPackage":
        return jsonResponse(
          cloudEnvelope(
            entry.body.ProductType === "personal"
              ? activePackage()
              : { ProductType: "personal-hunyuan", PackageStatus: "unpurchased" },
          ),
        );
      case "DescribeApiKey":
        return jsonResponse(
          cloudEnvelope(
            handlers.keyDetail ?? {
              ApiKeyId: "key-magpie-001",
              Name: "magpie-key",
              Status: "enable",
              QuotaStatus: "active",
              QuotaSet: [
                {
                  PkgId: "pkg-quota",
                  Status: 1,
                  CycleUnit: "m",
                  CycleCredits: "5000000",
                  CycleUsed: "1200000",
                  StartTime: "2026-12-01 00:00:00",
                  ExpireTime: "2027-01-01 00:00:00",
                },
              ],
            },
          ),
        );
      case "DescribeUsageRankList":
        return jsonResponse(
          cloudEnvelope(
            handlers.usageStats ?? {
              TotalStats: {
                TotalToken: 900000,
                InputTotalToken: 700000,
                OutputTotalToken: 200000,
                CacheTotalToken: 50000,
              },
            },
          ),
        );
      default:
        throw new Error(`unexpected ${entry.action ?? target.href}`);
    }
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("format helpers, tier parsing and Beijing-time parsing", () => {
  assert.equal(formatAmount(987.6543), "987.65");
  assert.equal(formatAmount(1234.5), "1,234.5");
  assert.equal(formatAmount(0.0087), "0.01");
  assert.equal(formatAmount(-12.345), "-12.35");
  assert.equal(formatAmount(undefined), "");
  assert.equal(formatTokens(1234567), "1,234,567");
  assert.equal(tierLabelOf("sv_lmp_tokenplan_eh_pro"), "Pro");
  assert.equal(tierLabelOf("sv_lmp_tokenplan_eh_standard"), "Standard");
  assert.equal(tierLabelOf("something_unknown"), "");
  assert.equal(tierLabelOf(undefined), "");
  assert.equal(parseTime("2026-12-31 23:59:59"), "2026-12-31T15:59:59.000Z");
  assert.equal(parseTime("2026-12-31T23:59:59+08:00"), "2026-12-31T15:59:59.000Z");
  assert.equal(parseTime("2027-01-01T00:00:00Z"), "2027-01-01T00:00:00.000Z");
  assert.equal(parseTime(1_798_000_000), "2026-12-23T04:26:40.000Z");
  assert.equal(parseTime("not a date"), undefined);
  assert.equal(parseTime(""), undefined);
});

test("usageFromData maps an active personal Token Plan with credits balance and usage stats", () => {
  const mapped = usageFromData({
    packages: {
      personal: activePackage(),
      "personal-hunyuan": { ProductType: "personal-hunyuan", PackageStatus: "unpurchased" },
    },
    keyDetail: {
      QuotaSet: [
        {
          Status: 1,
          CycleUnit: "m",
          CycleCredits: "5000000",
          CycleUsed: "1200000",
          ExpireTime: "2027-01-01 00:00:00",
        },
      ],
    },
    usageStats: {
      TotalToken: 900000,
      InputTotalToken: 700000,
      OutputTotalToken: 200000,
      CacheTotalToken: 50000,
    },
    user: "100012345678",
  });
  assert.equal(mapped.plan, "通用 Token Plan");
  assert.equal(mapped.user, "100012345678");
  assert.equal(mapped.renew, "auto");
  assert.equal(mapped.until, "2026-12-31T15:59:59.000Z");
  assert.equal(mapped.windows.length, 3);
  assert.deepEqual(mapped.windows[0], {
    name: "通用 Token Plan · Standard",
    balance: 1799.5,
    balanceText: "1,799.5",
    unit: "credits",
    display: "剩余 1,799.5 / 1,980 积分 · 第 1/1 期",
    resetsAt: "2026-12-31T15:59:59.000Z",
  });
  assert.deepEqual(mapped.windows[1], {
    name: "每月 Token 限额",
    used: 24,
    amount: 1_200_000,
    limit: 5_000_000,
    unit: "tokens",
    display: "已用 1,200,000 / 5,000,000 tokens",
    resetsAt: "2026-12-31T16:00:00.000Z",
  });
  assert.deepEqual(mapped.windows[2], {
    name: "近 30 天 Token 用量",
    aside: true,
    unit: "tokens",
    display: "输入 700,000（含缓存 50,000） · 输出 200,000 · 合计 900,000 tokens",
  });
});

test("usageFromData handles multi-cycle packages, used_up, expired and dual plans", () => {
  const multi = usageFromData({
    packages: {
      personal: activePackage({
        TotalCredits: "11960",
        TotalUsed: "1020",
        CycleCredits: "5980",
        TotalCycles: 2,
        CurrentCycle: 1,
        RemainCycles: 2,
        PrepayInquiryKey: "sv_lmp_tokenplan_eh_pro",
        AutoRenewFlag: 0,
      }),
    },
  });
  assert.equal(multi.windows[0].name, "通用 Token Plan · Pro");
  assert.equal(multi.windows[0].balance, 10940);
  assert.equal(multi.windows[0].display, "剩余 10,940 / 11,960 积分 · 本周期 5,980 积分 · 第 1/2 期");
  assert.equal(multi.renew, "off");
  assert.equal(multi.until, "2026-12-31T15:59:59.000Z");

  const usedUp = usageFromData({
    packages: { personal: activePackage({ PackageStatus: "used_up", TotalUsed: "1980" }) },
  });
  assert.equal(usedUp.windows[0].balance, 0);
  assert.equal(usedUp.windows[0].display, "剩余 0 / 1,980 积分 · 第 1/1 期");

  for (const status of ["unpurchased", "expired", "destroyed", "stopped", "failed", "isolated", "processing"]) {
    const skipped = usageFromData({ packages: { personal: activePackage({ PackageStatus: status }) } });
    assert.equal(skipped.windows.length, 0, status);
    assert.equal(skipped.plan, "按量付费");
  }

  const dual = usageFromData({
    packages: {
      personal: activePackage(),
      "personal-hunyuan": {
        ProductType: "personal-hunyuan",
        PackageStatus: "active",
        TotalCredits: "9360",
        TotalUsed: "360",
        CycleCredits: "9360",
        TotalCycles: 1,
        CurrentCycle: 1,
        ExpireTime: "2026-12-30 10:00:00",
        PeriodEndDate: "2026-12-30 10:00:00",
        AutoRenewFlag: 0,
      },
    },
  });
  assert.equal(dual.plan, "通用 Token Plan + Hy Token Plan");
  assert.equal(dual.windows.length, 2);
  assert.equal(dual.windows[1].name, "Hy Token Plan");
  assert.equal(dual.windows[1].balance, 9000);
  assert.equal(dual.renew, "auto");
  // Earliest expiry is reported as until.
  assert.equal(dual.until, "2026-12-30T02:00:00.000Z");
});

test("usageFromData maps API key quotas (daily, monthly, lifetime, exhausted) and display-only fallbacks", () => {
  const mapped = usageFromData({
    keyDetail: {
      QuotaStatus: "active",
      QuotaSet: [
        { Status: 1, CycleUnit: "d", CycleCredits: "100000", CycleUsed: "25000", ExpireTime: "2026-12-24 00:00:00" },
        { Status: 3, CycleUnit: "lifetime", CycleCredits: "1000000", CycleUsed: "999999" },
        { Status: 1, CycleUnit: "x", CycleCredits: "100", CycleUsed: "10" },
      ],
    },
  });
  assert.equal(mapped.plan, "按量付费");
  assert.deepEqual(mapped.windows, [
    {
      name: "每日 Token 限额",
      used: 25,
      amount: 25000,
      limit: 100000,
      unit: "tokens",
      display: "已用 25,000 / 100,000 tokens",
      resetsAt: "2026-12-23T16:00:00.000Z",
    },
    {
      name: "总额度 Token 限额",
      used: 100,
      amount: 1_000_000,
      limit: 1_000_000,
      unit: "tokens",
      display: "已用 1,000,000 / 1,000,000 tokens（已耗尽）",
    },
    {
      name: "Token 限额（x）",
      used: 10,
      amount: 10,
      limit: 100,
      unit: "tokens",
      display: "已用 10 / 100 tokens",
    },
  ]);
  // JSON round-trip drops undefined resetsAt.
  assert.equal("resetsAt" in JSON.parse(JSON.stringify(mapped.windows[2])), false);

  const none = usageFromData({ keyDetail: { QuotaStatus: "active", QuotaSet: [] } });
  assert.deepEqual(none.windows, [
    { name: "API Key 限额", aside: true, display: "未配置 Token 限额（按量付费）" },
  ]);

  const inactive = usageFromData({ keyDetail: { QuotaStatus: "inactive", QuotaSet: [] } });
  assert.deepEqual(inactive.windows, [
    { name: "API Key 限额", aside: true, display: "API Key 额度已耗尽或被停用（按量付费）" },
  ]);

  const planGone = usageFromData({ keyType: "personal_plan", packages: { personal: { PackageStatus: "expired" } } });
  assert.equal(planGone.plan, "按量付费");
  assert.deepEqual(planGone.windows, [
    { name: "Token Plan", aside: true, display: "未检测到生效中的个人版 Token Plan 套餐" },
  ]);

  const statsOnly = usageFromData({ usageStats: { OutputTotalToken: 10 } });
  assert.equal(statsOnly.windows[0].display, "输出 10 · 合计 10 tokens");
  assert.equal(statsOnly.windows[0].aside, true);
});

test("readUsage returns guidance for API-key-only accounts, missing auth and failing getAuth", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({});
  });

  const keyOnly = makeAuth({ key: TEST_KEY, metadata: { oauth: undefined, cloud: undefined, loginMethod: "api" } });
  const guidance = await plugin.auth.usage(async () => keyOnly, { id: "tokenhub" });
  assert.deepEqual(guidance, {
    windows: [],
    error: MISSING_CONTROL_HELP,
    signIn: "kept",
  });
  assert.equal(calls, 0);

  const noAuth = await plugin.auth.usage(async () => undefined, { id: "tokenhub" });
  assert.match(noAuth.error, /未登录 TokenHub/);
  assert.equal(noAuth.windows.length, 0);

  const noKey = await plugin.auth.usage(async () => ({ type: "api", key: "" }), { id: "tokenhub" });
  assert.match(noKey.error, /未登录 TokenHub/);

  const getAuthFails = await plugin.auth.usage(async () => {
    throw new Error("storage offline");
  }, { id: "tokenhub" });
  assert.match(getAuthFails.error, /读取 TokenHub 账号失败/);
  assert.equal(getAuthFails.signIn, "kept");
});

test("readUsage reads personal Token Plan, API key quota and 30-day usage with TC3-signed calls", async () => {
  const fetchImpl = usageBackend();
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS });
  const auth = makeAuth();
  const usage = await plugin.auth.usage(async () => auth, { id: "tokenhub" });

  assert.equal(usage.plan, "通用 Token Plan");
  assert.equal(usage.user, "100012345678");
  assert.equal(usage.renew, "auto");
  assert.equal(usage.until, "2026-12-31T15:59:59.000Z");
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 3);
  assert.equal(usage.windows[0].name, "通用 Token Plan · Standard");
  assert.equal(usage.windows[0].balance, 1799.5);
  assert.equal(usage.windows[1].name, "每月 Token 限额");
  assert.equal(usage.windows[2].name, "近 30 天 Token 用量");

  assert.equal(fetchImpl.calls.length, 4);
  const byAction = (action) => fetchImpl.calls.filter((call) => call.action === action);
  assert.equal(byAction("DescribeTokenPlanPersonalPackage").length, 2);
  assert.deepEqual(
    byAction("DescribeTokenPlanPersonalPackage").map((call) => call.body),
    [{ ProductType: "personal" }, { ProductType: "personal-hunyuan" }],
  );
  assert.equal(byAction("DescribeApiKey").length, 1);
  assert.deepEqual(byAction("DescribeApiKey")[0].body, { Platform: "maas", ApiKeyId: "key-magpie-001" });
  const rank = byAction("DescribeUsageRankList")[0];
  assert.equal(rank.body.Dimension, "model");
  assert.equal(rank.body.MetricType, "tokens");
  assert.equal(rank.body.Period, 86400);
  assert.equal(rank.body.EndTime, new Date(NOW_MS).toISOString().replace(/\.\d{3}Z$/, "Z"));
  assert.equal(rank.body.StartTime, new Date(NOW_MS - 30 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z"));
  assert.equal(rank.token, TEST_CLOUD.token);
  assert.equal(fetchImpl.calls.some((call) => call.path.startsWith("/cli/")), false, "fresh temp credential needs no OAuth refresh");
});

test("readUsage refreshes an expired OAuth session, persists new metadata and reuses the cache", async () => {
  const fetchImpl = usageBackend();
  const saved = [];
  const client = {
    auth: {
      async set(arg) {
        saved.push(arg);
      },
    },
  };
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS }, { client });
  const auth = makeAuth({
    metadata: {
      oauth: { ...TEST_OAUTH, accessToken: "temp-sid-1", expiresAt: NOW_SEC - 60, refreshToken: "rt-old" },
      cloud: { ...TEST_CLOUD, secretKey: "temp-old-skey", token: "temp-old-token", expiresAt: NOW_SEC - 60 },
    },
  });
  let current = auth;
  const usage = await plugin.auth.usage(async () => current, { id: "tokenhub" });
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 3);

  const paths = fetchImpl.calls.filter((call) => call.path.startsWith("/cli/")).map((call) => call.path);
  assert.deepEqual(paths, ["/cli/refresh_user_token", "/cli/get_temp_cred"]);
  const refreshCall = fetchImpl.calls.find((call) => call.path === "/cli/refresh_user_token");
  assert.equal(refreshCall.body.RefreshToken, "rt-old");
  assert.equal(refreshCall.body.OpenId, TEST_OAUTH.openId);
  assert.equal(refreshCall.body.Site, "cn");

  const cloudCalls = fetchImpl.calls.filter((call) => call.action);
  assert.equal(cloudCalls.length > 0, true);
  assert.equal(cloudCalls.every((call) => call.token === "temp-new-token-2"), true);

  assert.equal(saved.length, 1);
  const body = saved[0].body;
  assert.equal(saved[0].path.id, "tokenhub");
  assert.equal(body.type, "api");
  assert.equal(body.key, TEST_KEY);
  assert.equal(body.accountId, "100012345678");
  assert.equal(body.metadata.oauth.accessToken, "rtzts-new-at-001");
  assert.equal(body.metadata.oauth.refreshToken, "rt-old");
  assert.equal(body.metadata.cloud.secretId !== TEST_CLOUD.secretId, true);
  assert.equal(body.metadata.cloud.token, "temp-new-token-2");
  assert.equal(body.metadata.site, "cn");
  assert.equal(body.metadata.region, "gz");

  // Next call: plugin instance picks the refreshed credential from its cache; no OAuth calls.
  const before = fetchImpl.calls.filter((call) => call.path.startsWith("/cli/")).length;
  const second = await plugin.auth.usage(async () => current, { id: "tokenhub" });
  assert.equal(second.signIn, "kept");
  assert.equal(fetchImpl.calls.filter((call) => call.path.startsWith("/cli/")).length, before);
  assert.equal(saved.length, 1, "no extra persist when nothing changed");
  assert.equal(fetchImpl.calls.at(-1).token, "temp-new-token-2");
});

test("readUsage only swaps the temp credential when the access token is still valid", async () => {
  const fetchImpl = usageBackend();
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS });
  const auth = makeAuth({
    metadata: {
      oauth: { ...TEST_OAUTH, expiresAt: NOW_SEC + 3600 },
      cloud: { ...TEST_CLOUD, expiresAt: NOW_SEC - 60 },
    },
  });
  const usage = await plugin.auth.usage(async () => auth, { id: "tokenhub" });
  assert.equal(usage.signIn, "kept");
  const paths = fetchImpl.calls.filter((call) => call.path.startsWith("/cli/")).map((call) => call.path);
  assert.deepEqual(paths, ["/cli/get_temp_cred"]);
});

test("readUsage force-refreshes once when the control plane rejects the temp credential", async () => {
  let cloudRejections = 0;
  const fetchImpl = usageBackend({
    cloud: (entry) => {
      if (entry.action === "DescribeTokenPlanPersonalPackage" && cloudRejections === 0 && entry.token === TEST_CLOUD.token) {
        cloudRejections++;
        return jsonResponse(cloudError("AuthFailure.TokenFailure", "token expired"));
      }
      return null;
    },
  });
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS });
  // Cloud credential looks fresh locally but is invalid upstream.
  const auth = makeAuth();
  const usage = await plugin.auth.usage(async () => auth, { id: "tokenhub" });
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 3);
  const paths = fetchImpl.calls.filter((call) => call.path.startsWith("/cli/")).map((call) => call.path);
  assert.deepEqual(paths, ["/cli/get_temp_cred"]);
  const lastOAuthIndex = fetchImpl.calls.findLastIndex((call) => call.path === "/cli/get_temp_cred");
  const retried = fetchImpl.calls.slice(lastOAuthIndex + 1).filter((call) => call.action);
  assert.equal(retried.length, 4);
  assert.equal(retried.every((call) => call.token === "temp-new-token-2"), true);
});

test("readUsage marks the account expired when the OAuth refresh token is rejected or cloud auth keeps failing", async () => {
  const refreshRejected = usageBackend({
    refresh: () =>
      jsonResponse(
        { Error: { Code: "FailedOperation.RefreshTokenError", Message: "refresh user access token error!" } },
        502,
      ),
  });
  const plugin = await makePlugin(refreshRejected, { now: () => NOW_MS });
  const expiredAuth = makeAuth({
    metadata: {
      oauth: { ...TEST_OAUTH, expiresAt: NOW_SEC - 60 },
      cloud: { ...TEST_CLOUD, expiresAt: NOW_SEC - 60 },
    },
  });
  const expired = await plugin.auth.usage(async () => expiredAuth, { id: "tokenhub" });
  assert.equal(expired.signIn, "expired");
  assert.deepEqual(expired.windows, []);
  assert.match(expired.error, /登录会话已过期或被注销/);
  assert.equal(expired.error.includes(TEST_KEY), false);

  const alwaysAuthFail = usageBackend({
    cloud: () => jsonResponse(cloudError("AuthFailure.SignatureFailure", "signature mismatch")),
  });
  const plugin2 = await makePlugin(alwaysAuthFail, { now: () => NOW_MS });
  const failed = await plugin2.auth.usage(async () => makeAuth(), { id: "tokenhub" });
  assert.equal(failed.signIn, "expired");
  assert.match(failed.error, /登录会话已过期或被注销/);
  const cliCalls = alwaysAuthFail.calls.filter((call) => call.path.startsWith("/cli/"));
  assert.equal(cliCalls.length, 1, "one forced temp-credential refresh is attempted");
});

test("readUsage keeps the account on permission, format and network failures", async () => {
  const permission = usageBackend({
    cloud: () => jsonResponse(cloudError("UnauthorizedOperation", "no permission")),
  });
  const plugin = await makePlugin(permission, { now: () => NOW_MS });
  const denied = await plugin.auth.usage(async () => makeAuth(), { id: "tokenhub" });
  assert.equal(denied.signIn, "kept");
  assert.deepEqual(denied.windows, []);
  assert.match(denied.error, /TokenHub 额度读取失败/);
  assert.match(denied.error, /UnauthorizedOperation/);

  const networkFetch = async () => {
    throw new TypeError("socket hang up");
  };
  const plugin2 = await makePlugin(networkFetch, { now: () => NOW_MS });
  const offline = await plugin2.auth.usage(async () => makeAuth(), { id: "tokenhub" });
  assert.equal(offline.signIn, "kept");
  assert.match(offline.error, /TokenHub 额度读取失败|无法连接/);

  // Missing package data with permission errors is reported, not swallowed.
  const partial = usageBackend({
    cloud: (entry) => {
      if (entry.action === "DescribeTokenPlanPersonalPackage") {
        return jsonResponse(cloudError("UnauthorizedOperation", "no package scope"));
      }
      return null;
    },
  });
  const plugin3 = await makePlugin(partial, { now: () => NOW_MS });
  const partialUsage = await plugin3.auth.usage(async () => makeAuth(), { id: "tokenhub" });
  assert.equal(partialUsage.signIn, "kept");
  assert.equal(partialUsage.windows.some((win) => win.name === "每月 Token 限额"), true);
  assert.equal(partialUsage.windows.some((win) => win.name === "通用 Token Plan"), false);
});

test("readUsage supports personal plan keys without API key detail and omits usage stats when disabled", async () => {
  const fetchImpl = usageBackend();
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS, show_usage_stats: false });
  const planAuth = makeAuth({ key: TEST_PLAN_KEY });
  const usage = await plugin.auth.usage(async () => planAuth, { id: "tokenhub" });
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.plan, "通用 Token Plan");
  assert.equal(usage.windows.some((win) => win.name === "近 30 天 Token 用量"), false);
  assert.equal(usage.windows.some((win) => win.name === "每月 Token 限额"), false);
  assert.equal(usage.windows[0].name, "通用 Token Plan · Standard");
  assert.equal(fetchImpl.calls.some((call) => call.action === "DescribeApiKey"), false);
  assert.equal(fetchImpl.calls.some((call) => call.action === "DescribeUsageRankList"), false);
});

test("readUsage looks up key quota by plaintext key when apiKeyId is absent and never leaks secrets", async () => {
  const fetchImpl = usageBackend({
    keyDetail: {
      ApiKeyId: "key-found",
      Name: "manual",
      Status: "enable",
      QuotaStatus: "active",
      QuotaSet: [{ Status: 1, CycleUnit: "lifetime", CycleCredits: "200000", CycleUsed: "50000" }],
    },
  });
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS });
  const auth = makeAuth({
    key: TEST_KEY,
    metadata: { apiKeyId: undefined },
  });
  const usage = await plugin.auth.usage(async () => auth, { id: "tokenhub" });
  assert.equal(usage.signIn, "kept");
  const keyCall = fetchImpl.calls.find((call) => call.action === "DescribeApiKey");
  assert.deepEqual(keyCall.body, { Platform: "maas", ApiKey: TEST_KEY });
  assert.equal(usage.windows.some((win) => win.name === "总额度 Token 限额"), true);

  const leak = usageBackend({
    cloud: () =>
      jsonResponse(
        cloudError(
          "InvalidParameter",
          `bad request with ${TEST_CLOUD.secretKey} and ${TEST_CLOUD.token} and ${TEST_KEY}`,
        ),
      ),
  });
  const plugin2 = await makePlugin(leak, { now: () => NOW_MS });
  const leaked = await plugin2.auth.usage(async () => makeAuth(), { id: "tokenhub" });
  assert.equal(leaked.signIn, "kept");
  assert.equal(leaked.error.includes(TEST_CLOUD.secretKey), false);
  assert.equal(leaked.error.includes(TEST_CLOUD.token), false);
  assert.equal(leaked.error.includes(TEST_KEY), false);
  assert.match(leaked.error, /\[redacted\]|sk-\[redacted\]/);
});
