import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import opencode2, * as opencode2Module from "../../opencode2.mjs";
import * as opencode from "../../opencode.mjs";
import RootDefault, {
  DtmaasPlugin,
  TokenhubPlugin as RootTokenhubPlugin,
  _internal,
  _tokenhub as rootTokenhub,
} from "../../index.mjs";
import { TokenhubPlugin, _tokenhub } from "../../src/vendors/tokenhub/index.mjs";
import {
  AUTH_OPTION_SPECS,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  NAME,
  NPM,
} from "../../src/vendors/tokenhub/constants.mjs";
import {
  baseURLOf,
  collectRawOptions,
  normalizeBaseURL,
  normalizeOptions,
  planBaseURLOf,
  resolveOptions,
  resolveTargetURL,
} from "../../src/vendors/tokenhub/config.mjs";
import {
  API_BASE,
  PLAN_BASE,
  TEST_KEY,
  TEST_PLAN_KEY,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
} from "./helpers.mjs";

const ICON_RE = /^data:image\/svg\+xml;base64,/;

function packageJson() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
}

test("one plugin package exports both vendor plugin functions for Magpie/OpenCode", () => {
  assert.equal(typeof DtmaasPlugin, "function");
  assert.equal(typeof TokenhubPlugin, "function");
  assert.equal(typeof RootDefault, "function");
  assert.equal(RootTokenhubPlugin, TokenhubPlugin);
  assert.equal(RootDefault, DtmaasPlugin);
  assert.equal(typeof _internal, "object");
  assert.equal(rootTokenhub, _tokenhub);
  assert.deepEqual(Object.keys(opencode).sort(), ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"]);
  assert.equal("default" in opencode, false);
  assert.equal(typeof opencode2, "object");
  assert.equal(typeof opencode2.id, "string");
  assert.equal(typeof opencode2.setup, "function");
  assert.equal(opencode2Module.default, opencode2);
  // opencode2 bridge stays byte-identical to the community script copy.
  const dtmaasCopy = readFileSync(new URL("../dtmaas/../../opencode2.mjs", import.meta.url));
  const ours = readFileSync(new URL("../../opencode2.mjs", import.meta.url));
  assert.equal(Buffer.compare(dtmaasCopy, ours), 0);
});

test("TokenHub metadata and provider switches fit Magpie limits", () => {
  const pkg = packageJson();
  assert.equal(pkg.name, "opencode-llm-providers");
  assert.match(pkg.magpie.summary.zh, /TokenHub/);
  assert.match(pkg.magpie.summary.en, /TokenHub/);
  assert.match(pkg.magpie.icon, ICON_RE);
  assert.equal(Buffer.byteLength(pkg.magpie.summary.zh, "utf8") <= 300, true);
  assert.equal(Buffer.byteLength(pkg.magpie.summary.en, "utf8") <= 300, true);
  for (const spec of AUTH_OPTION_SPECS) {
    assert.equal(spec.key in pkg.magpie.options, true, `${spec.key} should have a default in package.json`);
    assert.equal(pkg.magpie.options[spec.key], spec.default);
    assert.match(spec.key, /^[a-z0-9_-]{1,40}$/);
    assert.equal(spec.label.length <= 60, true);
    assert.equal(spec.placement, "top");
  }
});

test("config declares tokenhub with a dynamic catalog and preserves user config", async () => {
  const plugin = await makePlugin(jsonResponse);
  const cfg = { provider: {} };
  await plugin.config(cfg);

  const provider = cfg.provider[ID];
  assert.equal(ID, "tokenhub");
  assert.equal(provider.name, "腾讯云TokenHub");
  assert.equal(provider.npm, NPM);
  assert.equal(provider.api, API_BASE);
  assert.equal(provider.website, "https://cloud.tencent.com/product/tokenhub");
  assert.equal(provider.keysUrl, "https://console.cloud.tencent.com/tokenhub/apikey");
  assert.deepEqual(provider.models, {});

  const mine = { name: "我的 TokenHub", models: { custom: { name: "custom" } } };
  const kept = { provider: { [ID]: mine } };
  await plugin.config(kept);
  assert.equal(kept.provider[ID], mine);
});

test("auth hook declares OAuth browser login, manual key and key-only fallback", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.icon, ICON);
  assert.match(plugin.auth.icon, ICON_RE);
  // Each provider keeps its own brand icon; the package icon is the shared row icon.
  assert.match(packageJson().magpie.icon, ICON_RE);
  assert.equal(plugin.auth.maxConcurrency, 4);
  assert.equal(plugin.auth.keysUrl, "https://console.cloud.tencent.com/tokenhub/apikey");
  assert.deepEqual(plugin.auth.options, AUTH_OPTION_SPECS);
  assert.equal(plugin.provider.id, ID);

  assert.equal(plugin.auth.methods.length, 3);
  const [browserAuto, browserManual, keyOnly] = plugin.auth.methods;

  assert.equal(browserAuto.type, "oauth");
  assert.match(browserAuto.label, /浏览器登录.*自动发现.*API Key/);
  assert.equal("prompts" in browserAuto, false);
  assert.equal(typeof browserAuto.authorize, "function");

  assert.equal(browserManual.type, "oauth");
  assert.match(browserManual.label, /浏览器登录 \+ 手动 API Key/);
  assert.deepEqual(browserManual.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(browserManual.prompts[0].type, "password");
  assert.equal(typeof browserManual.authorize, "function");

  assert.equal(keyOnly.type, "api");
  assert.equal(keyOnly.label, "TokenHub API Key（仅模型与推理）");
  assert.deepEqual(keyOnly.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(keyOnly.prompts[0].type, "password");
});

test("API-key-only sign-in validates and trims keys without network calls", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({});
  });
  const method = plugin.auth.methods[2];
  const prompt = method.prompts[0];

  assert.equal(prompt.validate(TEST_KEY), undefined);
  assert.equal(prompt.validate(TEST_PLAN_KEY), undefined);
  assert.match(prompt.validate(""), /不能为空/);
  assert.match(prompt.validate("sk-two words"), /单行|空格/);
  assert.match(prompt.validate("x".repeat(5000)), /过长/);

  assert.deepEqual(await method.authorize({ apiKey: `  ${TEST_KEY}  ` }), {
    type: "success",
    key: TEST_KEY,
    metadata: {},
  });
  assert.deepEqual(await method.authorize({ key: TEST_PLAN_KEY }), {
    type: "success",
    key: TEST_PLAN_KEY,
    metadata: {},
  });
  assert.equal((await method.authorize("sk-string-key")).type, "success");
  assert.equal((await method.authorize({ apiKey: "   " })).type, "failed");
  assert.equal((await method.authorize({ apiKey: "sk-a\nsk-b" })).type, "failed");
  assert.equal((await method.authorize({})).type, "failed");
  assert.equal(calls, 0);
});

