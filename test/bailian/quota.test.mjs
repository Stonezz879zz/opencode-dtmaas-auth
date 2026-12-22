import test from "node:test";
import assert from "node:assert/strict";

import {
  percentEncode,
  queryAccountBalance,
  rpcSignature,
} from "../../src/vendors/bailian/aliyun.mjs";
import {
  balanceWindow,
  codingPlanWindow,
  formatAmount,
  formatMoney,
  readUsage,
  usageFromData,
  usageError,
} from "../../src/vendors/bailian/quota.mjs";
import { NO_QUOTA_HELP } from "../../src/vendors/bailian/constants.mjs";
import {
  BSS_ENDPOINT,
  TEST_AK_ID,
  TEST_AK_SECRET,
  TEST_KEY,
  TEST_PLAN_KEY,
  jsonResponse,
  makeAuth,
  makePlugin,
} from "./helpers.mjs";

const NOW_MS = Date.UTC(2026, 11, 22, 14, 30, 0);

test("Aliyun RPC signature matches the official documentation vector", () => {
  assert.equal(percentEncode("a b*c~!'()"), "a%20b%2Ac~%21%27%28%29");
  const params = {
    AccessKeyId: "testid",
    Action: "DescribeRegions",
    Format: "XML",
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: "3ee8c1b8-83d3-44af-a94f-4e0ad82fd6cf",
    SignatureVersion: "1.0",
    Timestamp: "2016-02-23T12:46:24Z",
    Version: "2014-05-26",
  };
  const signed = rpcSignature(params, "testsecret", "GET");
  assert.equal(signed.signature, "OLeaidS1JvxuMvnyHOwuJ+uX5qY=");
  assert.equal(
    signed.stringToSign,
    "GET&%2F&AccessKeyId%3Dtestid%26Action%3DDescribeRegions%26Format%3DXML%26SignatureMethod%3DHMAC-SHA1%26SignatureNonce%3D3ee8c1b8-83d3-44af-a94f-4e0ad82fd6cf%26SignatureVersion%3D1.0%26Timestamp%3D2016-02-23T12%253A46%253A24Z%26Version%3D2014-05-26",
  );
  assert.equal(
    signed.canonicalizedQuery,
    "AccessKeyId=testid&Action=DescribeRegions&Format=XML&SignatureMethod=HMAC-SHA1&SignatureNonce=3ee8c1b8-83d3-44af-a94f-4e0ad82fd6cf&SignatureVersion=1.0&Timestamp=2016-02-23T12%3A46%3A24Z&Version=2014-05-26",
  );
});

function bssFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    calls.push({
      url: target.href,
      path: target.pathname,
      params: Object.fromEntries(target.searchParams.entries()),
      method: init.method || "GET",
      headers: new Headers(init.headers),
    });
    return handler(target, init, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const BALANCE_OK = {
  Code: "200",
  Message: "success",
  RequestId: "req-bss-1",
  Success: true,
  Data: {
    AvailableAmount: "1234.50",
    AvailableCashAmount: "1200.00",
    CreditAmount: "0.00",
    Currency: "CNY",
    MybankCreditAmount: "0.00",
    QuotaLimit: "10000.00",
  },
};

test("queryAccountBalance signs a BSS RPC GET request and parses the balance", async () => {
  const fetchImpl = bssFetch(() => jsonResponse(BALANCE_OK));
  const balance = await queryAccountBalance({
    fetchImpl,
    endpoint: BSS_ENDPOINT,
    accessKeyId: TEST_AK_ID,
    accessKeySecret: TEST_AK_SECRET,
    timeoutMs: 3000,
    now: () => NOW_MS,
    nonce: "fixed-nonce-123",
  });
  assert.deepEqual(balance, {
    availableAmount: 1234.5,
    availableCashAmount: 1200,
    creditAmount: 0,
    currency: "CNY",
    raw: BALANCE_OK.Data,
  });

  const call = fetchImpl.calls[0];
  assert.equal(call.method, "GET");
  assert.equal(call.url.startsWith("https://business.aliyuncs.com/?"), true);
  assert.equal(call.path, "/");
  assert.equal(call.params.Action, "QueryAccountBalance");
  assert.equal(call.params.Version, "2017-12-14");
  assert.equal(call.params.Format, "JSON");
  assert.equal(call.params.AccessKeyId, TEST_AK_ID);
  assert.equal(call.params.SignatureMethod, "HMAC-SHA1");
  assert.equal(call.params.SignatureVersion, "1.0");
  assert.equal(call.params.SignatureNonce, "fixed-nonce-123");
  assert.equal(call.params.Timestamp, "2026-12-22T14:30:00Z");
  assert.equal("SecurityToken" in call.params, false);
  assert.equal(call.headers.get("accept"), "application/json");
  assert.match(call.headers.get("user-agent"), /^magpie-bailian\//);
  // Signature is over the unsigned params exactly as sent.
  const { Signature, ...unsigned } = call.params;
  assert.equal(Signature, rpcSignature(unsigned, TEST_AK_SECRET, "GET").signature);

  const stsFetch = bssFetch(() => jsonResponse(BALANCE_OK));
  await queryAccountBalance({
    fetchImpl: stsFetch,
    endpoint: BSS_ENDPOINT,
    accessKeyId: TEST_AK_ID,
    accessKeySecret: TEST_AK_SECRET,
    securityToken: "sts-token-1",
    timeoutMs: 3000,
    now: () => NOW_MS,
  });
  assert.equal(stsFetch.calls[0].params.SecurityToken, "sts-token-1");
  assert.equal(stsFetch.calls[0].params.Signature, rpcSignature(
    Object.fromEntries(Object.entries(stsFetch.calls[0].params).filter(([key]) => key !== "Signature")),
    TEST_AK_SECRET,
    "GET",
  ).signature);
});

test("queryAccountBalance classifies BSS auth, permission, upstream, network and abort failures", async () => {
  const call = (fetchImpl, extra = {}) =>
    queryAccountBalance({
      fetchImpl,
      endpoint: BSS_ENDPOINT,
      accessKeyId: TEST_AK_ID,
      accessKeySecret: TEST_AK_SECRET,
      timeoutMs: 3000,
      now: () => NOW_MS,
      ...extra,
    });

  await assert.rejects(
    () =>
      call(
        bssFetch(() =>
          jsonResponse({ Code: "InvalidAccessKeyId.NotFound", Message: `bad key ${TEST_AK_SECRET}`, Success: false }, 404),
        ),
      ),
    (error) => {
      assert.equal(error.kind, "aliyun_auth");
      assert.equal(error.code, "InvalidAccessKeyId.NotFound");
      assert.equal(error.message.includes(TEST_AK_SECRET), false);
      return true;
    },
  );
  await assert.rejects(
    () => call(bssFetch(() => jsonResponse({ Code: "SignatureDoesNotMatch", Message: "sig", Success: false }, 400))),
    (error) => error.kind === "aliyun_auth",
  );
  await assert.rejects(
    () => call(bssFetch(() => jsonResponse({ Code: "NoPermission", Message: "denied", Success: false }, 403))),
    (error) => error.kind === "aliyun_permission" && /NoPermission/.test(error.message),
  );
  await assert.rejects(
    () => call(bssFetch(() => jsonResponse({ Code: "NotApplicable", Message: "not applicable", Success: false }, 400))),
    (error) => error.kind === "aliyun_permission",
  );
  await assert.rejects(
    () => call(bssFetch(() => jsonResponse({ Code: "InternalError", Message: "boom", Success: false }, 500))),
    (error) => error.kind === "aliyun_error",
  );
  const minimal = await call(bssFetch(() => jsonResponse({ Success: true, Data: { AvailableAmount: "1" } })));
  assert.equal(minimal.availableAmount, 1);
  await assert.rejects(
    () => call(bssFetch(() => jsonResponse({ Success: false, Message: "bad", Data: null }))),
    (error) => error.kind === "aliyun_error" && /bad/.test(error.message),
  );

  await assert.rejects(
    () =>
      call(async () => {
        throw new TypeError("socket down");
      }),
    (error) => error.kind === "network" && /无法连接阿里云 BSS/.test(error.message),
  );

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      call(async () => jsonResponse(BALANCE_OK), { signal: controller.signal, timeoutMs: 1000 }),
    (error) => error.name === "AbortError" && error.kind === "abort",
  );

  await assert.rejects(
    () => queryAccountBalance({ fetchImpl: async () => jsonResponse(BALANCE_OK), endpoint: BSS_ENDPOINT }),
    (error) => error.kind === "config",
  );
});

test("format helpers, coding plan window and balance window", () => {
  assert.equal(formatAmount(1234.5), "1,234.5");
  assert.equal(formatAmount(0.005), "0.01");
  assert.equal(formatAmount(undefined), "");
  assert.equal(formatMoney(1234.5, "CNY"), "¥1,234.5");
  assert.equal(formatMoney(1234.5, "RMB"), "¥1,234.5");
  assert.equal(formatMoney(50, "USD"), "$50");
  assert.equal(formatMoney(500, "JPY"), "JP¥500");
  assert.equal(formatMoney(10, "EUR"), "EUR 10");
  assert.equal(formatMoney(10, ""), "10");
  assert.equal(formatMoney(undefined, "CNY"), "");

  const coding = codingPlanWindow();
  assert.equal(coding.name, "Coding Plan 限额");
  assert.equal(coding.aside, true);
  assert.equal(
    coding.display,
    "5 小时 6,000 次请求 · 每周 45,000 次 · 每月 90,000 次（实际余量以百炼控制台为准）",
  );

  const win = balanceWindow({
    availableAmount: 1234.5,
    availableCashAmount: 1200,
    creditAmount: 100,
    currency: "CNY",
  });
  assert.deepEqual(win, {
    name: "阿里云账户余额",
    aside: true,
    display: "可用额度 ¥1,234.5 · 现金 ¥1,200 · 信控 ¥100（阿里云账户，不含代金券与储值卡）",
  });
  assert.equal(
    balanceWindow({ availableAmount: 50, availableCashAmount: 50, currency: "USD" }).display,
    "可用额度 $50（阿里云账户，不含代金券与储值卡）",
  );
  assert.equal(balanceWindow({ availableAmount: 10, creditAmount: 0, currency: "EUR" }).display, "可用额度 EUR 10（阿里云账户，不含代金券与储值卡）");
  assert.equal(balanceWindow({}), null);
  assert.equal(balanceWindow(null), null);

  assert.deepEqual(usageFromData({ coding: true, balance: { availableAmount: 10, currency: "CNY" } }), {
    plan: "Coding Plan",
    windows: [coding, { name: "阿里云账户余额", aside: true, display: "可用额度 ¥10（阿里云账户，不含代金券与储值卡）" }],
  });
  assert.deepEqual(usageFromData({}), { plan: "按量付费", windows: [] });
});

test("readUsage explains missing quota endpoints and handles missing auth", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse(BALANCE_OK);
  });

  const keyOnly = makeAuth();
  const guidance = await plugin.auth.usage(async () => keyOnly, { id: "bailian" });
  assert.deepEqual(guidance, { windows: [], error: NO_QUOTA_HELP, signIn: "kept" });
  assert.equal(calls, 0);

  assert.match((await plugin.auth.usage(async () => undefined, { id: "bailian" })).error, /未登录阿里云百炼/);
  assert.match((await plugin.auth.usage(async () => ({ type: "api", key: "" }), { id: "bailian" })).error, /未登录阿里云百炼/);
  assert.match(
    (await plugin.auth.usage(async () => { throw new Error("storage offline"); }, { id: "bailian" })).error,
    /读取阿里云百炼账号失败/,
  );
  assert.equal(calls, 0);
});

