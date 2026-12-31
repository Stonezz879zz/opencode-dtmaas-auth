import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import opencode2, * as opencode2Module from "../../opencode2.mjs";
import * as opencode from "../../opencode.mjs";
import RootDefault, {
  BailianPlugin as RootBailianPlugin,
  DtmaasPlugin,
  _bailian as rootBailian,
} from "../../index.mjs";
import { BailianPlugin, _bailian } from "../../src/vendors/bailian/index.mjs";
import {
  AUTH_OPTION_SPECS,
  BASE,
  BSS_ENDPOINT,
  CODING_BASE,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  NAME,
  NPM,
  NO_QUOTA_HELP,
} from "../../src/vendors/bailian/constants.mjs";
import {
  baseURLOf,
  codingBaseURLFor,
  collectRawOptions,
  endpointsOf,
  isCodingPlanAuth,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
  standardBaseURL,
} from "../../src/vendors/bailian/config.mjs";
import {
  API_BASE,
  BSS_ENDPOINT as TEST_BSS,
  CODING_BASE as TEST_CODING,
  TEST_AK_ID,
  TEST_AK_SECRET,
  TEST_KEY,
  TEST_PLAN_KEY,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  openAIError,
} from "./helpers.mjs";

const ICON_RE = /^data:image\/svg\+xml;base64,/;

function packageJson() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
}