test("options are read at call time from Magpie option readers and plugin options", async () => {
  let toggles = {
    use_control_plane_models: true,
    show_usage_stats: true,
    include_pre_offline: true,
    include_non_chat: false,
  };
  const input = {
    magpie: {
      options: (id) => (id === ID ? { ...toggles } : {}),
      option: (id, key) => (id === ID && key in toggles ? toggles[key] : undefined),
    },
  };
  const plugin = await TokenhubPlugin(input, { fetchImpl: jsonResponse });
  let cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].api, API_BASE);

  toggles = { ...toggles, use_control_plane_models: false };
  const resolved1 = resolveOptions(input, { fetchImpl: jsonResponse });
  assert.equal(resolved1.useControlPlaneModels, false);

  const raw = collectRawOptions(
    { magpie: { option: (id, key) => (id === "tokenhub" && key === "include_non_chat" ? true : undefined) } },
    { timeout_ms: 2500, show_usage_stats: false },
  );
  assert.equal(raw.include_non_chat, true);
  assert.equal(raw.show_usage_stats, false);
  const resolved2 = normalizeOptions(raw);
  assert.equal(resolved2.includeNonChat, true);
  assert.equal(resolved2.showUsageStats, false);
  assert.equal(resolved2.timeoutMs, 2500);

  // Object-shaped host options are merged too.
  const resolved3 = resolveOptions(
    { magpie: { options: { site: "intl", region: "us", use_control_plane_models: false } } },
    {},
  );
  assert.equal(resolved3.site, "intl");
  assert.equal(resolved3.region, "us");
  assert.equal(resolved3.useControlPlaneModels, false);
  assert.equal(resolved3.baseURL, "https://tokenhub-us.tencentcloudmaas.com/v1");
  assert.equal(resolved3.planBaseURL, "https://tokenhub-us.tencentcloudmaas.com/plan/v3");
});

