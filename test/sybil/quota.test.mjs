import test from "node:test";
import assert from "node:assert/strict";

import { TEST_COOKIE, TEST_KEY, jsonResponse, makeAuth, makePlugin } from "./helpers.mjs";
import {
  CREDIT_USD,
  creditsToUsd,
  fetchAccountMe,
  fetchHubJson,
  fetchSubscription,
  fetchUsage,
  formatCredits,
  formatTokens,
  formatUsd,
  freePreviewWindow,
  noCookieWindow,
  parseAccountMe,
  parseSubscription,
  parseUsageTotals,
  planLabelOf,
  planOf,
  readUsage,
  usageError,
  windowsFromData,
} from "../../src/vendors/sybil/quota.mjs";

const RESETS_AT = "2027-01-01T00:00:00.000Z";
const WEEK_RESETS_AT = "2026-12-28T00:00:00.000Z";

function subscriptionPayload(overrides = {}) {
  return {
    status: "active",
    plan: "starter",
    interval: "m",
    priceKeys: ["starter_monthly"],
    paygOverflow: false,
    currentPeriodEnd: RESETS_AT,
    allowance: {
      totalCredits: "6000000000",
      remainingCredits: "5500000000",
      resetsAt: RESETS_AT,
      weekCapCredits: "2000000000",
      weekRemainingCredits: "1800000000",
      weekResetsAt: WEEK_RESETS_AT,
    },
    ...overrides,
  };
}

function usagePayload(overrides = {}) {
  return {
    totals: {
      requests: 10,
      succeeded: 9,
      failed: 1,
      canceled: 0,
      inputTokens: 1000,
      outputTokens: 500,
      credits: 1000000,
      ttftP50Ms: 120,
      tokensPerSecond: 48.5,
    },
    accountingMode: "unbilled",
    asOf: "2026-12-27T00:00:00Z",
    through: "2026-12-26T23:00:00Z",
    ...overrides,
  };
}

function hubFetch({ me = true, subscription = true, usage = true } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    calls.push({
      path: target.pathname,
      search: target.search,
      cookie: headers.get("cookie"),
      origin: headers.get("origin"),
      referer: headers.get("referer"),
    });
    if (target.pathname === "/api/account/me") {
      if (me === "auth") return jsonResponse({ error: { message: "Sign in to continue." } }, 401);
      if (me === "error") return jsonResponse({ error: { message: "unavailable" } }, 500);
      return jsonResponse({ id: "acct-1", email: "user@example.com", credits: "6000000000", unbilled: true });
    }
    if (target.pathname === "/api/account/subscription") {
      if (subscription === "auth") return jsonResponse({ error: { message: "Sign in to continue." } }, 401);
      if (subscription === "error") return jsonResponse({ error: { message: "unavailable" } }, 500);
      return jsonResponse(subscriptionPayload());
    }
    if (target.pathname === "/api/platform/account/usage") {
      if (usage === "error") return jsonResponse({ error: { message: "unavailable" } }, 500);
      return jsonResponse(usagePayload());
    }
    return jsonResponse({}, 404);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("credits convert to USD (1 credit = $0.00000001) and format cleanly", () => {
  assert.equal(CREDIT_USD, 1e-8);
  assert.equal(creditsToUsd(100_000_000), 1);
  assert.equal(creditsToUsd("6000000000"), 60);
  assert.equal(creditsToUsd("bad"), undefined);
  assert.equal(formatUsd(60), "$60.00");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.005), "<$0.01");
  assert.equal(formatUsd(1234.5), "$1,234.50");
  assert.equal(formatUsd(undefined), "");
  assert.equal(formatTokens(12345), "12,345");
  assert.equal(formatCredits(6_000_000_000), "6,000,000,000");
});

