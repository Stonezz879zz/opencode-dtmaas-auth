import test from "node:test";
import assert from "node:assert/strict";

import { ZhipuPlugin } from "../../index.mjs";
import { jsonResponse, jwt, nowSeconds } from "./helpers.mjs";

const API_KEY = "sk-zhipu-test-key-123456";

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

function browserCookie(value, domain = ".bigmodel.cn") {
  return { name: "bigmodel_token_production", value, domain, path: "/", expires: 4_102_444_800 };
}

test("zhipuai browser login method is declared with a manual API key prompt", async () => {
  let launches = 0;
  const plugin = await ZhipuPlugin(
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
  assert.deepEqual(method.prompts.map((prompt) => prompt.key), ["token"]);
  assert.equal(method.prompts[0].type, "password");
  assert.match(method.prompts[0].validate(""), /不能为空/);
  assert.equal(method.prompts[0].validate(API_KEY), undefined);

  const missing = await method.authorize({ token: "   " }, {});
  assert.equal(missing.type, "failed");
  assert.match(missing.error, /不能为空/);
  assert.equal(launches, 0);
});

test("zhipuai browser login launches the console, captures bigmodel_token_production and closes the browser", async () => {
  const hooks = {};
  const launches = [];
  const validToken = jwt({ exp: nowSeconds(3600), user_id: "u-1" });
  const plugin = await ZhipuPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLaunchTimeoutMs: 100,
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom(
          [
            [],
            [{ name: "acw_tc", value: "anon", domain: ".bigmodel.cn", path: "/" }],
            [browserCookie(validToken)],
          ],
          hooks,
        );
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 2000,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ token: API_KEY }, {});
  assert.equal(flow.url, "");
  assert.equal(flow.opened, true);
  assert.equal(flow.method, "auto");
  assert.match(flow.instructions, /智谱开放平台/);
  assert.match(flow.instructions, /bigmodel_token_production/);

  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.key, API_KEY);
  assert.equal(result.metadata.loginMethod, "browser");
  assert.equal(result.metadata.consoleCookie, ["bigmodel_token_production", validToken].join("="));
  assert.equal(result.metadata.browserCookieDomain, "bigmodel.cn");
  assert.equal("apiKey" in result.metadata, false);
  assert.equal(hooks.closed, 1);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].loginUrl, "https://bigmodel.cn/usercenter/proj-mgmt/apikeys");
  assert.match(launches[0].profilePrefix, /^magpie-zhipu-ai-login-/);
  assert.deepEqual(launches[0].envVars, ["ZHIPU_BROWSER_PATH", "ZHIPU_BROWSER", "MAGPIE_BROWSER_PATH"]);
});

test("zhipuai browser login rejects an expired browser login cookie and times out cleanly", async () => {
  const hooks = {};
  const expired = jwt({ exp: nowSeconds(-3600), user_id: "u-old" });
  const plugin = await ZhipuPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLauncher: async () => sessionFrom([[browserCookie(expired)]], hooks),
      browser_poll_ms: 10,
      browser_login_timeout_ms: 120,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ token: API_KEY }, {});
  const result = await flow.callback();
  assert.equal(result.type, "failed");
  assert.match(result.error, /浏览器登录超时/);
  assert.match(result.error, /登录态已过期|智谱开放平台/);
  assert.equal(result.error.includes(API_KEY), false);
  assert.equal(result.error.includes(expired), false);
  assert.equal(hooks.closed, 1);
});

test("zhipuai browser login honours custom login URL and browserPath, and cancellation closes the browser", async () => {
  const hooks = {};
  const launches = [];
  const plugin = await ZhipuPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browser_login_url: "https://console.example.com/apikeys",
      browser_path: "C:\\Custom\\chrome.exe",
      browserLauncher: async (options) => {
        launches.push(options);
        return sessionFrom([[]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ token: API_KEY }, {});
  assert.equal(launches[0].loginUrl, "https://console.example.com/apikeys");
  assert.equal(launches[0].browserPath, "C:\\Custom\\chrome.exe");

  const controller = new AbortController();
  const pending = flow.callback("", { signal: controller.signal });
  setTimeout(() => controller.abort(), 30);
  const result = await pending;
  assert.equal(result.type, "failed");
  assert.match(result.error, /登录已取消/);
  assert.equal(hooks.closed, 1);
});

test("a new zhipuai browser login cancels the previous pending login", async () => {
  const hooks = { closed: 0 };
  let call = 0;
  const validToken = jwt({ exp: nowSeconds(3600) });
  const plugin = await ZhipuPlugin(
    {},
    {
      fetchImpl: async () => jsonResponse({ ok: true }),
      validate_key_on_login: false,
      browserLauncher: async () => {
        call++;
        if (call === 1) return sessionFrom([[]], hooks);
        return sessionFrom([[browserCookie(validToken)]], hooks);
      },
      browser_poll_ms: 10,
      browser_login_timeout_ms: 5000,
    },
  );
  const first = await plugin.auth.methods[1].authorize({ token: API_KEY }, {});
  const firstPending = first.callback();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = await plugin.auth.methods[1].authorize({ token: API_KEY }, {});
  const firstResult = await firstPending;
  assert.equal(firstResult.type, "failed");
  assert.match(firstResult.error, /登录已取消/);
  const secondResult = await second.callback();
  assert.equal(secondResult.type, "success");
  assert.equal(hooks.closed, 2);
});
