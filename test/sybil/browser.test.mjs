import test from "node:test";
import assert from "node:assert/strict";

import { SybilPlugin } from "../../src/vendors/sybil/index.mjs";
import { TEST_KEY, jsonResponse } from "./helpers.mjs";

function sessionFrom(sequences, hooks = {}) {
  let index = 0;
  return {
    async cookies() {
      const current = sequences[Math.min(index, sequences.length - 1)];
      index++;
      return typeof current === "function" ? current() : current;
    },
    isAlive: () => true,
    async close() {
      hooks.closed = (hooks.closed ?? 0) + 1;
    },
  };
}

function sybilCookie(name, value, domain = ".sybil.com") {
  return { name, value, domain, path: "/", expires: 4_102_444_800 };
}

function accountFetch({ accounts = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    calls.push({
      url: target.href,
      path: target.pathname,
      cookie: headers.get("cookie"),
      origin: headers.get("origin"),
      referer: headers.get("referer"),
    });
    if (target.pathname === "/api/account/me") {
      if (!String(headers.get("cookie") || "").includes("sybil_session=session-ok")) {
        return jsonResponse({ error: { message: "Sign in to continue." } }, 401);
      }
      return jsonResponse(
        accounts.shift() ?? { id: "acct-browser-1", email: "browser@example.com", credits: "6000000000", unbilled: true },
      );
    }
    return jsonResponse({ ok: true });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("sybil browser login method requires a local API key before launching", async () => {
  let launches = 0;
  const plugin = await SybilPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLauncher: async () => {
        launches++;
        return sessionFrom([[]]);
      },
    },
  );
  assert.equal(plugin.auth.methods.length, 2);
  const method = plugin.auth.methods[1];
  assert.equal(method.type, "oauth");
  assert.match(method.label, /浏览器登录.*Cookie.*手动 API Key/);
  assert.deepEqual(method.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(method.prompts[0].type, "password");
  assert.equal(method.prompts[0].validate(TEST_KEY), undefined);
  assert.match(method.prompts[0].validate(""), /不能为空/);

  const missing = await method.authorize({ apiKey: "   " }, {});
  assert.equal(missing.type, "failed");
  assert.match(missing.error, /不能为空/);
  assert.equal(launches, 0);

  const invalid = await method.authorize({ apiKey: "sybil two words" }, {});
  assert.equal(invalid.type, "failed");
  assert.match(invalid.error, /单行|空格/);
  assert.equal(launches, 0);
});

test("sybil browser login captures the Hub session cookie, validates /api/account/me and closes the browser", async () => {
  const hooks = {};
  const launches = [];
  const fetchImpl = accountFetch();
  const plugin = await SybilPlugin(
    {},
    {
      fetchImpl,
      validate_key_on_login: false,
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom(
          [
            [],
            [sybilCookie("acw_tc", "anon")],
            [sybilCookie("acw_tc", "anon"), sybilCookie("sybil_session", "session-ok")],
          ],
          hooks,
        );
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 2000,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  assert.equal(flow.url, "");
  assert.equal(flow.opened, true);
  assert.equal(flow.method, "auto");
  assert.match(flow.instructions, /Sybil/);
  assert.match(flow.instructions, /API Key/);

  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.key, TEST_KEY);
  assert.equal(result.metadata.loginMethod, "browser");
  assert.equal(result.metadata.browserCookieDomain, "sybil.com");
  assert.equal(result.metadata.consoleOrigin, "https://sybil.com");
  assert.equal(result.metadata.accountId, "acct-browser-1");
  assert.equal(result.metadata.accountEmail, "browser@example.com");
  assert.match(result.metadata.consoleCookie, /sybil_session=session-ok/);
  assert.equal(hooks.closed, 1);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].loginUrl, "https://sybil.com/keys");
  assert.match(launches[0].profilePrefix, /^magpie-sybil-login-/);
  assert.deepEqual(launches[0].envVars, ["SYBIL_BROWSER_PATH", "SYBIL_BROWSER", "MAGPIE_BROWSER_PATH"]);

  const meCalls = fetchImpl.calls.filter((call) => call.path === "/api/account/me");
  const meCall = meCalls.find((call) => /sybil_session=session-ok/.test(call.cookie));
  assert.ok(meCall);
  assert.equal(meCall.origin, "https://sybil.com");
  assert.equal(meCall.referer, "https://sybil.com/keys");
  assert.ok(meCalls.some((call) => /acw_tc=anon/.test(call.cookie)));
});