test("site/region defaults, OAuth portal resolution and URL validation", () => {
  const cn = normalizeOptions({});
  assert.equal(cn.site, "cn");
  assert.equal(cn.region, "gz");
  assert.equal(cn.baseURL, API_BASE);
  assert.equal(cn.planBaseURL, PLAN_BASE);
  assert.equal(cn.consoleBaseURL, "https://console.cloud.tencent.com");
  assert.equal(cn.portal.authBackend, "https://thcli-cn.tencentmaas.com");
  assert.equal(cn.portal.appId, 100052648675);
  assert.equal(cn.apiRegion, "ap-guangzhou");
  assert.equal(cn.timeoutMs, 20_000);
  assert.equal(cn.loginTimeoutMs, 300_000);
  assert.equal(cn.useControlPlaneModels, true);
  assert.equal(cn.showUsageStats, true);
  assert.equal(cn.includePreOffline, true);
  assert.equal(cn.includeNonChat, false);
  assert.equal(cn.preferPlanKey, true);
  assert.equal(DEFAULT_OPTIONS.baseURL, API_BASE);

  const intlSg = normalizeOptions({ site: "intl" });
  assert.equal(intlSg.region, "sg");
  assert.equal(intlSg.baseURL, "https://tokenhub-intl.tencentcloudmaas.com/v1");
  assert.equal(intlSg.consoleBaseURL, "https://console.tencentcloud.com");
  assert.equal(intlSg.keysUrl, "https://console.tencentcloud.com/tokenhub/apikey");
  assert.equal(intlSg.portal.authBackend, "https://thcli-intl.tencentmaas.com");
  assert.equal(intlSg.apiRegion, "ap-singapore");
  assert.equal(intlSg.portal.lang, "en-US");

  const cnSg = normalizeOptions({ site: "cn", region: "sg" });
  assert.equal(cnSg.baseURL, "https://tokenhub-intl.tencentmaas.com/v1");
  assert.equal(cnSg.apiRegion, "ap-singapore");

  assert.throws(() => normalizeOptions({ site: "mars" }), /站点无效/);
  assert.throws(() => normalizeOptions({ site: "cn", region: "us" }), /地域无效/);
  assert.throws(() => normalizeOptions({ oauth_app_id: "abc" }), /正整数/);
  assert.throws(() => normalizeOptions({ oauth_callback_path: "cli/auth" }), /必须以 \/ 开头/);

  // Clamps timeout options.
  assert.equal(normalizeOptions({ timeout_ms: 10 }).timeoutMs, 1000);
  assert.equal(normalizeOptions({ timeout_ms: 999_999 }).timeoutMs, 120_000);
  assert.equal(normalizeOptions({ login_timeout_ms: 10 }).loginTimeoutMs, 30_000);
  assert.equal(normalizeOptions({ login_timeout_ms: 9_999_999 }).loginTimeoutMs, 900_000);

  // Custom OAuth app overrides apply to the resolved portal.
  const custom = normalizeOptions({
    oauth_app_id: 12345,
    oauth_auth_url: "https://auth.example.com/authorize",
    oauth_backend: "https://oauth.example.com/",
    oauth_callback_path: "/callback/",
    oauth_token_prefix: "/token",
    oauth_lang: "en-US",
  });
  assert.equal(custom.portal.appId, 12345);
  assert.equal(custom.portal.authUrl, "https://auth.example.com/authorize");
  assert.equal(custom.portal.authBackend, "https://oauth.example.com");
  assert.equal(custom.portal.callbackPath, "/callback");
  assert.equal(custom.portal.tokenPathPrefix, "/token");
  assert.equal(custom.portal.lang, "en-US");
});

test("normalizeBaseURL and resolveTargetURL pin requests to the configured TokenHub base", () => {
  assert.equal(normalizeBaseURL("http://127.0.0.1:8787/v1/"), "http://127.0.0.1:8787/v1");
  assert.equal(normalizeBaseURL("http://localhost:8787/v1"), "http://localhost:8787/v1");
  assert.equal(normalizeBaseURL("https://tokenhub.tencentmaas.com/v1/?x=1#frag"), API_BASE);
  assert.equal(normalizeBaseURL("", "API", API_BASE), API_BASE);
  assert.throws(() => normalizeBaseURL("http://tokenhub.tencentmaas.com/v1"), /必须使用 https/);
  assert.throws(() => normalizeBaseURL("ftp://tokenhub.tencentmaas.com/v1"), /必须使用 https/);
  assert.throws(() => normalizeBaseURL("https://u:p@tokenhub.tencentmaas.com/v1"), /不能包含账号或密码/);
  assert.throws(() => normalizeBaseURL("not a url"), /不是有效的 URL/);

  assert.equal(
    resolveTargetURL("https://evil.example/v1/chat/completions?trace=1", API_BASE),
    `${API_BASE}/chat/completions?trace=1`,
  );
  assert.equal(
    resolveTargetURL("https://tokenhub.tencentmaas.com/v1/responses", API_BASE),
    `${API_BASE}/responses`,
  );
  assert.equal(
    resolveTargetURL("https://tokenhub.tencentmaas.com/v1/chat/completions", PLAN_BASE),
    `${PLAN_BASE}/chat/completions`,
  );
  assert.equal(
    resolveTargetURL("https://evil.example/plan/v3/chat/completions?x=2", PLAN_BASE),
    `${PLAN_BASE}/chat/completions?x=2`,
  );
  assert.equal(
    resolveTargetURL("https://evil.example/messages", PLAN_BASE),
    `${PLAN_BASE}/messages`,
  );
  assert.equal(
    resolveTargetURL("https://proxy.example/openai/v1/chat/completions", "https://proxy.example/openai/v1"),
    "https://proxy.example/openai/v1/chat/completions",
  );
});

