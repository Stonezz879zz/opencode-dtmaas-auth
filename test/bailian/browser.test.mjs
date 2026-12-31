import test from "node:test";
import assert from "node:assert/strict";

import { BailianPlugin } from "../../index.mjs";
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

function aliyunCookie(name, value, domain = ".aliyun.com") {
  return { name, value, domain, path: "/", expires: 4_102_444_800 };
}

test("bailian browser login method is declared and requires a local API key before launching", async () => {
  let launches = 0;
  const plugin = await BailianPlugin(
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
  assert.equal(plugin.auth.methods.length, 3);
  const method = plugin.auth.methods[2];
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

  const invalid = await method.authorize({ apiKey: "sk-two words" }, {});
  assert.equal(invalid.type, "failed");
  assert.match(invalid.error, /单行|空格/);
  assert.equal(launches, 0);
});

test("bailian browser login launches the console, captures login_aliyunid_ticket and closes the browser", async () => {
  const hooks = {};
  const launches = [];
  const plugin = await BailianPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom(
          [
            [],
            [aliyunCookie("acw_tc", "anon")],
            [aliyunCookie("login_aliyunid_ticket", "mock-ticket-1"), aliyunCookie("sec_token", "mock-sec")],
          ],
          hooks,
        );
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 2000,
    },
  );
  const flow = await plugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  assert.equal(flow.url, "");
  assert.equal(flow.opened, true);
  assert.equal(flow.method, "auto");
  assert.match(flow.instructions, /阿里云百炼控制台/);
  assert.match(flow.instructions, /API Key/);

  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.key, TEST_KEY);
  assert.equal(result.metadata.loginMethod, "browser");
  assert.equal(result.metadata.apiKeyType, "api_key");
  assert.equal(result.metadata.site, "cn");
  assert.equal(result.metadata.region, "beijing");
  assert.equal(result.metadata.browserCookieDomain, "bailian.console.aliyun.com");
  assert.match(result.metadata.consoleCookie, /login_aliyunid_ticket=mock-ticket-1/);
  assert.match(result.metadata.consoleCookie, /sec_token=mock-sec/);
  assert.equal(hooks.closed, 1);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].loginUrl, "https://bailian.console.aliyun.com");
  assert.match(launches[0].profilePrefix, /^magpie-bailian-login-/);
  assert.deepEqual(launches[0].envVars, ["BAILIAN_BROWSER_PATH", "BAILIAN_BROWSER", "MAGPIE_BROWSER_PATH"]);
});

test("bailian browser login waits for an Aliyun login cookie and times out cleanly with anonymous cookies", async () => {
  const hooks = {};
  const plugin = await BailianPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLauncher: async () =>
        sessionFrom([[aliyunCookie("acw_tc", "anon"), aliyunCookie("aliyun_lang", "zh")]], hooks),
      browser_poll_ms: 10,
      browser_login_timeout_ms: 120,
    },
  );
  const flow = await plugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  const result = await flow.callback();
  assert.equal(result.type, "failed");
  assert.match(result.error, /浏览器登录超时/);
  assert.match(result.error, /阿里云百炼控制台/);
  assert.equal(result.error.includes(TEST_KEY), false);
  assert.equal(hooks.closed, 1);
});

test("bailian browser login uses the intl console, honours overrides and closes the browser on cancellation", async () => {
  const hooks = {};
  const launches = [];
  const intlPlugin = await BailianPlugin(
    {},
    {
      site: "intl",
      region: "singapore",
      validate_key_on_login: false,
      fetchImpl: async () => jsonResponse({ ok: true }),
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom([[]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const intlFlow = await intlPlugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  assert.equal(launches[0].loginUrl, "https://modelstudio.console.alibabacloud.com");
  const controller = new AbortController();
  const pending = intlFlow.callback("", { signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  const canceled = await pending;
  assert.equal(canceled.type, "failed");
  assert.match(canceled.error, /登录已取消/);
  assert.equal(hooks.closed, 1);

  const customLaunches = [];
  const customPlugin = await BailianPlugin(
    {},
    {
      validate_key_on_login: false,
      fetchImpl: async () => jsonResponse({ ok: true }),
      browser_login_url: "http://127.0.0.1:8787/console",
      browser_path: "C:\\Custom\\chrome.exe",
      browserLauncher: async (options) => {
        customLaunches.push(options);
        return sessionFrom(
          [[aliyunCookie("login_aliyunid_ticket", "local-ticket", "127.0.0.1")]],
          hooks,
        );
      },
      browser_poll_ms: 10,
    },
  );
  const customFlow = await customPlugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  assert.equal(customLaunches[0].loginUrl, "http://127.0.0.1:8787/console");
  assert.equal(customLaunches[0].browserPath, "C:\\Custom\\chrome.exe");
  const customResult = await customFlow.callback();
  assert.equal(customResult.type, "success");
  assert.match(customResult.metadata.consoleCookie, /login_aliyunid_ticket=local-ticket/);
  assert.equal(hooks.closed, 2);
});

test("a new bailian browser login cancels the previous pending login", async () => {
  const hooks = { closed: 0 };
  let call = 0;
  const plugin = await BailianPlugin(
    {},
    {
      validate_key_on_login: false,
      fetchImpl: async () => jsonResponse({ ok: true }),
      browserLauncher: async () => {
        call++;
        if (call === 1) return sessionFrom([[]], hooks);
        return sessionFrom([[aliyunCookie("login_aliyunid_ticket", "second-ticket")]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const first = await plugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  const firstPending = first.callback();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = await plugin.auth.methods[2].authorize({ apiKey: TEST_KEY }, {});
  const firstResult = await firstPending;
  assert.equal(firstResult.type, "failed");
  assert.match(firstResult.error, /登录已取消/);
  const secondResult = await second.callback();
  assert.equal(secondResult.type, "success");
  assert.equal(hooks.closed, 2);
});