test("one package exports all six provider plugin functions", () => {
  assert.equal(typeof BailianPlugin, "function");
  assert.equal(RootBailianPlugin, BailianPlugin);
  assert.equal(rootBailian, _bailian);
  assert.equal(RootDefault, DtmaasPlugin);
  assert.deepEqual(Object.keys(opencode).sort(), ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"]);
  assert.equal("default" in opencode, false);
  assert.equal(typeof opencode2, "object");
  assert.equal(typeof opencode2.setup, "function");
  assert.equal(opencode2Module.default, opencode2);
  assert.equal(typeof _bailian.discoverApiKey, "undefined");
  assert.equal(typeof _bailian.queryAccountBalance, "function");
});

test("Bailian metadata and default options are wired into package.json", () => {
  const pkg = packageJson();
  assert.equal(pkg.version, "0.10.3");
  assert.match(pkg.description, /阿里云百炼/);
  assert.match(pkg.magpie.summary.zh, /阿里云百炼/);
  assert.match(pkg.magpie.summary.en, /Bailian/);
  assert.equal(pkg.magpie.name, "大模型插件提供商");
  assert.equal(pkg.magpie.options.include_non_chat, false);
  assert.equal(Buffer.byteLength(pkg.magpie.name, "utf8") <= 80, true);
  for (const language of ["zh", "en"]) {
    assert.equal(Buffer.byteLength(pkg.magpie.summary[language], "utf8") <= 300, true);
    assert.equal(pkg.magpie.summary[language].includes("\n"), false);
  }
  assert.match(pkg.magpie.icon, ICON_RE);
});

test("config declares bailian with a dynamic catalog and preserves user config", async () => {
  const plugin = await makePlugin(jsonResponse);
  const cfg = { provider: {} };
  await plugin.config(cfg);

  const provider = cfg.provider[ID];
  assert.equal(ID, "bailian");
  assert.equal(provider.name, "阿里云百炼");
  assert.equal(provider.npm, NPM);
  assert.equal(provider.api, API_BASE);
  assert.equal(provider.website, "https://bailian.console.aliyun.com/");
  assert.equal(provider.keysUrl, "https://bailian.console.aliyun.com/");
  assert.deepEqual(provider.models, {});

  const mine = { name: "我的百炼", models: { custom: { name: "custom" } } };
  const kept = { provider: { [ID]: mine } };
  await plugin.config(kept);
  assert.equal(kept.provider[ID], mine);
});

test("auth hook declares API-key and browser-login methods and shared model switch", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.icon, ICON);
  assert.match(plugin.auth.icon, ICON_RE);
  assert.equal(plugin.auth.maxConcurrency, 4);
  assert.equal(plugin.auth.keysUrl, "https://bailian.console.aliyun.com/");
  assert.deepEqual(plugin.auth.options, AUTH_OPTION_SPECS);
  assert.equal(plugin.provider.id, ID);

  assert.equal(plugin.auth.methods.length, 3);
  const [keyOnly, withAccessKey, browserLogin] = plugin.auth.methods;

  assert.equal(keyOnly.type, "api");
  assert.match(keyOnly.label, /百炼 API Key/);
  assert.deepEqual(keyOnly.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(keyOnly.prompts[0].type, "password");
  assert.equal(typeof keyOnly.authorize, "function");

  assert.equal(withAccessKey.type, "api");
  assert.match(withAccessKey.label, /阿里云 AccessKey/);
  assert.deepEqual(
    withAccessKey.prompts.map((prompt) => prompt.key),
    ["apiKey", "accessKeyId", "accessKeySecret"],
  );
  assert.equal(withAccessKey.prompts[1].type, "text");
  assert.equal(withAccessKey.prompts[2].type, "password");
  assert.equal(typeof withAccessKey.authorize, "function");

  assert.equal(browserLogin.type, "oauth");
  assert.match(browserLogin.label, /浏览器登录.*Cookie.*手动 API Key/);
  assert.deepEqual(browserLogin.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(typeof browserLogin.authorize, "function");
});

test("API-key login validates locally, checks online when enabled and tolerates network errors", async () => {
  const prompt = (await makePlugin(jsonResponse)).auth.methods[0].prompts[0];
  assert.equal(prompt.validate(TEST_KEY), undefined);
  assert.equal(prompt.validate(TEST_PLAN_KEY), undefined);
  assert.match(prompt.validate(""), /不能为空/);
  assert.match(prompt.validate("sk-a b"), /单行|空格/);
  assert.match(prompt.validate("x".repeat(5000)), /过长/);

  let calls = 0;
  const offline = await makePlugin(async () => {
    calls++;
    return jsonResponse({});
  }, { validate_key_on_login: false });
  const skipped = await offline.auth.methods[0].authorize({ apiKey: `  ${TEST_KEY}  ` });
  assert.equal(skipped.type, "success");
  assert.equal(skipped.key, TEST_KEY);
  assert.equal(skipped.metadata.loginMethod, "api-key");
  assert.equal(skipped.metadata.apiKeyType, "api_key");
  assert.equal(skipped.metadata.apiKeyTypeLabel, "按量付费 API Key");
  assert.equal(skipped.metadata.site, "cn");
  assert.equal(skipped.metadata.region, "beijing");
  assert.equal(calls, 0);
  assert.equal((await offline.auth.methods[0].authorize({ apiKey: "  " })).type, "failed");
  assert.equal((await offline.auth.methods[0].authorize({})).type, "failed");

  const seen = [];
  const validating = await makePlugin(
    async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
      return jsonResponse({ success: true, output: { models: [], total: 0 } });
    },
    { validate_key_on_login: true },
  );
  const ok = await validating.auth.methods[0].authorize({ key: TEST_KEY });
  assert.equal(ok.type, "success");
  assert.match(seen[0].url, /^https:\/\/dashscope\.aliyuncs\.com\/api\/v1\/models\?/);
  assert.equal(seen[0].url.includes("page_size=1"), true);
  assert.equal(seen[0].auth, `Bearer ${TEST_KEY}`);

  const rejecting = await makePlugin(async () =>
    openAIError(401, "invalid_api_key", "Incorrect API key provided."),
  );
  const bad = await rejecting.auth.methods[0].authorize({ token: TEST_KEY });
  assert.equal(bad.type, "failed");
  assert.match(bad.error, /无效|不匹配/);
  assert.equal(bad.error.includes(TEST_KEY), false);

  const network = await makePlugin(async () => {
    throw new TypeError("offline");
  });
  const tolerated = await network.auth.methods[0].authorize({ token: TEST_KEY });
  assert.equal(tolerated.type, "success");

  // Coding Plan keys skip the online check because coding /v1/models is public.
  let codingCalls = 0;
  const coding = await makePlugin(async () => {
    codingCalls++;
    return jsonResponse({});
  });
  const plan = await coding.auth.methods[0].authorize({ token: TEST_PLAN_KEY });
  assert.equal(plan.type, "success");
  assert.equal(plan.metadata.apiKeyType, "coding_plan");
  assert.match(plan.metadata.apiKeyTypeLabel, /Coding Plan/);
  assert.equal(codingCalls, 0);
});

