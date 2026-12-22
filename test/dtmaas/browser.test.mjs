import test from "node:test";
import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import {
  beginBrowserHarvest,
  browserArgs,
  cleanBrowserEnv,
  cookieHeaderFromCookies,
  findBrowserExecutable,
  parseWindowsBrowserCommand,
} from "../../src/vendors/dtmaas/browser.mjs";
import { CONSOLE_BASE } from "./helpers.mjs";

async function settle(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

test("cleanBrowserEnv removes launcher-breaking variables without mutating the input", () => {
  const original = {
    PATH: "C:\\Windows",
    KEEP: "yes",
    __COMPAT_LAYER: "DetectorsAdminProtection",
    COMPAT_LAYER: "x",
    CHROME_HEADLESS: "1",
    ELECTRON_RUN_AS_NODE: "1",
    CHROME_CRASHPAD_PIPE_NAME: "\\\\.\\pipe\\x",
  };
  const cleaned = cleanBrowserEnv(original);
  assert.deepEqual(cleaned, { PATH: "C:\\Windows", KEEP: "yes" });
  assert.equal(original.__COMPAT_LAYER, "DetectorsAdminProtection", "input env must not be mutated");
});

test("parseWindowsBrowserCommand accepts only Chromium-family executables", () => {
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  assert.equal(parseWindowsBrowserCommand(`"${chrome}" --single-argument %1`), chrome);
  assert.equal(parseWindowsBrowserCommand(`${edge} -- "%1"`), edge);
  assert.equal(parseWindowsBrowserCommand('"C:\\Tools\\chromium.exe"'), "C:\\Tools\\chromium.exe");
  assert.equal(parseWindowsBrowserCommand('"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint'), undefined);
  assert.equal(parseWindowsBrowserCommand(""), undefined);
  assert.equal(parseWindowsBrowserCommand(null), undefined);
});

test("findBrowserExecutable prefers explicit paths, then registered default, then install locations", () => {
  const env = {
    PROGRAMFILES: "C:\\Program Files",
    "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
  };
  const chrome = win32.join(env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe");
  const edge = win32.join(env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe");
  const registered = "C:\\Browser\\Edge\\msedge.exe";

  assert.equal(
    findBrowserExecutable({
      platform: "win32",
      env,
      registeredCommand: `"${registered}" -- "%1"`,
      exists: (path) => path === registered || path === chrome || path === edge,
    }),
    registered,
  );
  assert.equal(
    findBrowserExecutable({
      platform: "win32",
      env,
      registeredCommand: '"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint',
      exists: (path) => path === chrome || path === edge,
    }),
    chrome,
  );
  assert.equal(
    findBrowserExecutable({
      platform: "win32",
      env,
      registeredCommand: "",
      exists: (path) => path === edge,
    }),
    edge,
  );

  const explicit = "D:\\Tools\\chrome.exe";
  assert.equal(
    findBrowserExecutable({
      platform: "win32",
      env,
      browserPath: explicit,
      registeredCommand: "",
      exists: (path) => path === win32.resolve(explicit) || path === chrome,
    }),
    win32.resolve(explicit),
  );
  assert.throws(
    () =>
      findBrowserExecutable({
        platform: "win32",
        env,
        browserPath: "D:\\Missing\\chrome.exe",
        registeredCommand: "",
        exists: () => false,
      }),
    /指定的浏览器可执行文件不存在/,
  );

  const envExplicit = { ...env, DTMAAS_BROWSER_PATH: "D:\\FromEnv\\msedge.exe" };
  assert.equal(
    findBrowserExecutable({
      platform: "win32",
      env: envExplicit,
      registeredCommand: "",
      exists: (path) => path === win32.resolve(envExplicit.DTMAAS_BROWSER_PATH),
    }),
    win32.resolve(envExplicit.DTMAAS_BROWSER_PATH),
  );

  assert.equal(
    findBrowserExecutable({
      platform: "linux",
      env: {},
      exists: (path) => path === "/usr/bin/chromium",
    }),
    "/usr/bin/chromium",
  );
  const macEdge = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
  assert.equal(
    findBrowserExecutable({
      platform: "darwin",
      env: { HOME: "/Users/u" },
      exists: (path) => path === macEdge,
    }),
    macEdge,
  );
  assert.throws(
    () =>
      findBrowserExecutable({
        platform: "linux",
        env: {},
        exists: () => false,
      }),
    /找不到可用的系统 Chromium 浏览器/,
  );
});

test("browserArgs uses a disposable profile, loopback DevTools and edge compatibility flag", () => {
  const profile = "C:\\Temp\\magpie-dtmaas-login-abc";
  const loginUrl = `${CONSOLE_BASE}/console/apiKey`;
  const chromeArgs = browserArgs({ executable: "C:\\Chrome\\chrome.exe", profileDir: profile, loginUrl });
  assert.equal(chromeArgs[0], `--user-data-dir=${profile}`);
  assert.equal(chromeArgs.includes("--remote-debugging-port=0"), true);
  assert.equal(chromeArgs.includes("--remote-debugging-address=127.0.0.1"), true);
  assert.equal(chromeArgs.includes("--edge-skip-compat-layer-relaunch"), false);
  assert.equal(chromeArgs.at(-1), loginUrl);
  assert.equal(chromeArgs.includes("--no-first-run"), true);

  const edgeArgs = browserArgs({ executable: "C:\\Edge\\msedge.exe", profileDir: profile, loginUrl });
  assert.equal(edgeArgs.includes("--edge-skip-compat-layer-relaunch"), true);

  assert.throws(() => browserArgs({ executable: "chrome.exe", profileDir: "", loginUrl }), /profile directory/);
  assert.throws(
    () => browserArgs({ executable: "chrome.exe", profileDir: profile, loginUrl: "--not-a-url" }),
    /http\(s\) login URL/,
  );
});

test("cookieHeaderFromCookies keeps HttpOnly console cookies, filters others and dedupes by name", () => {
  const now = 1_800_000_000_000;
  const cookies = [
    { name: "sid", value: "parent", domain: ".antdigital.com", path: "/", httpOnly: true },
    { name: "sid", value: "specific", domain: "maas.antdigital.com", path: "/", httpOnly: true },
    { name: "sid", value: "api-path", domain: "maas.antdigital.com", path: "/api", httpOnly: true },
    { name: "theme", value: "dark", domain: "maas.antdigital.com", path: "/" },
    { name: "other", value: "x", domain: "example.com", path: "/" },
    { name: "expired", value: "x", domain: "maas.antdigital.com", path: "/", expires: 1 },
    { name: "future", value: "yes", domain: "maas.antdigital.com", path: "/", expires: now / 1000 + 60 },
    { name: "session", value: "abc", domain: "maas.antdigital.com", path: "/", expires: -1 },
    { name: "empty", value: "", domain: "maas.antdigital.com", path: "/" },
    { name: "bad", value: "a\nb", domain: "maas.antdigital.com", path: "/" },
    { name: "bad;name", value: "x", domain: "maas.antdigital.com", path: "/" },
    { name: "dup", value: "short", domain: ".maas.antdigital.com", path: "/" },
    { name: "dup", value: "longpath", domain: ".maas.antdigital.com", path: "/console" },
    null,
    { value: "noname", domain: "maas.antdigital.com", path: "/" },
    { name: "nodomain", value: "x", path: "/" },
  ];
  const header = cookieHeaderFromCookies(cookies, `${CONSOLE_BASE}/console/apiKey`, { now });
  const pairs = header.split("; ");
  const map = new Map(pairs.map((pair) => {
    const index = pair.indexOf("=");
    return [pair.slice(0, index), pair.slice(index + 1)];
  }));
  assert.equal(map.get("sid"), "api-path", "same name prefers the most specific domain and path");
  assert.equal(map.get("dup"), "longpath");
  assert.equal(map.get("theme"), "dark");
  assert.equal(map.get("future"), "yes");
  assert.equal(map.get("session"), "abc");
  assert.equal(map.has("other"), false);
  assert.equal(map.has("expired"), false);
  assert.equal(map.has("empty"), false);
  assert.equal(map.has("bad"), false);
  assert.equal(map.has("nodomain"), false);
  assert.equal(pairs.length, 5);

  assert.equal(
    cookieHeaderFromCookies(
      [{ name: "sid", value: "ip-session", domain: "127.0.0.1", path: "/", httpOnly: true }],
      "http://127.0.0.1:8080/console/apiKey",
    ),
    "sid=ip-session",
  );
  assert.equal(cookieHeaderFromCookies([], CONSOLE_BASE), "");
  assert.equal(cookieHeaderFromCookies(cookies, "not a url"), "");
});

test("beginBrowserHarvest validates harvested cookies and closes the browser on success", async () => {
  const events = [];
  let alive = true;
  const launcher = async (args) => {
    events.push({ launched: args });
    assert.equal(args.consoleBaseURL, CONSOLE_BASE);
    assert.equal(args.loginUrl, undefined, "loginUrl is resolved by launchSystemBrowser");
    return {
      async cookies() {
        if (!alive) return [];
        return [
          { name: "acw_tc", value: "antibot", domain: "maas.antdigital.com", path: "/" },
          { name: "sid", value: "session-cookie-value", domain: "maas.antdigital.com", path: "/", httpOnly: true },
        ];
      },
      isAlive: () => alive,
      async close() {
        events.push({ closed: true });
        alive = false;
      },
    };
  };
  let validateCalls = 0;
  const handle = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 500,
    pollMs: 10,
    validateIntervalMs: 50,
    browserLauncher: launcher,
    validate: async (cookie, options) => {
      validateCalls++;
      assert.equal(cookie, "acw_tc=antibot; sid=session-cookie-value");
      assert.equal(typeof options.timeoutMs, "number");
      assert.ok(options.signal instanceof AbortSignal);
      return { tenantId: "tenant-123", email: "dev@example.com", overview: { totalCredit: 1 } };
    },
  });

  const result = await handle.promise;
  assert.equal(result.tenantId, "tenant-123");
  assert.equal(result.email, "dev@example.com");
  assert.equal(result.cookie, "acw_tc=antibot; sid=session-cookie-value");
  assert.equal(validateCalls, 1);
  assert.equal(events.filter((event) => event.closed).length, 1);
  assert.equal(alive, false);
});

test("beginBrowserHarvest waits for cookies, retries failed validation and tolerates transient cookie errors", async () => {
  let alive = true;
  let cookieCalls = 0;
  const launcher = async () => ({
    async cookies() {
      cookieCalls++;
      if (cookieCalls === 1) throw new Error("DevTools busy");
      if (cookieCalls < 4) return [];
      if (cookieCalls < 6) {
        return [{ name: "not_logged_in", value: "1", domain: "maas.antdigital.com", path: "/" }];
      }
      return [{ name: "sid", value: "session-cookie-value", domain: "maas.antdigital.com", path: "/", httpOnly: true }];
    },
    isAlive: () => alive,
    async close() {
      alive = false;
    },
  });
  const validated = [];
  let closed = 0;
  const handle = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 1500,
    pollMs: 10,
    validateIntervalMs: 1000,
    browserLauncher: launcher,
    validate: async (cookie) => {
      validated.push(cookie);
      if (cookie.includes("not_logged_in")) {
        throw Object.assign(new Error("not logged in yet"), { kind: "console_session" });
      }
      return { tenantId: "tenant-after-retry", email: "" };
    },
  });
  handle.promise.finally(() => {
    closed++;
  });
  const result = await handle.promise;
  assert.equal(result.tenantId, "tenant-after-retry");
  assert.equal(result.cookie, "sid=session-cookie-value");
  assert.deepEqual(validated, ["not_logged_in=1", "sid=session-cookie-value"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.equal(alive, false);
});

test("beginBrowserHarvest times out and closes the browser", async () => {
  let closed = 0;
  const session = {
    async cookies() {
      return [{ name: "acw_tc", value: "only-antibot", domain: "maas.antdigital.com", path: "/" }];
    },
    isAlive: () => true,
    async close() {
      closed++;
    },
  };
  let validateCalls = 0;
  const handle = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 90,
    pollMs: 10,
    validateIntervalMs: 10,
    browserLauncher: async () => session,
    validate: async () => {
      validateCalls++;
      throw Object.assign(new Error("Forbidden"), { kind: "console_session" });
    },
  });
  await assert.rejects(() => handle.promise, /浏览器登录超时：.*秒内未检测到有效的 DTMaaS 登录会话/);
  assert.equal(closed, 1);
  assert.ok(validateCalls >= 1);
});