test("baseURLOf picks /plan/v3 for sk-tp- keys and honours metadata or explicit overrides", () => {
  const options = normalizeOptions({});
  assert.equal(baseURLOf(makeAuth({ key: TEST_KEY }), options), API_BASE);
  assert.equal(baseURLOf(makeAuth({ key: TEST_PLAN_KEY }), options), PLAN_BASE);
  assert.equal(
    baseURLOf(makeAuth({ key: TEST_KEY, metadata: { baseURL: "https://proxy.example.com/v1" } }), options),
    "https://proxy.example.com/v1",
  );
  assert.equal(
    baseURLOf(makeAuth({ key: TEST_KEY, metadata: { baseURL: "https://proxy.example.com/v1" } }), options),
    normalizeBaseURL("https://proxy.example.com/v1"),
  );
  // Stored site/region follows the account when options are not explicitly overridden.
  const sgAuth = makeAuth({ key: TEST_KEY, metadata: { site: "cn", region: "sg" } });
  assert.equal(baseURLOf(sgAuth, options), "https://tokenhub-intl.tencentmaas.com/v1");
  assert.equal(planBaseURLOf(sgAuth, options), "https://tokenhub-intl.tencentmaas.com/plan/v3");

  const explicit = normalizeOptions({ base_url: "https://proxy.example.com/v1", plan_base_url: "https://proxy.example.com/plan/v3" });
  assert.equal(baseURLOf(makeAuth({ key: TEST_KEY }), explicit), "https://proxy.example.com/v1");
  assert.equal(baseURLOf(makeAuth({ key: TEST_PLAN_KEY }), explicit), "https://proxy.example.com/plan/v3");
  assert.equal(planBaseURLOf(makeAuth({ key: TEST_PLAN_KEY }), explicit), "https://proxy.example.com/plan/v3");
});

test("loader returns nothing when signed out and switches base URL/key per account", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {});
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "" })), {});

  const loader = await makeLoader(jsonResponse, makeAuth({ key: TEST_KEY }));
  assert.equal(loader.loader.baseURL, API_BASE);
  assert.equal(loader.loader.apiKey, TEST_KEY);
  assert.equal(typeof loader.loader.fetch, "function");

  let current = makeAuth({ key: TEST_PLAN_KEY });
  current = { ...current, metadata: { ...current.metadata, site: "cn", region: "sg" } };
  const planLoader = await makePlugin(jsonResponse).then((p) => p.auth.loader(async () => current));
  assert.equal(planLoader.baseURL, "https://tokenhub-intl.tencentmaas.com/plan/v3");
  assert.equal(planLoader.apiKey, TEST_PLAN_KEY);
});

test("provider.models returns the previous list when not signed in or without a key", async () => {
  const plugin = await makePlugin(jsonResponse);
  const previous = { "hy4-flash": { id: "hy4-flash", name: "Hy4 flash" } };
  assert.equal(await plugin.provider.models({ models: previous }, {}), previous);
  assert.equal(await plugin.provider.models({ models: previous }, { auth: { type: "api", key: "" } }), previous);
  assert.equal(await plugin.provider.models({ models: previous }, { auth: { type: "oauth", access: "x" } }), previous);
});

test("plugin accepts a fetch implementation from input as well as the second argument", async () => {
  let used = 0;
  const fetchImpl = async () => {
    used++;
    return jsonResponse({ ok: true });
  };
  const plugin = await TokenhubPlugin({ fetchImpl }, {});
  const loader = await plugin.auth.loader(async () => makeAuth());
  await loader.fetch("https://tokenhub.tencentmaas.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "hy4-flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(used, 1);
});