test("API-key + AccessKey login stores the Alibaba Cloud AccessKey in metadata", async () => {
  const plugin = await makePlugin(jsonResponse, { validate_key_on_login: false });
  const method = plugin.auth.methods[1];

  assert.match(method.prompts[0].validate(" "), /不能为空/);
  assert.match(method.prompts[1].validate(""), /AccessKey ID 不能为空/);
  assert.match(method.prompts[1].validate("a b"), /单行/);
  assert.match(method.prompts[2].validate(""), /AccessKey Secret 不能为空/);
  assert.match(method.prompts[2].validate("x".repeat(600)), /过长/);

  const result = await method.authorize({
    apiKey: TEST_KEY,
    accessKeyId: ` ${TEST_AK_ID} `,
    accessKeySecret: ` ${TEST_AK_SECRET} `,
  });
  assert.equal(result.type, "success");
  assert.equal(result.key, TEST_KEY);
  assert.equal(result.metadata.loginMethod, "api-key+accesskey");
  assert.deepEqual(result.metadata.aliyunAccessKey, {
    accessKeyId: TEST_AK_ID,
    accessKeySecret: TEST_AK_SECRET,
  });

  assert.equal((await method.authorize({ apiKey: TEST_KEY, accessKeyId: "", accessKeySecret: TEST_AK_SECRET })).type, "failed");
  assert.equal((await method.authorize({ apiKey: TEST_KEY, accessKeyId: TEST_AK_ID })).type, "failed");
  assert.equal((await method.authorize({ apiKey: "", accessKeyId: TEST_AK_ID, accessKeySecret: TEST_AK_SECRET })).type, "failed");
});

test("options are read at call time from Magpie option readers and the second argument", async () => {
  let toggles = { include_non_chat: false };
  const input = {
    magpie: {
      options: (id) => (id === ID ? { ...toggles } : {}),
      option: (id, key) => (id === ID && key in toggles ? toggles[key] : undefined),
    },
  };
  const plugin = await makePlugin(jsonResponse, {}, input);
  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].api, BASE);

  const resolved = resolveOptions(input, { fetchImpl: jsonResponse, validate_key_on_login: false });
  assert.equal(resolved.includeNonChat, false);
  assert.equal(resolved.validateKeyOnLogin, false);

  const raw = collectRawOptions(
    { magpie: { option: (id, key) => (id === "bailian" && key === "include_non_chat" ? true : undefined) } },
    { timeout_ms: 2500, workspace_id: "ws-test123", region: "singapore" },
  );
  assert.equal(raw.include_non_chat, true);
  const resolved2 = normalizeOptions(raw);
  assert.equal(resolved2.includeNonChat, true);
  assert.equal(resolved2.timeoutMs, 2500);
  assert.equal(resolved2.workspaceId, "ws-test123");
  assert.equal(resolved2.region, "singapore");
  assert.equal(
    resolved2.baseURL,
    "https://ws-test123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(resolved2.bssEndpoint, BSS_ENDPOINT);
});