test("parseAccountMe and parseSubscription read the Hub response shapes", () => {
  const account = parseAccountMe({
    id: "acct-1",
    email: "user@example.com",
    role: "USER",
    credits: "6000000000",
    unbilled: true,
    canInfer: true,
    planRequests: "0",
  });
  assert.deepEqual(account, {
    id: "acct-1",
    email: "user@example.com",
    role: "USER",
    credits: 6_000_000_000,
    unbilled: true,
    canInfer: true,
    planRequests: 0,
  });
  assert.equal(parseAccountMe({ account: { id: 42, email: "nested@example.com" } }).id, "42");
  assert.equal(parseAccountMe({}).id, "");

  const subscription = parseSubscription(subscriptionPayload());
  assert.equal(subscription.status, "active");
  assert.equal(subscription.subscribed, true);
  assert.equal(subscription.planId, "starter");
  assert.equal(subscription.plan, "Starter");
  assert.equal(subscription.interval, "m");
  assert.equal(subscription.paygOverflow, false);
  assert.deepEqual(subscription.priceKeys, ["starter_monthly"]);
  assert.deepEqual(subscription.allowance, {
    totalCredits: 6_000_000_000,
    remainingCredits: 5_500_000_000,
    resetsAt: RESETS_AT,
    weekCapCredits: 2_000_000_000,
    weekRemainingCredits: 1_800_000_000,
    weekResetsAt: WEEK_RESETS_AT,
  });
  assert.equal(planOf(subscription), "Starter");
  assert.equal(planLabelOf("pro"), "Pro");
  assert.equal(planLabelOf("max"), "Max");
  assert.equal(planLabelOf("unknown"), "");

  const flat = parseSubscription({
    status: "active",
    plan: "max",
    totalCredits: 100,
    remainingCredits: 80,
    resetsAt: 1_798_761_600_000,
  });
  assert.equal(flat.plan, "Max");
  assert.equal(flat.allowance.totalCredits, 100);
  assert.equal(flat.allowance.resetsAt, "2027-01-01T00:00:00.000Z");

  const none = parseSubscription({ status: "none" });
  assert.equal(none.subscribed, false);
  assert.equal(planOf(none), "Free");
  assert.equal(planOf(null), "Free");
});

test("parseUsageTotals prefers totals and falls back to rankings/series", () => {
  const totals = parseUsageTotals(usagePayload());
  assert.equal(totals.available, true);
  assert.equal(totals.requests, 10);
  assert.equal(totals.succeeded, 9);
  assert.equal(totals.failed, 1);
  assert.equal(totals.canceled, 0);
  assert.equal(totals.inputTokens, 1000);
  assert.equal(totals.outputTokens, 500);
  assert.equal(totals.totalTokens, 1500);
  assert.equal(totals.credits, 1_000_000);
  assert.equal(totals.ttftP50Ms, 120);
  assert.equal(totals.tokensPerSecond, 48.5);
  assert.equal(totals.accountingMode, "unbilled");
  assert.equal(totals.asOf, "2026-12-27T00:00:00.000Z");

  const derived = parseUsageTotals({
    rankings: [
      { modelId: "a", requests: 3, inputTokens: 100, outputTokens: 50 },
      { modelId: "b", requests: 2, inputTokens: 200, outputTokens: 25 },
    ],
    series: [{ modelId: "a", credits: 10 }, { modelId: "b", credits: 5 }],
  });
  assert.equal(derived.available, true);
  assert.equal(derived.requests, 5);
  assert.equal(derived.inputTokens, 300);
  assert.equal(derived.outputTokens, 75);
  assert.equal(derived.credits, 15);
  assert.equal(derived.succeeded, undefined);

  const empty = parseUsageTotals({});
  assert.equal(empty.available, false);
  assert.equal(empty.requests, undefined);
});

test("windowsFromData maps subscription allowance, credits, usage and the preview notice", () => {
  const account = parseAccountMe({ id: "acct-1", credits: "6000000000", unbilled: true });
  const subscription = parseSubscription(subscriptionPayload());
  const usage = parseUsageTotals(usagePayload());
  const result = windowsFromData({ account, subscription, usage });

  assert.equal(result.plan, "Starter");
  assert.deepEqual(
    result.windows.map((window) => window.name),
    ["本月套餐额度", "本周套餐额度", "Credits 余额", "近 30 天用量", "免费预览期"],
  );

  const [monthly, weekly, credits, usageWindow, preview] = result.windows;
  assert.equal(monthly.unit, "usd");
  assert.equal(monthly.limit, 60);
  assert.equal(monthly.amount, 5);
  assert.ok(Math.abs(monthly.used - (5 / 60) * 100) < 1e-9);
  assert.equal(monthly.balance, 55);
  assert.equal(monthly.balanceText, "$55.00");
  assert.equal(monthly.resetsAt, RESETS_AT);
  assert.match(monthly.display, /本月套餐剩余 \$55\.00 \/ \$60\.00/);
  assert.match(monthly.display, /预览期未计费/);

  assert.equal(weekly.limit, 20);
  assert.equal(weekly.amount, 2);
  assert.equal(weekly.balance, 18);
  assert.equal(weekly.resetsAt, WEEK_RESETS_AT);
  assert.match(weekly.display, /本周套餐剩余 \$18\.00 \/ \$20\.00/);

  assert.equal(credits.aside, true);
  assert.equal(credits.balance, 60);
  assert.equal(credits.balanceText, "$60.00");
  assert.match(credits.display, /6,000,000,000 credits/);

  assert.equal(usageWindow.aside, true);
  assert.equal(usageWindow.name, "近 30 天用量");
  assert.match(usageWindow.display, /请求 10 次/);
  assert.match(usageWindow.display, /成功 9 \/ 失败 1 \/ 取消 0/);
  assert.match(usageWindow.display, /输入 1,000 \/ 输出 500 tokens/);
  assert.match(usageWindow.display, /预览期未计费/);

  assert.equal(preview.aside, true);
  assert.match(preview.display, /2027-01-01/);
});

