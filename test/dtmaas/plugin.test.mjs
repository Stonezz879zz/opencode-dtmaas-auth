import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import DtmaasDefault, { DtmaasPlugin, TokenhubPlugin, ZhipuPlugin, ZhipuQingyanPlugin, BailianPlugin, _internal } from "../../index.mjs";
import * as opencode from "../../opencode.mjs";
import opencode2, * as opencode2Module from "../../opencode2.mjs";
import { DtmaasPlugin as DirectPlugin } from "../../src/vendors/dtmaas/index.mjs";
import {
  API_BASE,
  BROWSER_COOKIE,
  BROWSER_COOKIE_HEADER,
  CONSOLE_BASE,
  TEST_KEY,
  fakeBrowserLauncher,
  jsonResponse,
  makeLoader,
  makePlugin,
  modelItem,
  textResponse,
} from "./helpers.mjs";
import {
  collectRawOptions,
  modelEndpoints,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
} from "../../src/vendors/dtmaas/config.mjs";
import { AUTH_OPTION_SPECS, DEFAULT_OPTIONS, ICON, ID, NPM } from "../../src/vendors/dtmaas/constants.mjs";

function browserLoginFetch({ tenantId = "tenant-browser", tokens = () => [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    calls.push({
      url: target.href,
      path: target.pathname,
      search: target.search,
      headers,
      method: init.method || "GET",
    });
    if (target.pathname === "/onexapi/common/spi/userInfo") {
      if (!String(headers.get("cookie") || "").includes("sid=console-session")) {
        return jsonResponse({ success: false, errorCode: 10002, errorMsg: "Forbidden" }, 403);
      }
      return jsonResponse({ success: true, data: { tenantId, email: "browser@example.com" } });
    }
    if (target.pathname === `/api/v1/tenants/${tenantId}/credit/plan/overview`) {
      return jsonResponse({ success: true, data: { totalCredit: 100, totalRemainingCredit: 80 } });
    }
    if (target.pathname === `/api/v1/user-tokens/${tenantId}`) {
      const tokenType = target.searchParams.get("tokenType");
      const list = typeof tokens === "function" ? tokens(tokenType) : tokens;
      return jsonResponse({ success: true, data: { list, count: list.length } });
    }
    if (target.pathname === "/v1/models") {
      const auth = headers.get("authorization");
      if (auth !== "Bearer sk-auto-browser-key" && auth !== "Bearer sk-user-key") {
        return jsonResponse({ error: { message: "Invalid API key", code: "invalid_api_key" } }, 401);
      }
      return jsonResponse({ data: [modelItem("browser-model")], has_more: false });
    }
    if (target.pathname === "/compatible-mode/v1/models") {
      return jsonResponse({ object: "list", data: [modelItem("browser-model")] });
    }
    throw new Error(`unexpected login request ${target.href}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function packageJson() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
}

test("package exports Magpie/OpenCode 1.x and 2.x entry points correctly", async () => {
  assert.equal(typeof DtmaasPlugin, "function");
  assert.equal(DtmaasDefault, DtmaasPlugin);
  assert.equal(DirectPlugin, DtmaasPlugin);
  assert.deepEqual(Object.keys(opencode).sort(), ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"]);
  assert.equal("default" in opencode, false);
  assert.equal(typeof TokenhubPlugin, "function");
  assert.equal(typeof ZhipuPlugin, "function");
  assert.equal(typeof ZhipuQingyanPlugin, "function");
  assert.equal(typeof BailianPlugin, "function");
  assert.equal(typeof opencode2, "object");
  assert.equal(typeof opencode2.id, "string");
  assert.equal(typeof opencode2.setup, "function");
  assert.equal(opencode2Module.default, opencode2);
});

test("package.json follows the community plugin layout and metadata limits", () => {
  const pkg = packageJson();
  assert.equal(pkg.name, "opencode-llm-providers");
  assert.equal(pkg.version, "0.10.3");
  assert.match(pkg.description, /大模型插件提供商/);
  assert.match(pkg.description, /TokenHub/);
  assert.match(pkg.magpie.summary.zh, /TokenHub/);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "SEE LICENSE IN LICENSE");
  assert.equal(pkg.main, "./opencode.mjs");
  assert.equal(pkg.exports["."], "./opencode2.mjs");
  for (const required of ["index.mjs", "opencode.mjs", "opencode2.mjs", "src/", "docs/", "README.md", "LICENSE"]) {
    assert.equal(pkg.files.includes(required), true, `files should include ${required}`);
  }
  for (const keyword of ["opencode", "opencode-plugin", "magpie", "magpie-plugin", "dtmaas", "tokenhub"]) {
    assert.equal(pkg.keywords.includes(keyword), true, `keywords should include ${keyword}`);
  }
  assert.equal(pkg.repository.url, "https://github.com/Stonezz879zz/opencode-dtmaas-auth.git");
  assert.equal(pkg.homepage, "https://github.com/Stonezz879zz/opencode-dtmaas-auth#readme");
  assert.equal(pkg.publishConfig.registry, "https://registry.npmjs.org/");
  assert.equal(pkg.magpie.name, "大模型插件提供商");
  assert.equal(pkg.magpie.maxConcurrency, 4);
  assert.equal(Buffer.byteLength(pkg.magpie.name, "utf8") <= 80, true);
  for (const language of ["zh", "en"]) {
    assert.equal(Buffer.byteLength(pkg.magpie.summary[language], "utf8") <= 300, true);
    assert.equal(pkg.magpie.summary[language].includes("\n"), false);
  }
  assert.match(pkg.magpie.icon, /^data:image\/svg\+xml;base64,/);
  assert.equal(Buffer.byteLength(pkg.magpie.icon) <= 1024 * 1024, true);
  assert.deepEqual(pkg.magpie.options, {
    include_free_tag: true,
    use_public_catalog: true,
    include_non_chat: false,
    use_control_plane_models: true,
    show_usage_stats: true,
    include_pre_offline: true,
    use_live_models: true,
    auto_delete_conversations: true,
    seed_usage: true,
  });
});

test("config declares dtmaas with a dynamic model catalog and preserves user config", async () => {
  const plugin = await makePlugin();
  const cfg = { provider: {} };
  await plugin.config(cfg);

  const provider = cfg.provider[ID];
  assert.equal(ID, "dtmaas");
  assert.equal(provider.name, "蚂蚁数科DTMaaS");
  assert.equal(provider.npm, NPM);
  assert.equal(provider.npm, "@ai-sdk/openai-compatible");
  assert.equal(provider.api, API_BASE);
  assert.equal(provider.website, "https://maas.antdigital.com/");
  assert.equal(provider.keysUrl, "https://maas.antdigital.com/console/apiKey");
  assert.deepEqual(provider.models, {});

  const mine = { name: "我的 DTMaaS", models: { custom: { name: "custom" } } };
  const kept = { provider: { [ID]: mine } };
  await plugin.config(kept);
  assert.equal(kept.provider[ID], mine);
});

test("config accepts a custom https baseURL and rejects insecure non-loopback URLs", async () => {
  const plugin = await makePlugin(undefined, { baseURL: "https://proxy.example.com/openai/v1/" });
  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].api, "https://proxy.example.com/openai/v1");

  const loopback = normalizeBaseURL("http://127.0.0.1:8787/v1/");
  assert.equal(loopback, "http://127.0.0.1:8787/v1");
  assert.equal(normalizeBaseURL("http://localhost:8787/v1"), "http://localhost:8787/v1");
  assert.equal(normalizeBaseURL("https://maas-api.antdigital.com/v1/?x=1#frag"), API_BASE);

  assert.throws(() => normalizeBaseURL("http://maas-api.antdigital.com/v1"), /必须使用 https/);
  assert.throws(() => normalizeBaseURL("ftp://maas-api.antdigital.com/v1"), /必须使用 https/);
  assert.throws(() => normalizeBaseURL("https://user:pass@maas-api.antdigital.com/v1"), /不能包含账号或密码/);
  assert.throws(() => normalizeBaseURL("not a url"), /不是有效的 URL/);
  assert.equal(normalizeBaseURL("", "API", API_BASE), API_BASE);
  assert.equal(normalizeBaseURL("", "API", ""), API_BASE);
});

test("auth hook declares browser login methods and the key-only fallback", async () => {
  const plugin = await makePlugin();
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.icon, ICON);
  assert.equal(plugin.auth.maxConcurrency, 4);
  assert.equal(plugin.auth.keysUrl, "https://maas.antdigital.com/console/apiKey");
  assert.match(plugin.auth.icon, /^data:image\/svg\+xml;base64,/);
  assert.deepEqual(plugin.auth.options, AUTH_OPTION_SPECS);
  assert.deepEqual(_internal.AUTH_OPTION_SPECS, AUTH_OPTION_SPECS);
  assert.equal(plugin.provider.id, ID);

  for (const option of plugin.auth.options) {
    assert.match(option.key, /^[a-z0-9_-]{1,40}$/);
    assert.equal(typeof option.label, "string");
    assert.equal(option.label.length <= 60, true);
    assert.equal(typeof option.description, "string");
    assert.equal(typeof option.default, "boolean");
    assert.equal(option.placement, "top");
  }

  assert.equal(plugin.auth.methods.length, 3);
  const [browserAuto, browserWithKey, keyOnly] = plugin.auth.methods;

  assert.equal(browserAuto.type, "oauth");
  assert.match(browserAuto.label, /浏览器登录.*Cookie.*API Key/);
  assert.equal("prompts" in browserAuto, false);
  assert.equal(typeof browserAuto.authorize, "function");

  assert.equal(browserWithKey.type, "oauth");
  assert.match(browserWithKey.label, /API Key \+ 浏览器登录/);
  assert.deepEqual(browserWithKey.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(browserWithKey.prompts[0].type, "password");
  assert.equal(typeof browserWithKey.authorize, "function");

  assert.equal(keyOnly.type, "api");
  assert.equal(keyOnly.label, "DTMaaS API Key（仅模型与推理）");
  assert.deepEqual(keyOnly.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(keyOnly.prompts[0].type, "password");
});

test("API-key-only sign-in validates and trims keys without making network calls", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({});
  });
  const method = plugin.auth.methods[2];
  const prompt = method.prompts[0];

  assert.equal(prompt.validate("sk-test-key"), undefined);
  assert.match(prompt.validate(""), /不能为空/);
  assert.match(prompt.validate("sk two words"), /单行|空格/);

  assert.deepEqual(await method.authorize({ apiKey: "  sk-test-key  " }), {
    type: "success",
    key: "sk-test-key",
    metadata: {},
  });
  assert.deepEqual(await method.authorize({ key: "sk-alias-key" }), {
    type: "success",
    key: "sk-alias-key",
    metadata: {},
  });
  assert.deepEqual(await method.authorize({ token: "sk-token-key" }), {
    type: "success",
    key: "sk-token-key",
    metadata: {},
  });
  assert.equal((await method.authorize("sk-string-key")).key, "sk-string-key");
  assert.equal((await method.authorize({ apiKey: "   " })).type, "failed");
  assert.equal((await method.authorize({ apiKey: "sk-a\nsk-b" })).type, "failed");
  assert.equal((await method.authorize({})).type, "failed");
  assert.equal(calls, 0);
});

test("zero-input browser login captures the session Cookie and auto-discovers a verified API key", async () => {
  const launcher = fakeBrowserLauncher();
  const fetchImpl = browserLoginFetch({
    tokens: (tokenType) =>
      tokenType === "BY_CREDIT"
        ? [
            {
              tokenId: "tok-browser",
              tokenName: "Browser Plan Key",
              tokenValue: "sk-auto-browser-key",
              tokenType: "BY_CREDIT",
              status: 1,
              isDefault: true,
              userEnable: "ENABLED",
              systemEnable: "ENABLED",
            },
          ]
        : [],
  });
  const plugin = await makePlugin(fetchImpl, { browserLauncher: launcher });
  const flow = await plugin.auth.methods[0].authorize(undefined, {});

  assert.equal(flow.url, "");
  assert.equal(flow.opened, true, "the plugin already launched the browser");
  assert.equal(flow.method, "auto");
  assert.match(flow.instructions, /系统浏览器/);
  assert.equal(typeof flow.callback, "function");

  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.key, "sk-auto-browser-key");
  assert.equal(result.accountId, "tenant-browser");
  assert.deepEqual(result.metadata, {
    tenantId: "tenant-browser",
    consoleCookie: BROWSER_COOKIE_HEADER,
    email: "browser@example.com",
    loginMethod: "browser",
    apiKeyId: "tok-browser",
    apiKeyName: "Browser Plan Key",
    apiKeyType: "BY_CREDIT",
  });

  assert.equal(launcher.state.launches.length, 1);
  assert.equal(launcher.state.launches[0].consoleBaseURL, CONSOLE_BASE);
  assert.equal(launcher.state.closes, 1, "browser session must be closed after capture");
  assert.equal(launcher.state.alive, false);

  const userInfo = fetchImpl.calls.find((call) => call.path === "/onexapi/common/spi/userInfo");
  const overview = fetchImpl.calls.find((call) => call.path.endsWith("/credit/plan/overview"));
  const tokenList = fetchImpl.calls.find((call) => call.path === "/api/v1/user-tokens/tenant-browser");
  const modelCheck = fetchImpl.calls.find((call) => call.path === "/v1/models");
  for (const call of [userInfo, overview, tokenList]) {
    assert.equal(call.headers.get("cookie"), BROWSER_COOKIE_HEADER);
  }
  assert.equal(tokenList.search.includes("tokenType=BY_CREDIT"), true);
  assert.equal(modelCheck.headers.get("authorization"), "Bearer sk-auto-browser-key");
  assert.equal(
    fetchImpl.calls.some((call) => call.search.includes("tokenType=BY_AMOUNT")),
    false,
    "BY_AMOUNT is only read when no verified BY_CREDIT key is found",
  );
});

test("API Key + browser login uses the entered key and only harvests the console Cookie", async () => {
  const launcher = fakeBrowserLauncher();
  const fetchImpl = browserLoginFetch({
    tokens: () => {
      throw new Error("console token list must not be called when the user supplied a key");
    },
  });
  const plugin = await makePlugin(fetchImpl, { browserLauncher: launcher });
  const method = plugin.auth.methods[1];

  await assert.rejects(() => method.authorize({ apiKey: "   " }, {}), /API Key 不能为空/);
  assert.equal(launcher.state.launches.length, 0, "invalid input must not launch the browser");

  const flow = await method.authorize({ apiKey: "  sk-user-key  " }, {});
  assert.equal(flow.opened, true);
  assert.match(flow.instructions, /系统浏览器/);
  const result = await flow.callback();

  assert.equal(result.type, "success");
  assert.equal(result.key, "sk-user-key");
  assert.equal(result.accountId, "tenant-browser");
  assert.deepEqual(result.metadata, {
    tenantId: "tenant-browser",
    consoleCookie: BROWSER_COOKIE_HEADER,
    email: "browser@example.com",
    loginMethod: "browser",
  });
  assert.equal(launcher.state.closes, 1);
  assert.equal(fetchImpl.calls.some((call) => call.path.startsWith("/api/v1/user-tokens/")), false);
  assert.equal(fetchImpl.calls.some((call) => call.path === "/v1/models"), false);
});

test("zero-input browser login fails with guidance when no console API key can be discovered", async () => {
  const launcher = fakeBrowserLauncher();
  const fetchImpl = browserLoginFetch({ tokens: () => [] });
  const plugin = await makePlugin(fetchImpl, { browserLauncher: launcher });

  const flow = await plugin.auth.methods[0].authorize();
  const result = await flow.callback();

  assert.equal(result.type, "failed");
  assert.match(result.error, /没能自动获取可用的 DTMaaS API Key/);
  assert.match(result.error, /API Key \+ 浏览器登录/);
  assert.equal(result.error.includes(BROWSER_COOKIE_HEADER), false);
  assert.equal(launcher.state.closes, 1);
});

test("browser login reports launcher errors and cancellation as failed results and closes the window", async () => {
  const noBrowser = await makePlugin(async () => jsonResponse({}), {
    browserLauncher: async () => {
      throw new Error("找不到可用的系统 Chromium 浏览器");
    },
  });
  const failedFlow = await noBrowser.auth.methods[0].authorize();
  const failed = await failedFlow.callback();
  assert.equal(failed.type, "failed");
  assert.match(failed.error, /找不到可用的系统 Chromium 浏览器/);

  let closes = 0;
  const waiting = await makePlugin(async () => jsonResponse({}), {
    browserLauncher: async () => ({
      cookies: async () => [],
      isAlive: () => true,
      async close() {
        closes++;
      },
    }),
  });
  const flow = await waiting.auth.methods[0].authorize();
  const controller = new AbortController();
  const pending = flow.callback("", { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  const canceled = await pending;
  assert.equal(canceled.type, "failed");
  assert.match(canceled.error, /登录已取消/);
  assert.equal(closes, 1);
});

test("a new browser login attempt cancels the previous pending session", async () => {
  let launches = 0;
  const closed = [];
  const launcher = async () => {
    launches++;
    const n = launches;
    let alive = true;
    return {
      async cookies() {
        return n === 1 ? [] : [BROWSER_COOKIE];
      },
      isAlive: () => alive,
      async close() {
        alive = false;
        closed.push(n);
      },
    };
  };
  const fetchImpl = browserLoginFetch({
    tokens: (tokenType) =>
      tokenType === "BY_CREDIT"
        ? [
            {
              tokenId: "tok-browser",
              tokenName: "Browser Plan Key",
              tokenValue: "sk-auto-browser-key",
              tokenType: "BY_CREDIT",
              status: 1,
              isDefault: true,
            },
          ]
        : [],
  });
  const plugin = await makePlugin(fetchImpl, { browserLauncher: launcher });

  const firstFlow = await plugin.auth.methods[0].authorize();
  const firstPending = firstFlow.callback();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const secondFlow = await plugin.auth.methods[0].authorize();
  const secondResult = await secondFlow.callback();
  const firstResult = await firstPending;

  assert.equal(secondResult.type, "success");
  assert.equal(secondResult.key, "sk-auto-browser-key");
  assert.equal(firstResult.type, "failed");
  assert.match(firstResult.error, /登录已取消/);
  assert.equal(launches, 2);
  assert.deepEqual(closed, [1, 2]);
});

test("options are read at call time from Magpie's option readers and the second argument", async () => {
  // collectRawOptions precedence: defaults < magpie options < magpie.option switches < explicit options
  const raw = collectRawOptions(
    {
      magpie: {
        options: (id) => (id === ID ? { include_free_tag: false, timeout_ms: "25000" } : {}),
        option: (id, key) => (id === ID && key === "use_public_catalog" ? false : undefined),
      },
    },
    { timeoutMs: 31000, base_url: "https://proxy.example.com/v1/" },
  );
  const options = normalizeOptions(raw);
  assert.deepEqual(options, {
    baseURL: "https://proxy.example.com/v1",
    consoleBaseURL: "https://maas.antdigital.com",
    timeoutMs: 31000,
    includeFreeTag: false,
    usePublicCatalog: false,
    includeNonChat: false,
    browserPath: "",
    browserLoginTimeoutMs: 300000,
    browserPollMs: 1000,
  });
  assert.equal(raw.include_free_tag, false);
  assert.equal(raw.use_public_catalog, false);

  assert.equal(normalizeOptions({ timeout_ms: 1 }).timeoutMs, 1000);
  assert.equal(normalizeOptions({ timeoutMs: 999999 }).timeoutMs, 120000);
  assert.equal(normalizeOptions({ timeoutMs: "oops" }).timeoutMs, DEFAULT_OPTIONS.timeoutMs);
  assert.equal(normalizeOptions({ includeFreeTag: "false" }).includeFreeTag, true, "non-boolean values keep the default");
  assert.equal(normalizeOptions({ browser_path: "  D:////Browsers////chrome.exe  " }).browserPath, "D:////Browsers////chrome.exe");
  assert.equal(normalizeOptions({ browser_login_timeout_ms: 1 }).browserLoginTimeoutMs, 30000);
  assert.equal(normalizeOptions({ browserLoginTimeoutMs: 10_000_000 }).browserLoginTimeoutMs, 900000);
  assert.equal(normalizeOptions({ browser_poll_ms: 1 }).browserPollMs, 250);
  assert.equal(normalizeOptions({ browserPollMs: 99_999 }).browserPollMs, 10000);

  // The loader gets the current option value, and fetch re-reads it on every call.
  let live = { base_url: "https://proxy-a.example.com/v1" };
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), method: init.method });
    return jsonResponse({ ok: true });
  };
  const plugin = await DtmaasPlugin(
    { magpie: { options: (id) => (id === ID ? live : {}) } },
    { fetchImpl },
  );
  const loader = await plugin.auth.loader(async () => ({ type: "api", key: TEST_KEY }));
  assert.equal(loader.baseURL, "https://proxy-a.example.com/v1");
  assert.equal(loader.apiKey, TEST_KEY);
  assert.equal(typeof loader.fetch, "function");

  live = { base_url: "https://proxy-b.example.com/v1" };
  const response = await loader.fetch("https://proxy-a.example.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.equal(response.status, 200);
  assert.equal(seen[0].url, "https://proxy-b.example.com/v1/chat/completions");
});

test("resolveOptions supports object options on input.magpie.options and option() objects", () => {
  assert.deepEqual(resolveOptions({}, { includeFreeTag: false, include_non_chat: true }), {
    ...DEFAULT_OPTIONS,
    includeFreeTag: false,
    includeNonChat: true,
  });
  assert.equal(
    resolveOptions({ magpie: { options: { baseURL: "https://proxy.example.com/v1" } } }).baseURL,
    "https://proxy.example.com/v1",
  );
  assert.equal(
    resolveOptions({ magpie: { option: { baseURL: "https://proxy-option.example.com/v1" } } }).baseURL,
    "https://proxy-option.example.com/v1",
  );
});

test("loader returns nothing without a signed-in account and respects metadata.baseURL", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {});
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "   " })), {});

  const fromMethods = await plugin.auth.loader(async () => ({
    type: "api",
    methods: [{ key: "sk-from-methods" }],
  }));
  assert.equal(fromMethods.apiKey, "sk-from-methods");
  assert.equal(fromMethods.baseURL, API_BASE);

  const metadataLoader = await plugin.auth.loader(async () => ({
    type: "api",
    key: TEST_KEY,
    metadata: { baseURL: "https://metadata-proxy.example.com/v1/" },
  }));
  assert.equal(metadataLoader.baseURL, "https://metadata-proxy.example.com/v1");
});

test("model endpoints derive rich primary and OpenAI-compatible fallback URLs", () => {
  assert.deepEqual(modelEndpoints(API_BASE), [
    { kind: "anthropic", url: `${API_BASE}/models`, paginated: true },
    { kind: "openai", url: "https://maas-api.antdigital.com/compatible-mode/v1/models" },
  ]);
  assert.deepEqual(modelEndpoints("https://maas-api.antdigital.com/compatible-mode/v1"), [
    { kind: "openai", url: "https://maas-api.antdigital.com/compatible-mode/v1/models" },
    { kind: "anthropic", url: "https://maas-api.antdigital.com/v1/models", paginated: true },
  ]);
  assert.deepEqual(modelEndpoints("https://proxy.example.com/openai/v1"), [
    { kind: "anthropic", url: "https://proxy.example.com/openai/v1/models", paginated: true },
    { kind: "openai", url: "https://proxy.example.com/openai/compatible-mode/v1/models" },
  ]);
});

test("makeLoader switches keys between requests and loader.fetch exists", async () => {
  const seen = [];
  const { loader, setAuth } = await makeLoader(async (url, init) => {
    seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
    return jsonResponse({ ok: true });
  });
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  setAuth({ type: "api", key: "sk-second-key" });
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "qwen4-max", messages: [] }),
  });
  assert.deepEqual(seen, [
    { url: `${API_BASE}/chat/completions`, auth: `Bearer ${TEST_KEY}` },
    { url: `${API_BASE}/chat/completions`, auth: "Bearer sk-second-key" },
  ]);
});

test("a failed fetch implementation is rejected at plugin creation", async () => {
  const original = globalThis.fetch;
  try {
    // DtmaasPlugin falls back to globalThis.fetch only when no explicit fetchImpl is given;
    // an explicit non-function is ignored, so verify the error path with globalThis.fetch removed.
    Object.defineProperty(globalThis, "fetch", { value: undefined, configurable: true, writable: true });
    await assert.rejects(() => DtmaasPlugin({}, {}), /needs a fetch implementation/);
  } finally {
    Object.defineProperty(globalThis, "fetch", { value: original, configurable: true, writable: true });
  }
});