test("site, region and workspace derive standard/coding endpoints and validate inputs", () => {
  const cn = normalizeOptions({});
  assert.equal(cn.site, "cn");
  assert.equal(cn.region, "beijing");
  assert.equal(cn.baseURL, BASE);
  assert.equal(cn.codingBaseURL, CODING_BASE);
  assert.equal(cn.bssEndpoint, BSS_ENDPOINT);
  assert.equal(cn.timeoutMs, 20_000);
  assert.equal(cn.includeNonChat, false);
  assert.equal(cn.validateKeyOnLogin, true);
  assert.equal(standardBaseURL("cn", "beijing", ""), "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(codingBaseURLFor("cn"), CODING_BASE);

  assert.equal(
    normalizeOptions({ region: "singapore" }).baseURL,
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(
    normalizeOptions({ region: "hongkong" }).baseURL,
    "https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(
    normalizeOptions({ region: "virginia" }).baseURL,
    "https://dashscope-us.aliyuncs.com/compatible-mode/v1",
  );

  const intl = normalizeOptions({ site: "intl" });
  assert.equal(intl.region, "singapore");
  assert.equal(intl.baseURL, "https://dashscope-intl.aliyuncs.com/compatible-mode/v1");
  assert.equal(intl.codingBaseURL, "https://coding-intl.dashscope.aliyuncs.com/v1");
  assert.equal(intl.bssEndpoint, "https://business.ap-southeast-1.aliyuncs.com");
  assert.equal(intl.website, "https://www.alibabacloud.com/help/model-studio");

  const ws = normalizeOptions({ workspace_id: "ws-abc123456", region: "singapore" });
  assert.equal(ws.baseURL, "https://ws-abc123456.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1");
  assert.equal(ws.codingBaseURL, CODING_BASE);
  assert.equal(
    normalizeOptions({ workspace_id: "ws-tokyo", region: "tokyo" }).baseURL,
    "https://ws-tokyo.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(
    normalizeOptions({ workspace_id: "ws-fra", region: "frankfurt" }).baseURL,
    "https://ws-fra.eu-central-1.maas.aliyuncs.com/compatible-mode/v1",
  );
  assert.throws(() => normalizeOptions({ region: "tokyo" }), /workspace_id/);
  assert.throws(() => normalizeOptions({ region: "tokyo" }), /没有旧版公共域名/);
  // A custom base_url keeps tokyo/frankfurt usable without a workspace id.
  assert.equal(normalizeOptions({ region: "tokyo", base_url: "https://proxy.example.com/v1" }).baseURL, "https://proxy.example.com/v1");

  assert.throws(() => normalizeOptions({ site: "mars" }), /站点无效/);
  assert.throws(() => normalizeOptions({ region: "mars" }), /地域无效/);
  assert.throws(() => normalizeOptions({ workspace_id: "bad id!" }), /workspace_id 格式不正确/);
  assert.equal(normalizeOptions({ timeout_ms: 10 }).timeoutMs, 1000);
  assert.equal(normalizeOptions({ timeout_ms: 999_999 }).timeoutMs, 120_000);

  assert.equal(normalizeBaseURL("http://127.0.0.1:8787/v1/"), "http://127.0.0.1:8787/v1");
  assert.throws(() => normalizeBaseURL("http://dashscope.aliyuncs.com/compatible-mode/v1"), /必须使用 https/);
  assert.throws(() => normalizeBaseURL("not a url"), /不是有效的 URL/);
});


test("endpointsOf resolves per-account region, workspace, base overrides and coding plan keys", () => {
  const options = normalizeOptions({});
  assert.equal(baseURLOf(makeAuth(), options), BASE);
  assert.equal(baseURLOf(makeAuth({ key: TEST_PLAN_KEY }), options), CODING_BASE);
  assert.equal(isCodingPlanAuth(makeAuth({ key: TEST_PLAN_KEY }), options), true);
  assert.equal(isCodingPlanAuth(makeAuth(), options), false);

  // Account metadata site/region/workspace is honoured when options are not explicit.
  const sg = makeAuth({ metadata: { site: "cn", region: "singapore" } });
  assert.equal(baseURLOf(sg, options), "https://dashscope-intl.aliyuncs.com/compatible-mode/v1");
  const ws = makeAuth({ metadata: { workspaceId: "ws-acct", region: "singapore" } });
  assert.equal(baseURLOf(ws, options), "https://ws-acct.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1");
  assert.equal(endpointsOf(ws, options).codingBaseURL, CODING_BASE);

  const metadataOverride = makeAuth({ metadata: { baseURL: "https://proxy.example.com/v1" } });
  assert.equal(baseURLOf(metadataOverride, options), "https://proxy.example.com/v1");
  assert.equal(baseURLOf({ ...metadataOverride, key: TEST_PLAN_KEY }, options), "https://proxy.example.com/v1");

  const explicit = normalizeOptions({
    base_url: "https://proxy.example.com/compatible-mode/v1",
    coding_base_url: "https://proxy.example.com/coding/v1",
  });
  assert.equal(baseURLOf(makeAuth(), explicit), "https://proxy.example.com/compatible-mode/v1");
  assert.equal(baseURLOf(makeAuth({ key: TEST_PLAN_KEY }), explicit), "https://proxy.example.com/coding/v1");

  const baseOnly = normalizeOptions({ base_url: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1" });
  assert.equal(baseURLOf(makeAuth(), baseOnly), "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
  assert.equal(baseURLOf(makeAuth({ key: TEST_PLAN_KEY }), baseOnly), "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
  // A coding key pointed at a non-coding host is not treated as Coding Plan.
  assert.equal(isCodingPlanAuth(makeAuth({ key: TEST_PLAN_KEY }), baseOnly), false);
});

test("resolveTargetURL pins any host onto the configured Bailian endpoint", () => {
  assert.equal(
    resolveTargetURL("https://evil.example/v1/chat/completions?x=1", API_BASE),
    `${API_BASE}/chat/completions?x=1`,
  );
  assert.equal(
    resolveTargetURL("https://dashscope.aliyuncs.com/compatible-mode/v1/responses", API_BASE),
    `${API_BASE}/responses`,
  );
  assert.equal(
    resolveTargetURL("https://evil.example/compatible-mode/v1/chat/completions", CODING_BASE),
    `${CODING_BASE}/chat/completions`,
  );
  assert.equal(
    resolveTargetURL("https://dashscope.aliyuncs.com/v1/chat/completions", API_BASE),
    `${API_BASE}/chat/completions`,
  );
  assert.equal(
    resolveTargetURL("https://evil.example/messages", "https://coding.dashscope.aliyuncs.com/apps/anthropic"),
    "https://coding.dashscope.aliyuncs.com/apps/anthropic/messages",
  );
});

test("loader returns nothing when signed out and selects standard or coding base per account", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.deepEqual(await plugin.auth.loader(async () => undefined), {});
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "" })), {});

  const standard = await makeLoader(jsonResponse, makeAuth());
  assert.equal(standard.loader.baseURL, BASE);
  assert.equal(standard.loader.apiKey, TEST_KEY);
  assert.equal(typeof standard.loader.fetch, "function");

  const plan = await makeLoader(jsonResponse, makeAuth({ key: TEST_PLAN_KEY }));
  assert.equal(plan.loader.baseURL, CODING_BASE);
  assert.equal(plan.loader.apiKey, TEST_PLAN_KEY);
});

test("provider.models returns the previous list when not signed in or without a key", async () => {
  const plugin = await makePlugin(jsonResponse);
  const previous = { "qwen3.7-plus": { id: "qwen3.7-plus", name: "Qwen3.7-Plus" } };
  assert.equal(await plugin.provider.models({ models: previous }, {}), previous);
  assert.equal(await plugin.provider.models({ models: previous }, { auth: { type: "api", key: "" } }), previous);
  assert.equal(await plugin.provider.models({ models: previous }, { auth: { type: "oauth", access: "x" } }), previous);
});

test("NO_QUOTA_HELP explains the AccessKey option", () => {
  assert.match(NO_QUOTA_HELP, /不提供余额\/额度查询接口/);
  assert.match(NO_QUOTA_HELP, /AccessKey/);
  assert.match(DEFAULT_OPTIONS.baseURL, /dashscope/);
  assert.equal(NAME, "阿里云百炼");
  assert.equal(TEST_BSS, BSS_ENDPOINT);
});