test("sybil browser login waits for a Hub session cookie and times out cleanly with anonymous cookies", async () => {
  const hooks = {};
  const fetchImpl = accountFetch();
  const plugin = await SybilPlugin(
    {},
    {
      fetchImpl,
      validate_key_on_login: false,
      browserLauncher: async () =>
        sessionFrom([[sybilCookie("acw_tc", "anon"), sybilCookie("sybil_anon", "guest")]], hooks),
      browser_poll_ms: 10,
      browser_login_timeout_ms: 120,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  const result = await flow.callback();
  assert.equal(result.type, "failed");
  assert.match(result.error, /浏览器登录超时/);
  assert.match(result.error, /Sybil/);
  assert.equal(result.error.includes(TEST_KEY), false);
  assert.equal(hooks.closed, 1);
  assert.ok(fetchImpl.calls.some((call) => call.path === "/api/account/me"));
});

test("sybil browser login honours browser overrides and closes the browser on cancellation", async () => {
  const hooks = {};
  const launches = [];
  const fetchImpl = accountFetch();
  const plugin = await SybilPlugin(
    {},
    {
      validate_key_on_login: false,
      fetchImpl,
      browser_login_url: "http://127.0.0.1:8787/keys",
      browser_path: "C:\\Custom\\chrome.exe",
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom([[sybilCookie("sybil_session", "session-ok", "127.0.0.1")]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  assert.equal(launches[0].loginUrl, "http://127.0.0.1:8787/keys");
  assert.equal(launches[0].browserPath, "C:\\Custom\\chrome.exe");
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.metadata.browserCookieDomain, "127.0.0.1");
  assert.equal(result.metadata.consoleOrigin, "http://127.0.0.1:8787");
  assert.match(result.metadata.consoleCookie, /sybil_session=session-ok/);
  assert.equal(fetchImpl.calls[0].origin, "http://127.0.0.1:8787");
  assert.equal(hooks.closed, 1);

  const cancelHooks = {};
  const cancelPlugin = await SybilPlugin(
    {},
    {
      validate_key_on_login: false,
      fetchImpl,
      browserLauncher: async () => sessionFrom([[]], cancelHooks),
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const pendingFlow = await cancelPlugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  const controller = new AbortController();
  const pending = pendingFlow.callback("", { signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  const canceled = await pending;
  assert.equal(canceled.type, "failed");
  assert.match(canceled.error, /登录已取消/);
  assert.equal(cancelHooks.closed, 1);
});

test("a new sybil browser login cancels the previous pending login", async () => {
  const hooks = { closed: 0 };
  let call = 0;
  const fetchImpl = accountFetch();
  const plugin = await SybilPlugin(
    {},
    {
      validate_key_on_login: false,
      fetchImpl,
      browserLauncher: async () => {
        call++;
        if (call === 1) return sessionFrom([[]], hooks);
        return sessionFrom([[sybilCookie("sybil_session", "session-ok")]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const first = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  const firstPending = first.callback();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = await plugin.auth.methods[1].authorize({ apiKey: TEST_KEY }, {});
  const firstResult = await firstPending;
  assert.equal(firstResult.type, "failed");
  assert.match(firstResult.error, /登录已取消/);
  const secondResult = await second.callback();
  assert.equal(secondResult.type, "success");
  assert.equal(hooks.closed, 2);
});
