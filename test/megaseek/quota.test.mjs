import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

import {
  BASE_DAILY_TOKENS,
  DAY_SECONDS,
  informationalWindow,
  nextUtcMidnight,
  planOf,
  quotaWindow,
  resetInstant,
  usageError,
  windowFromEntry,
} from "../../src/vendors/megaseek/quota.mjs";
import {
  accountId,
  ledgerPath,
  readEntry,
  recordResponse,
  usageOfResponse,
} from "../../src/vendors/megaseek/ledger.mjs";
import { TEST_KEY, jsonResponse, sseResponse, tempStateFile } from "./helpers.mjs";

const NOW = Date.UTC(2026, 11, 23, 4, 30, 0); // 2026-12-23 04:30 UTC
const NEXT_MIDNIGHT_S = Math.floor(Date.UTC(2026, 11, 24, 0, 0, 0) / 1000);

function headers(values) {
  return new Headers(values);
}

test("resetInstant accepts Unix seconds, milliseconds and ISO, falling back to the coming UTC midnight", () => {
  assert.equal(resetInstant(String(NEXT_MIDNIGHT_S), NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(resetInstant(NEXT_MIDNIGHT_S, NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(resetInstant(NEXT_MIDNIGHT_S * 1000, NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(resetInstant("2026-12-24T00:00:00Z", NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  // A past reset means that window already rolled over.
  assert.equal(resetInstant(String(NEXT_MIDNIGHT_S - 86_400), NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(resetInstant("", NOW).toISOString(), "2026-12-24T00:00:00.000Z");
  assert.equal(nextUtcMidnight(NOW).toISOString(), "2026-12-24T00:00:00.000Z");
});

test("quotaWindow maps x-quota-* headers into the daily token window", () => {
  const window = quotaWindow(
    headers({
      "x-quota-limit": "100000000",
      "x-quota-used": "25000000",
      "x-quota-remaining": "75000000",
      "x-quota-reset": String(NEXT_MIDNIGHT_S),
    }),
    NOW,
  );
  assert.equal(window.name, "今日 Tokens（UTC）");
  assert.equal(window.span, DAY_SECONDS);
  assert.equal(window.unit, "tokens");
  assert.equal(window.limit, 100_000_000);
  assert.equal(window.amount, 25_000_000);
  assert.equal(window.used, 25);
  assert.equal(window.resetsAt, "2026-12-24T00:00:00.000Z");
  assert.equal("display" in window, false);
});

test("quotaWindow handles partial headers and no headers", () => {
  assert.equal(quotaWindow(headers({}), NOW), undefined);
  assert.equal(quotaWindow(undefined, NOW), undefined);

  const noSpend = quotaWindow(headers({ "x-quota-limit": "100000000" }), NOW);
  assert.equal(noSpend.limit, 100_000_000);
  assert.equal("amount" in noSpend, false);
  assert.equal("used" in noSpend, false);
  assert.match(noSpend.display, /100,000,000/);

  const noLimit = quotaWindow(headers({ "x-quota-used": "500" }), NOW);
  assert.equal(noLimit.amount, 500);
  assert.equal("limit" in noLimit, false);
  assert.match(noLimit.display, /500/);

  const remainingOnly = quotaWindow(headers({ "x-quota-remaining": "12345" }), NOW);
  assert.match(remainingOnly.display, /12,345/);
  assert.equal("used" in remainingOnly, false);
});

test("windowFromEntry, planOf and informationalWindow produce routing-safe windows", () => {
  const free = windowFromEntry({
    day: "2026-12-23",
    used: 1_000_000,
    limit: BASE_DAILY_TOKENS,
    resetsAt: "2026-12-24T00:00:00.000Z",
  });
  assert.equal(free.amount, 1_000_000);
  assert.equal(free.limit, 100_000_000);
  assert.equal(free.used, 1);
  assert.equal(planOf(free), "Free");

  const raised = windowFromEntry({
    day: "2026-12-23",
    used: 5,
    limit: 500_000_000,
    resetsAt: "2026-12-24T00:00:00.000Z",
  });
  assert.match(planOf(raised), /Raised allowance/);
  assert.equal(planOf(null), "Free");

  const info = informationalWindow(NOW);
  assert.equal(info.name, "今日 Tokens（UTC）");
  assert.equal(info.span, DAY_SECONDS);
  assert.equal(info.resetsAt, "2026-12-24T00:00:00.000Z");
  assert.equal("amount" in info, false);
  assert.equal("used" in info, false);
  assert.equal(info.display.includes("1 亿"), true);

  const err = usageError("bad secret-key-1234", { secrets: ["secret-key-1234"] });
  assert.equal(err.signIn, "kept");
  assert.deepEqual(err.windows, []);
  assert.equal(err.error.includes("secret-key-1234"), false);
});

test("ledgerPath honors stateFile, env and the Magpie config directory", () => {
  assert.equal(ledgerPath({ stateFile: "C:/tmp/x.json" }), "C:/tmp/x.json");
  const prev = process.env.MEGASEEK_USAGE_FILE;
  try {
    process.env.MEGASEEK_USAGE_FILE = "C:/tmp/env.json";
    assert.equal(ledgerPath({}), "C:/tmp/env.json");
  } finally {
    if (prev === undefined) delete process.env.MEGASEEK_USAGE_FILE;
    else process.env.MEGASEEK_USAGE_FILE = prev;
  }
  delete process.env.MEGASEEK_USAGE_FILE;
  const path = ledgerPath({});
  assert.match(path.replaceAll("\\", "/"), /\.config\/magpie\/megaseek-usage\.json$/);
});

test("recordResponse adds each request's own tokens to the header snapshot and never goes backwards", () => {
  const path = tempStateFile();
  // Headers say 1,000 used before this request; the body reports 25 tokens.
  const entry = recordResponse(
    path,
    TEST_KEY,
    headers({
      "x-quota-limit": "100000000",
      "x-quota-used": "1000",
      "x-quota-reset": String(NEXT_MIDNIGHT_S),
    }),
    25,
    NOW,
  );
  assert.equal(entry.used, 1025);
  assert.equal(entry.limit, 100_000_000);
  assert.equal(entry.resetsAt, "2026-12-24T00:00:00.000Z");

  // A concurrent request reporting an older snapshot cannot lower the count.
  const older = recordResponse(
    path,
    TEST_KEY,
    headers({ "x-quota-limit": "100000000", "x-quota-used": "900" }),
    0,
    NOW,
  );
  assert.equal(older.used, 1025);

  // A later response with headers and usage continues from the new snapshot.
  const next = recordResponse(
    path,
    TEST_KEY,
    headers({ "x-quota-limit": "100000000", "x-quota-used": "1025" }),
    100,
    NOW,
  );
  assert.equal(next.used, 1125);

  // The key is hashed, never written in plain text.
  const text = readFileSync(path, "utf8");
  assert.equal(text.includes(TEST_KEY), false);
  assert.equal(Object.keys(JSON.parse(text))[0], accountId(TEST_KEY));
  assert.deepEqual(readEntry(path, TEST_KEY, NOW), JSON.parse(text)[accountId(TEST_KEY)]);
  assert.equal(readEntry(path, "another-key", NOW), null);
});

test("recordResponse counts locally when a response carries no quota headers", () => {
  const path = tempStateFile();
  const first = recordResponse(path, TEST_KEY, headers({}), 300, NOW);
  assert.equal(first.used, 300);
  assert.equal(first.limit, BASE_DAILY_TOKENS);
  const second = recordResponse(path, TEST_KEY, headers({}), 200, NOW);
  assert.equal(second.used, 500);
  assert.equal(recordResponse(path, TEST_KEY, headers({}), null, NOW), null);
});

test("ledger entries roll over by UTC day and expire after their reset", () => {
  const path = tempStateFile();
  recordResponse(
    path,
    TEST_KEY,
    headers({ "x-quota-used": "100", "x-quota-limit": "100000000", "x-quota-reset": String(NEXT_MIDNIGHT_S) }),
    10,
    NOW,
  );
  // Next UTC day: the old entry is ignored and dropped on the next write.
  const tomorrow = NOW + 86_400_000;
  assert.equal(readEntry(path, TEST_KEY, tomorrow), null);
  const fresh = recordResponse(path, TEST_KEY, headers({ "x-quota-used": "0", "x-quota-limit": "100000000" }), 5, tomorrow);
  assert.equal(fresh.used, 5);
  assert.equal(Object.keys(JSON.parse(readFileSync(path, "utf8"))).length, 1);

  // An entry whose resetsAt is already in the past is stale.
  const expired = tempStateFile();
  writeFileSync(
    expired,
    JSON.stringify({
      [accountId(TEST_KEY)]: {
        day: "2026-12-23",
        used: 1,
        limit: 100_000_000,
        resetsAt: "2026-12-23T00:00:00.000Z",
        updatedAt: "2026-12-22T23:59:00.000Z",
      },
    }),
  );
  assert.equal(readEntry(expired, TEST_KEY, NOW), null);
});

test("usageOfResponse reads usage.total_tokens from JSON and SSE bodies without holding the reply", async () => {
  const json = jsonResponse({ usage: { total_tokens: 321, prompt_tokens: 300, completion_tokens: 21 } });
  assert.equal(await usageOfResponse(json), 321);
  assert.equal((await json.json()).usage.total_tokens, 321);

  const sse = sseResponse([
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[],"usage":{"total_tokens":456}}\n\n',
    "data: [DONE]\n\n",
  ]);
  assert.equal(await usageOfResponse(sse), 456);
  assert.equal((await sse.text()).includes("[DONE]"), true);

  assert.equal(await usageOfResponse(jsonResponse({ ok: true })), null);
});