test("windowsFromData handles billed usage, free accounts and empty payloads", () => {
  const billed = windowsFromData({
    account: parseAccountMe({ credits: "0", unbilled: false }),
    subscription: parseSubscription({ status: "none" }),
    usage: parseUsageTotals(usagePayload({ accountingMode: "billed" })),
  });
  assert.equal(billed.plan, "Free");
  assert.deepEqual(
    billed.windows.map((window) => window.name),
    ["Credits 余额", "近 30 天用量"],
  );
  assert.match(billed.windows[1].display, /花费 \$0\.01/);

  const free = windowsFromData({
    account: parseAccountMe({ id: "acct-free", unbilled: false }),
    subscription: parseSubscription({ status: "none" }),
  });
  assert.equal(free.plan, "Free");
  assert.equal(free.windows.length, 1);
  assert.equal(free.windows[0].name, "Sybil 额度");
  assert.match(free.windows[0].display, /billing/);

  const empty = windowsFromData({});
  assert.equal(empty.plan, "Free");
  assert.equal(empty.windows.length, 1);

  assert.match(freePreviewWindow().display, /免费/);
  assert.match(noCookieWindow().display, /浏览器登录/);
});

test("fetchHubJson sends the session cookie with Origin/Referer and classifies failures", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({
      url: String(url),
      cookie: headers.get("cookie"),
      origin: headers.get("origin"),
      referer: headers.get("referer"),
      accept: headers.get("accept"),
      ua: headers.get("user-agent"),
    });
    return jsonResponse({ id: "acct-1" });
  };
  const payload = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl,
    timeoutMs: 1000,
  });
  assert.deepEqual(payload, { id: "acct-1" });
  assert.equal(calls[0].url, "https://sybil.com/api/account/me");
  assert.equal(calls[0].cookie, TEST_COOKIE);
  assert.equal(calls[0].origin, "https://sybil.com");
  assert.equal(calls[0].referer, "https://sybil.com/keys");
  assert.equal(calls[0].accept, "application/json");
  assert.match(calls[0].ua, /^magpie-sybil\//);

  const unauthorized = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl: async () => jsonResponse({ error: { message: "Sign in to continue." } }, 401),
  }).catch((error) => error);
  assert.equal(unauthorized.kind, "auth");
  assert.equal(unauthorized.status, 401);

  const forbidden = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl: async () => jsonResponse({ error: { message: "This request must originate from the Hub." } }, 403),
  }).catch((error) => error);
  assert.equal(forbidden.kind, "forbidden");

  const upstream = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl: async () => jsonResponse({ error: { message: "boom" } }, 500),
  }).catch((error) => error);
  assert.equal(upstream.kind, "upstream");
  assert.equal(upstream.status, 500);

  const malformed = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl: async () => new Response("not json", { status: 200 }),
  }).catch((error) => error);
  assert.equal(malformed.kind, "format");

  const hangingFetch = (_url, init = {}) =>
    new Promise((_resolve, reject) => {
      const signal = init.signal;
      const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (signal?.aborted) abort();
      else signal?.addEventListener?.("abort", abort, { once: true });
    });
  const timeout = await fetchHubJson("/api/account/me", {
    cookie: TEST_COOKIE,
    fetchImpl: hangingFetch,
    timeoutMs: 20,
  }).catch((error) => error);
  assert.equal(timeout.kind, "timeout");
});

