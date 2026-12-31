import test from "node:test";
import assert from "node:assert/strict";

import {
  browserArgs,
  cookieHeaderFromCookies,
  cookieValueOf,
  cookiesForHost,
  findBrowserExecutable,
  harvestBrowserLogin,
  parseWindowsBrowserCommand,
  startBrowserLoginFlow,
} from "../../src/shared/browser.mjs";

const NOW = 1_800_000_000_000;

function fakeSession(sequences, { alive = true, closeThrows = false } = {}) {
  let index = 0;
  let closed = 0;
  const state = {
    closedCount: () => closed,
  };
  const session = {
    async cookies() {
      const current = sequences[Math.min(index, sequences.length - 1)];
      index++;
      return typeof current === "function" ? current() : current;
    },
    isAlive: () => (typeof alive === "function" ? alive() : alive),
    async close() {
      closed++;
      if (closeThrows) throw new Error("close failed");
    },
  };
  return { session, state };
}

test("cookie filtering honours domain, path, expiry, validity and specificity", () => {
  const cookies = [
    { name: "sid", value: "parent", domain: ".example.com", path: "/", expires: 4_102_444_800 },
    { name: "sid", value: "exact", domain: "console.example.com", path: "/", expires: 4_102_444_800 },
    { name: "pathlong", value: "deep", domain: "console.example.com", path: "/app", expires: 4_102_444_800 },
    { name: "pathshort", value: "root", domain: "console.example.com", path: "/", expires: 4_102_444_800 },
    { name: "expired", value: "old", domain: "console.example.com", path: "/", expires: 1_700_000_000 },
    { name: "empty", value: "", domain: "console.example.com", path: "/" },
    { name: "foreign", value: "x", domain: "other.com", path: "/" },
    { name: "bad name", value: "x", domain: "console.example.com", path: "/" },
    { name: "badvalue", value: "a;b", domain: "console.example.com", path: "/" },
  ];
  const applicable = cookiesForHost(cookies, "https://console.example.com/app/x", { now: NOW });
  assert.deepEqual(
    applicable.map((cookie) => `${cookie.name}=${cookie.value}`),
    ["pathlong=deep", "sid=exact", "pathshort=root"],
  );
  assert.equal(
    cookieHeaderFromCookies(cookies, "https://console.example.com/app/x", { now: NOW }),
    "pathlong=deep; sid=exact; pathshort=root",
  );
  assert.equal(cookieValueOf(cookies, "sid", "https://console.example.com/"), "exact");
  assert.equal(cookieValueOf(cookies, "missing", "https://console.example.com/"), "");
  assert.deepEqual(cookiesForHost(cookies, "not a url"), []);
  assert.equal(cookieHeaderFromCookies([], "https://console.example.com"), "");
});

test("browser discovery and arguments work without touching a real browser", () => {
  const exists = (candidate) => candidate.endsWith("chrome.exe") && candidate.includes("Chrome");
  const found = findBrowserExecutable({
    platform: "win32",
    env: { PROGRAMFILES: "C:\\Program Files" },
    exists,
    registeredCommand: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" -- "%1"',
  });
  assert.equal(found, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");

  assert.equal(
    parseWindowsBrowserCommand('"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" -- "%1"'),
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  );
  assert.equal(parseWindowsBrowserCommand('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -- "%1"'), undefined);
  assert.equal(parseWindowsBrowserCommand(""), undefined);

  assert.throws(
    () => findBrowserExecutable({ platform: "win32", env: { PROGRAMFILES: "C:\\Nope" }, exists: () => false }),
    /找不到可用的系统 Chromium 浏览器/,
  );
  assert.throws(
    () => findBrowserExecutable({ browserPath: "C:\\missing\\chrome.exe", exists: () => false }),
    /指定的浏览器可执行文件不存在/,
  );

  const args = browserArgs({
    executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    profileDir: "C:\\Temp\\profile",
    loginUrl: "https://example.com/login",
  });
  assert.equal(args.includes("--user-data-dir=C:\\Temp\\profile"), true);
  assert.equal(args.includes("--remote-debugging-port=0"), true);
  assert.equal(args.includes("--remote-debugging-address=127.0.0.1"), true);
  assert.equal(args.includes("--edge-skip-compat-layer-relaunch"), false);
  assert.equal(args.at(-1), "https://example.com/login");

  const edgeArgs = browserArgs({
    executable: "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    profileDir: "C:\\Temp\\profile",
    loginUrl: "http://127.0.0.1:8787/login",
  });
  assert.equal(edgeArgs.includes("--edge-skip-compat-layer-relaunch"), true);
  assert.throws(() => browserArgs({ executable: "chrome.exe", profileDir: "", loginUrl: "https://x" }), /profile directory/);
  assert.throws(() => browserArgs({ executable: "chrome.exe", profileDir: "x", loginUrl: "file:///tmp/x" }), /http\(s\)/);
});

test("harvestBrowserLogin polls cookies until validate succeeds and always closes the browser", async () => {
  const calls = [];
  const { session, state } = fakeSession([
    [],
    [{ name: "acw_tc", value: "anon", domain: ".example.com", path: "/" }],
    [{ name: "login_ticket", value: "ticket-1", domain: ".example.com", path: "/" }],
  ]);
  const result = await harvestBrowserLogin({
    loginUrl: "https://console.example.com/login",
    cookieURL: "https://console.example.com",
    timeoutMs: 2000,
    pollMs: 5,
    retryMs: 5,
    label: "测试平台",
    browserLauncher: async (options) => {
      calls.push(options);
      return session;
    },
    validate: ({ cookies, cookieHeader }) => {
      const ticket = cookieValueOf(cookies, "login_ticket", "https://console.example.com");
      if (!ticket) return { type: "failed", error: "not logged in" };
      return { type: "success", ticket, seenHeader: cookieHeader };
    },
  });
  assert.equal(result.type, "success");
  assert.equal(result.ticket, "ticket-1");
  assert.equal(result.cookieHeader, "login_ticket=ticket-1");
  assert.equal(result.seenHeader, "login_ticket=ticket-1");
  assert.equal(state.closedCount(), 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].loginUrl, "https://console.example.com/login");
});

