import test from "node:test";
import assert from "node:assert/strict";

import {
  fetchActiveConsoleApiKey,
  listConsoleApiKeys,
  rankApiKeyCandidates,
  tokenItemsFromPayload,
} from "../../src/vendors/dtmaas/console.mjs";
import {
  API_BASE,
  CONSOLE_BASE,
  jsonResponse,
  modelItem,
} from "./helpers.mjs";

const COOKIE = "sid=console-session; token=console-token";

test("tokenItemsFromPayload reads array, list, items, rows and nested data shapes", () => {
  const a = { tokenId: "a", tokenValue: "sk-a" };
  const b = { tokenId: "b", tokenValue: "sk-b" };
  assert.deepEqual(tokenItemsFromPayload([a, b, null, "x"]), [a, b]);
  assert.deepEqual(tokenItemsFromPayload({ list: [a], count: 1 }), [a]);
  assert.deepEqual(tokenItemsFromPayload({ items: [a, b] }), [a, b]);
  assert.deepEqual(tokenItemsFromPayload({ rows: [a] }), [a]);
  assert.deepEqual(tokenItemsFromPayload({ data: { list: [a] } }), [a]);
  assert.deepEqual(tokenItemsFromPayload({ data: { data: { items: [b] } } }), [b]);
  assert.deepEqual(tokenItemsFromPayload({ data: null }), []);
  assert.deepEqual(tokenItemsFromPayload(null), []);
});

test("rankApiKeyCandidates prefers active default Token Plan keys and filters unusable records", () => {
  const tokens = [
    { tokenId: "credit-old", tokenName: "credit non-default", tokenValue: "sk-credit-nondefault", tokenType: "BY_CREDIT", status: 1, isDefault: false },
    { tokenId: "credit-default", tokenName: "credit default", tokenValue: "sk-credit-default", tokenType: "BY_CREDIT", status: 1, isDefault: true },
    { tokenId: "amount-default", tokenName: "amount default", tokenValue: "sk-amount-default", tokenType: "BY_AMOUNT", status: 1, isDefault: true },
    { tokenId: "disabled", tokenName: "disabled", tokenValue: "sk-disabled", tokenType: "BY_CREDIT", status: 2 },
    { tokenId: "user-disabled", tokenName: "user disabled", tokenValue: "sk-user-disabled", tokenType: "BY_CREDIT", status: 1, userEnable: "DISABLED" },
    { tokenId: "expired", tokenName: "expired", tokenValue: "sk-expired", tokenType: "BY_CREDIT", status: 3 },
    { tokenId: "missing-key", tokenName: "missing key", tokenType: "BY_CREDIT", status: 1 },
    { tokenId: "coding", tokenName: "coding plan", tokenValue: "sk-coding", tokenType: "CODING_PLAN", status: 1 },
    { tokenId: "amount", tokenName: "amount", tokenValue: "sk-amount", tokenType: "BY_AMOUNT", status: 1 },
    { tokenId: "unknown", tokenName: "unknown", tokenValue: "sk-unknown", tokenType: "CUSTOM", status: 1 },
    { tokenId: "dup-key", tokenName: "duplicate key", tokenValue: "sk-credit-default", tokenType: "BY_CREDIT", status: 1, isDefault: false },
    { tokenId: "space", tokenName: "space in key", tokenValue: "sk bad value", tokenType: "BY_CREDIT", status: 1 },
    { tokenId: "enabled-str", tokenName: "string default", tokenValue: "sk-credit-string-default", tokenType: "BY_CREDIT", status: "ENABLED", isDefault: "true" },
    null,
  ];
  const ranked = rankApiKeyCandidates(tokens);
  assert.deepEqual(
    ranked.map((candidate) => candidate.key),
    [
      "sk-credit-default",
      "sk-credit-string-default",
      "sk-credit-nondefault",
      "sk-amount-default",
      "sk-amount",
      "sk-unknown",
    ],
  );
  assert.deepEqual(ranked[0], {
    key: "sk-credit-default",
    tokenId: "credit-default",
    tokenName: "credit default",
    tokenType: "BY_CREDIT",
    isDefault: true,
  });
  assert.equal(ranked.some((candidate) => candidate.key === "sk coding"), false);

  const hinted = rankApiKeyCandidates(
    [{ tokenId: "hinted", tokenName: "hinted", tokenValue: "sk-hinted", status: 1, isDefault: 1 }],
    { tokenTypeHint: "BY_AMOUNT" },
  );
  assert.equal(hinted[0].tokenType, "BY_AMOUNT");
  assert.deepEqual(rankApiKeyCandidates([]), []);
  assert.deepEqual(rankApiKeyCandidates(null), []);
});