test("fetchAccountMe/fetchSubscription/fetchUsage wrap the Hub endpoints", async () => {
  const fetchImpl = hubFetch();
  const account = await fetchAccountMe({ cookie: TEST_COOKIE, fetchImpl });
  assert.equal(account.id, "acct-1");
  const subscription = await fetchSubscription({ cookie: TEST_COOKIE, fetchImpl });
  assert.equal(subscription.plan, "Starter");
  const usage = await fetchUsage({ cookie: TEST_COOKIE, fetchImpl });
  assert.equal(usage.requests, 10);
  const usageCall = fetchImpl.calls.find((call) => call.path === "/api/platform/account/usage");
  assert.equal(usageCall.search, "?days=30&tz=UTC");
});

test("readUsage with a console cookie returns plan and windows from the Hub APIs", async () => {
  const fetchImpl = hubFetch();
  const plugin = await makePlugin(fetchImpl);
  const auth = makeAuth({ metadata: { loginMethod: "browser", consoleCookie: TEST_COOKIE } });
  const usage = await plugin.auth.usage(async () => auth);
  assert.equal(usage.plan, "Starter");
  assert.equal(usage.signIn, "kept");
  assert.deepEqual(
    usage.windows.map((window) => window.name),
    ["本月套餐额度", "本周套餐额度", "Credits 余额", "近 30 天用量", "免费预览期"],
  );
  assert.equal(fetchImpl.calls.length, 3);
  for (const call of fetchImpl.calls) {
    assert.equal(call.cookie, TEST_COOKIE);
    assert.equal(call.origin, "https://sybil.com");
    assert.equal(call.referer, "https://sybil.com/keys");
  }
});

test("readUsage handles expired sessions, partial failures and redacts secrets", async () => {
  const expiredFetch = hubFetch({ me: "auth", subscription: "auth", usage: "auth" });
  const plugin = await makePlugin(expiredFetch);
  const auth = makeAuth({ metadata: { loginMethod: "browser", consoleCookie: TEST_COOKIE } });
  const expired = await plugin.auth.usage(async () => auth);
  assert.deepEqual(expired.windows, []);
  assert.match(expired.error, /会话已过期/);
  assert.equal(expired.signIn, "kept");
  assert.equal(expired.error.includes(TEST_KEY), false);
  assert.equal(expired.error.includes(TEST_COOKIE), false);

  const partialFetch = hubFetch({ subscription: "error" });
  const partialPlugin = await makePlugin(partialFetch);
  const partial = await partialPlugin.auth.usage(async () => auth);
  assert.equal(partial.plan, "Free");
  assert.ok(partial.windows.some((window) => window.name === "Credits 余额"));
  assert.match(partial.error, /HTTP 500/);
  assert.equal(partial.error.includes(TEST_COOKIE), false);

  const usageFailFetch = hubFetch({ usage: "error" });
  const usageFailPlugin = await makePlugin(usageFailFetch);
  const usageFail = await usageFailPlugin.auth.usage(async () => auth);
  assert.equal(usageFail.plan, "Starter");
  assert.ok(usageFail.windows.some((window) => window.name === "本月套餐额度"));
  assert.equal(usageFail.error, undefined);

  assert.equal(usageError("secret-key-1234", { secrets: ["secret-key-1234"] }).error.includes("secret-key-1234"), false);
});

test("readUsage reports missing sign-in without touching the network", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({});
  });
  const missing = await plugin.auth.usage(async () => ({ type: "api", key: "" }));
  assert.match(missing.error, /未登录/);
  assert.equal(calls, 0);
  const failed = await plugin.auth.usage(async () => {
    throw new Error("auth unreadable");
  });
  assert.match(failed.error, /账号失败/);
});

test("readUsage uses consoleOrigin from metadata/options for custom console hosts", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = new URL(String(url));
    calls.push(target.origin);
    if (target.pathname === "/api/account/me") return jsonResponse({ id: "acct-local" });
    if (target.pathname === "/api/account/subscription") return jsonResponse({ status: "none" });
    return jsonResponse({});
  };
  const plugin = await makePlugin(fetchImpl, { console_origin: "http://127.0.0.1:8787" });
  const auth = makeAuth({
    metadata: { consoleCookie: TEST_COOKIE, consoleOrigin: "http://127.0.0.1:9999" },
  });
  const usage = await plugin.auth.usage(async () => auth);
  assert.equal(usage.plan, "Free");
  assert.deepEqual(calls, ["http://127.0.0.1:9999", "http://127.0.0.1:9999", "http://127.0.0.1:9999"]);
});