test("beginBrowserHarvest fails when the browser window closes before sign-in", async () => {
  let alive = true;
  let closed = 0;
  const handle = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 2000,
    pollMs: 10,
    browserLauncher: async () => ({
      async cookies() {
        return [];
      },
      isAlive: () => alive,
      async close() {
        closed++;
      },
    }),
    validate: async () => ({ tenantId: "never" }),
  });
  setTimeout(() => {
    alive = false;
  }, 25);
  await assert.rejects(() => handle.promise, /浏览器登录窗口已关闭，登录未完成/);
  assert.equal(closed, 1);
});

test("beginBrowserHarvest surfaces launcher errors and cancellation as failures and cleans up", async () => {
  const launchFailure = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 200,
    pollMs: 10,
    browserLauncher: async () => {
      throw new Error("找不到可用的系统 Chromium 浏览器");
    },
    validate: async () => ({ tenantId: "never" }),
  });
  await assert.rejects(() => launchFailure.promise, /找不到可用的系统 Chromium 浏览器/);

  let closed = 0;
  const handle = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 5000,
    pollMs: 10,
    browserLauncher: async () => ({
      cookies: async () => [],
      isAlive: () => true,
      async close() {
        closed++;
      },
    }),
    validate: async () => ({ tenantId: "never" }),
  });
  setTimeout(() => handle.cancel(), 15);
  const canceled = await settle(handle.promise);
  assert.equal(canceled.ok, false);
  assert.equal(canceled.error.name, "AbortError");
  assert.equal(closed, 1);

  let externalClosed = 0;
  const controller = new AbortController();
  const withSignal = beginBrowserHarvest({
    consoleBaseURL: CONSOLE_BASE,
    timeoutMs: 5000,
    pollMs: 10,
    signal: controller.signal,
    browserLauncher: async () => ({
      cookies: async () => [],
      isAlive: () => true,
      async close() {
        externalClosed++;
      },
    }),
    validate: async () => ({ tenantId: "never" }),
  });
  setTimeout(() => controller.abort(), 15);
  const aborted = await settle(withSignal.promise);
  assert.equal(aborted.ok, false);
  assert.equal(aborted.error.name, "AbortError");
  assert.equal(externalClosed, 1);
});