test("harvestBrowserLogin reports timeout, closed window, launch errors and cancellation", async () => {
  let closed = 0;
  await assert.rejects(
    () =>
      harvestBrowserLogin({
        loginUrl: "https://console.example.com/login",
        timeoutMs: 60,
        pollMs: 10,
        retryMs: 5,
        label: "测试平台",
        browserLauncher: async () => ({
          cookies: async () => [],
          isAlive: () => true,
          close: async () => {
            closed++;
          },
        }),
        validate: () => ({ type: "failed", error: "waiting" }),
      }),
    /浏览器登录超时.*测试平台.*登录 Cookie/,
  );
  assert.equal(closed, 1);

  await assert.rejects(
    () =>
      harvestBrowserLogin({
        loginUrl: "https://console.example.com/login",
        timeoutMs: 500,
        pollMs: 10,
        browserLauncher: async () => ({
          cookies: async () => [],
          isAlive: () => false,
          close: async () => {},
        }),
        validate: () => ({ type: "success" }),
      }),
    /浏览器登录窗口已关闭/,
  );

  await assert.rejects(
    () =>
      harvestBrowserLogin({
        loginUrl: "https://console.example.com/login",
        browserLauncher: async () => {
          throw new Error("找不到浏览器");
        },
        validate: () => ({ type: "success" }),
      }),
    /找不到浏览器/,
  );

  await assert.rejects(
    () =>
      harvestBrowserLogin({
        loginUrl: "https://console.example.com/login",
        browserLauncher: async () => null,
        validate: () => ({ type: "success" }),
      }),
    /没有返回有效的会话/,
  );

  await assert.rejects(() => harvestBrowserLogin({ loginUrl: "https://x" }), /validate function/);

  let abortClosed = 0;
  const controller = new AbortController();
  const pending = harvestBrowserLogin({
    loginUrl: "https://console.example.com/login",
    timeoutMs: 5000,
    pollMs: 20,
    signal: controller.signal,
    browserLauncher: async () => ({
      cookies: async () => [],
      isAlive: () => true,
      close: async () => {
        abortClosed++;
      },
    }),
    validate: () => ({ type: "failed", error: "waiting" }),
  });
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(() => pending, (error) => error.name === "AbortError");
  assert.equal(abortClosed, 1);
});

test("harvestBrowserLogin tolerates a close failure after a successful login", async () => {
  const { session } = fakeSession(
    [[{ name: "login_ticket", value: "t", domain: "console.example.com", path: "/" }]],
    { closeThrows: true },
  );
  const result = await harvestBrowserLogin({
    loginUrl: "https://console.example.com/login",
    cookieURL: "https://console.example.com",
    timeoutMs: 500,
    pollMs: 5,
    browserLauncher: async () => session,
    validate: ({ cookieHeader }) => (cookieHeader ? { type: "success" } : { type: "failed" }),
  });
  assert.equal(result.type, "success");
  assert.equal(result.cookieHeader, "login_ticket=t");
});

test("startBrowserLoginFlow exposes a cancellable promise and marks settled", async () => {
  let closed = 0;
  const flow = startBrowserLoginFlow({
    loginUrl: "https://console.example.com/login",
    timeoutMs: 5000,
    pollMs: 20,
    browserLauncher: async () => ({
      cookies: async () => [],
      isAlive: () => true,
      close: async () => {
        closed++;
      },
    }),
    validate: () => ({ type: "failed", error: "waiting" }),
  });
  assert.equal(flow.settled, false);
  flow.cancel();
  await assert.rejects(() => flow.promise, (error) => error.name === "AbortError");
  assert.equal(flow.settled, true);
  assert.equal(closed, 1);
  // Cancelling again is a no-op.
  flow.cancel();
  flow.close();
  await assert.rejects(() => flow.promise, (error) => error.name === "AbortError");
});