test("listConsoleApiKeys calls the tenant user-token endpoint with console session headers", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    calls.push({
      path: target.pathname,
      tokenType: target.searchParams.get("tokenType"),
      pageNum: target.searchParams.get("pageNum"),
      pageSize: target.searchParams.get("pageSize"),
      cookie: headers.get("cookie"),
      referer: headers.get("referer"),
    });
    return jsonResponse({
      success: true,
      errorCode: 0,
      data: {
        list: [
          { tokenId: "tok-1", tokenName: "Plan Key", tokenValue: "sk-auto-key", tokenType: "BY_CREDIT", status: 1 },
        ],
        count: 1,
      },
    });
  };

  const items = await listConsoleApiKeys({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    tokenType: "BY_CREDIT",
    fetchImpl,
    timeoutMs: 5000,
  });
  assert.deepEqual(items.map((item) => item.tokenId), ["tok-1"]);
  assert.deepEqual(calls, [
    {
      path: "/api/v1/user-tokens/tenant-123",
      tokenType: "BY_CREDIT",
      pageNum: "1",
      pageSize: "100",
      cookie: COOKIE,
      referer: `${CONSOLE_BASE}/console/token-plan`,
    },
  ]);

  const forbidden = async () => jsonResponse({ success: false, errorCode: 10002, errorMsg: "Forbidden" }, 403);
  await assert.rejects(
    () =>
      listConsoleApiKeys({
        cookie: COOKIE,
        tenantId: "tenant-123",
        consoleBaseURL: CONSOLE_BASE,
        tokenType: "BY_CREDIT",
        fetchImpl: forbidden,
        timeoutMs: 5000,
      }),
    (error) => /HTTP 403/.test(error.message) && !error.message.includes(COOKIE),
  );
});

test("fetchActiveConsoleApiKey picks and verifies the default Token Plan key", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    calls.push({ path: target.pathname, tokenType: target.searchParams.get("tokenType"), auth: headers.get("authorization") });
    if (target.pathname === "/api/v1/user-tokens/tenant-123") {
      return jsonResponse({
        success: true,
        data: {
          list: [
            { tokenId: "tok-credit", tokenName: "Plan Key", tokenValue: "sk-auto-credit", tokenType: "BY_CREDIT", status: 1, isDefault: true },
            { tokenId: "tok-amount", tokenName: "Paygo Key", tokenValue: "sk-auto-amount", tokenType: "BY_AMOUNT", status: 1 },
          ],
          count: 2,
        },
      });
    }
    if (target.pathname === "/v1/models") {
      assert.equal(headers.get("authorization"), "Bearer sk-auto-credit");
      return jsonResponse({ data: [modelItem("demo-model")], has_more: false });
    }
    throw new Error(`unexpected ${target.href}`);
  };

  const result = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl,
    timeoutMs: 5000,
  });
  assert.deepEqual(result, {
    ok: true,
    key: "sk-auto-credit",
    tokenId: "tok-credit",
    tokenName: "Plan Key",
    tokenType: "BY_CREDIT",
    source: "console",
  });
  assert.deepEqual(calls, [
    { path: "/api/v1/user-tokens/tenant-123", tokenType: "BY_CREDIT", auth: null },
    { path: "/v1/models", tokenType: null, auth: "Bearer sk-auto-credit" },
  ]);
});