test("readUsage shows Coding Plan limits for sk-sp- keys on coding hosts", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse(BALANCE_OK);
  });
  const planAuth = makeAuth({ key: TEST_PLAN_KEY });
  const usage = await plugin.auth.usage(async () => planAuth, { id: "bailian" });
  assert.equal(usage.plan, "Coding Plan");
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.windows[0].name, "Coding Plan 限额");
  assert.equal(usage.windows[0].aside, true);
  assert.equal("error" in usage, false);
  assert.equal(calls, 0);

  // A plan key pointed at a non-coding Token Plan base is not labelled Coding Plan.
  const tokenPlanPlugin = await makePlugin(async () => jsonResponse(BALANCE_OK), {
    base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  });
  const tokenPlan = await tokenPlanPlugin.auth.usage(async () => planAuth, { id: "bailian" });
  assert.deepEqual(tokenPlan, { windows: [], error: NO_QUOTA_HELP, signIn: "kept" });
});

test("readUsage reads Alibaba Cloud account balance with an AccessKey and combines it with Coding Plan limits", async () => {
  const fetchImpl = bssFetch(() => jsonResponse(BALANCE_OK));
  const plugin = await makePlugin(fetchImpl, { now: () => NOW_MS });
  const auth = makeAuth({
    metadata: {
      loginMethod: "api-key+accesskey",
      aliyunAccessKey: { accessKeyId: TEST_AK_ID, accessKeySecret: TEST_AK_SECRET },
    },
  });
  const usage = await plugin.auth.usage(async () => auth, { id: "bailian" });
  assert.equal(usage.plan, "按量付费");
  assert.equal(usage.signIn, "kept");
  assert.equal(usage.windows.length, 1);
  assert.deepEqual(usage.windows[0], {
    name: "阿里云账户余额",
    aside: true,
    display: "可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）",
  });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].params.Action, "QueryAccountBalance");

  const planAuth = makeAuth({
    key: TEST_PLAN_KEY,
    metadata: { aliyunAccessKey: { accessKeyId: TEST_AK_ID, accessKeySecret: TEST_AK_SECRET } },
  });
  const planUsage = await plugin.auth.usage(async () => planAuth, { id: "bailian" });
  assert.equal(planUsage.plan, "Coding Plan");
  assert.deepEqual(planUsage.windows.map((win) => win.name), ["Coding Plan 限额", "阿里云账户余额"]);
  assert.equal(planUsage.windows[1].display, "可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）");
});

test("readUsage reports BSS failures without clearing the API key or leaking secrets", async () => {
  const authWithAk = makeAuth({
    metadata: { aliyunAccessKey: { accessKeyId: TEST_AK_ID, accessKeySecret: TEST_AK_SECRET } },
  });

  const denied = await makePlugin(
    bssFetch(() => jsonResponse({ Code: "InvalidAccessKeyId.NotFound", Message: `bad ${TEST_AK_SECRET}`, Success: false }, 404)),
    { now: () => NOW_MS },
  ).then((plugin) => plugin.auth.usage(async () => authWithAk, { id: "bailian" }));
  assert.equal(denied.signIn, "kept");
  assert.deepEqual(denied.windows, []);
  assert.match(denied.error, /阿里云 AccessKey 无效或签名校验失败/);
  assert.equal(denied.error.includes(TEST_AK_SECRET), false);
  assert.equal(denied.error.includes(TEST_KEY), false);

  const noPermission = await makePlugin(
    bssFetch(() => jsonResponse({ Code: "NoPermission", Message: "denied", Success: false }, 403)),
    { now: () => NOW_MS },
  ).then((plugin) => plugin.auth.usage(async () => authWithAk, { id: "bailian" }));
  assert.equal(noPermission.signIn, "kept");
  assert.match(noPermission.error, /阿里云 AccessKey 无权读取账户余额/);
  assert.match(noPermission.error, /AliyunBSSReadOnlyAccess/);

  const planAuth = makeAuth({
    key: TEST_PLAN_KEY,
    metadata: { aliyunAccessKey: { accessKeyId: TEST_AK_ID, accessKeySecret: TEST_AK_SECRET } },
  });
  const partial = await makePlugin(
    bssFetch(() => jsonResponse({ Code: "InternalError", Message: "boom", Success: false }, 500)),
    { now: () => NOW_MS },
  ).then((plugin) => plugin.auth.usage(async () => planAuth, { id: "bailian" }));
  assert.equal(partial.signIn, "kept");
  assert.equal(partial.plan, "Coding Plan");
  assert.deepEqual(partial.windows.map((win) => win.name), ["Coding Plan 限额"]);
  assert.match(partial.error, /阿里云账户余额读取失败/);

  // Empty balance fields are reported as a format error, not shown as a zero balance.
  const emptyData = await makePlugin(
    bssFetch(() => jsonResponse({ Code: "200", Success: true, Data: { Currency: "CNY" } })),
    { now: () => NOW_MS },
  ).then((plugin) => plugin.auth.usage(async () => authWithAk, { id: "bailian" }));
  assert.equal(emptyData.signIn, "kept");
  assert.deepEqual(emptyData.windows, []);
  assert.match(emptyData.error, /余额字段为空|阿里云账户余额读取失败/);
});

test("usageError sanitizes messages and respects signIn", () => {
  const result = usageError(`failed with ${TEST_KEY}`, { secrets: [TEST_KEY] });
  assert.equal(result.error.includes(TEST_KEY), false);
  assert.equal(result.signIn, "kept");
  assert.equal(usageError("expired", { signIn: "expired" }).signIn, "expired");
});