test("fetchActiveConsoleApiKey skips rejected candidates and falls through BY_CREDIT to BY_AMOUNT", async () => {
  const authSeen = [];
  const listTypes = [];
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    if (target.pathname === "/api/v1/user-tokens/tenant-123") {
      const tokenType = target.searchParams.get("tokenType");
      listTypes.push(tokenType);
      if (tokenType === "BY_CREDIT") {
        return jsonResponse({
          success: true,
          data: {
            list: [
              { tokenId: "bad-default", tokenName: "Revoked", tokenValue: "sk-revoked-default", tokenType: "BY_CREDIT", status: 1, isDefault: true },
              { tokenId: "good-credit", tokenName: "Working", tokenValue: "sk-working-credit", tokenType: "BY_CREDIT", status: 1 },
            ],
          },
        });
      }
      return jsonResponse({
        success: true,
        data: {
          list: [
            { tokenId: "good-amount", tokenName: "Paygo", tokenValue: "sk-working-amount", tokenType: "BY_AMOUNT", status: 1, isDefault: true },
          ],
        },
      });
    }
    if (target.pathname === "/v1/models" || target.pathname === "/compatible-mode/v1/models") {
      const auth = headers.get("authorization");
      authSeen.push({ path: target.pathname, auth });
      if (auth === "Bearer sk-revoked-default") {
        return jsonResponse({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401);
      }
      if (auth === "Bearer sk-working-credit") {
        return jsonResponse({ data: [modelItem("credit-model")], has_more: false });
      }
      throw new Error(`unexpected auth ${auth}`);
    }
    throw new Error(`unexpected ${target.href}`);
  };

  const result = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl,
    timeoutMs: 5000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.key, "sk-working-credit");
  assert.equal(result.tokenType, "BY_CREDIT");
  assert.deepEqual(listTypes, ["BY_CREDIT"]);
  assert.deepEqual(authSeen, [
    { path: "/v1/models", auth: "Bearer sk-revoked-default" },
    { path: "/v1/models", auth: "Bearer sk-working-credit" },
  ]);

  listTypes.length = 0;
  const amountFetch = async (url, init) => {
    const target = new URL(String(url));
    if (target.pathname === "/api/v1/user-tokens/tenant-123") {
      const tokenType = target.searchParams.get("tokenType");
      listTypes.push(tokenType);
      return jsonResponse({
        success: true,
        data: {
          list:
            tokenType === "BY_CREDIT"
              ? []
              : [{ tokenId: "tok-amount", tokenName: "Paygo", tokenValue: "sk-working-amount", tokenType: "BY_AMOUNT", status: 1, isDefault: true }],
        },
      });
    }
    if (target.pathname === "/v1/models") {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer sk-working-amount");
      return jsonResponse({ data: [], has_more: false });
    }
    throw new Error(`unexpected ${target.href}`);
  };
  const amount = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl: amountFetch,
    timeoutMs: 5000,
  });
  assert.equal(amount.ok, true);
  assert.equal(amount.key, "sk-working-amount");
  assert.equal(amount.tokenType, "BY_AMOUNT");
  assert.deepEqual(listTypes, ["BY_CREDIT", "BY_AMOUNT"]);
});

test("fetchActiveConsoleApiKey reports actionable failures without leaking cookies or keys", async () => {
  const calls = [];
  const emptyFetch = async (url) => {
    calls.push(new URL(String(url)).pathname);
    return jsonResponse({ success: true, data: { list: [] } });
  };
  const none = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl: emptyFetch,
    timeoutMs: 5000,
  });
  assert.equal(none.ok, false);
  assert.match(none.error, /没能自动获取可用的 DTMaaS API Key/);
  assert.match(none.error, /API Key \+ 浏览器登录/);
  assert.equal(none.error.includes(COOKIE), false);
  assert.deepEqual(calls, ["/api/v1/user-tokens/tenant-123", "/api/v1/user-tokens/tenant-123"]);

  const forbiddenFetch = async () =>
    jsonResponse({ success: false, errorCode: 10002, errorMsg: "Forbidden", errorDetail: `cookie=${COOKIE}` }, 403);
  const forbidden = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl: forbiddenFetch,
    timeoutMs: 5000,
  });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.error, /读取 BY_(?:CREDIT|AMOUNT) Key 列表失败/);
  assert.equal(forbidden.error.includes(COOKIE), false);
  assert.equal(forbidden.error.includes("sk-"), false);
  assert.equal(forbidden.error.includes("sk-revoked"), false);

  const invalidFetch = async (url) => {
    const target = new URL(String(url));
    if (target.pathname === "/api/v1/user-tokens/tenant-123") {
      return jsonResponse({
        success: true,
        data: {
          list: [
            { tokenId: "tok-bad", tokenName: "Bad", tokenValue: "sk-bad-candidate", tokenType: "BY_CREDIT", status: 1, isDefault: true },
          ],
        },
      });
    }
    return jsonResponse({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401);
  };
  const rejected = await fetchActiveConsoleApiKey({
    cookie: COOKIE,
    tenantId: "tenant-123",
    consoleBaseURL: CONSOLE_BASE,
    apiBaseURL: API_BASE,
    fetchImpl: invalidFetch,
    timeoutMs: 5000,
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /验证候选 API Key 失败/);
  assert.equal(rejected.error.includes("sk-bad-candidate"), false);
  assert.equal(rejected.error.includes(COOKIE), false);
});

test("fetchActiveConsoleApiKey propagates cancellation as AbortError", async () => {
  const controller = new AbortController();
  const fetchImpl = async (url, init) => {
    controller.abort();
    throw new DOMException("The operation was aborted.", "AbortError");
  };
  await assert.rejects(
    () =>
      fetchActiveConsoleApiKey({
        cookie: COOKIE,
        tenantId: "tenant-123",
        consoleBaseURL: CONSOLE_BASE,
        apiBaseURL: API_BASE,
        fetchImpl,
        timeoutMs: 5000,
        signal: controller.signal,
      }),
    (error) => error?.name === "AbortError",
  );
});
