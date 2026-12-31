import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import opencode2, * as opencode2Module from "../../opencode2.mjs";
import * as opencode from "../../opencode.mjs";
import RootDefault, {
  DtmaasPlugin,
  SybilPlugin as RootSybilPlugin,
  _sybil as rootSybil,
} from "../../index.mjs";
import { SybilPlugin, _sybil } from "../../src/vendors/sybil/index.mjs";
import {
  AUTH_OPTION_SPECS,
  BASE,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  KEYS_URL,
  NAME,
  NPM,
  ORIGIN,
  WEBSITE,
} from "../../src/vendors/sybil/constants.mjs";
import { FEATURED_MODEL_IDS } from "../../src/vendors/sybil/catalog.mjs";
import { normalizeBaseURL, normalizeOptions } from "../../src/vendors/sybil/config.mjs";
import {
  API_BASE,
  TEST_KEY,
  TEST_KEY_2,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
} from "./helpers.mjs";

const ICON_RE = /^data:image\/svg\+xml;base64,/;

function packageJson() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
}

test("package exports nine provider plugin functions", () => {
  assert.equal(typeof SybilPlugin, "function");
  assert.equal(RootSybilPlugin, SybilPlugin);
  assert.equal(rootSybil, _sybil);
  assert.equal(RootDefault, DtmaasPlugin);
  assert.deepEqual(Object.keys(opencode).sort(), ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"]);
  assert.equal("default" in opencode, false);
  assert.equal(typeof opencode2, "object");
  assert.equal(typeof opencode2.setup, "function");
  assert.equal(opencode2Module.default, opencode2);
  assert.equal(opencode2Module.pluginsOf(opencode).length, 29);
});

test("Sybil metadata and options are wired into package.json", () => {
  const pkg = packageJson();
  assert.equal(pkg.version, "0.10.3");
  assert.match(pkg.description, /Sybil/);
  assert.match(pkg.magpie.summary.zh, /Sybil/);
  assert.match(pkg.magpie.summary.en, /Sybil/);
  assert.equal(pkg.magpie.name, "大模型插件提供商");
  assert.equal(pkg.magpie.options.include_non_chat, false);
  assert.equal(Buffer.byteLength(pkg.magpie.name, "utf8") <= 80, true);
  for (const language of ["zh", "en"]) {
    assert.equal(Buffer.byteLength(pkg.magpie.summary[language], "utf8") <= 300, true);
    assert.equal(pkg.magpie.summary[language].includes("\n"), false);
  }
  assert.match(pkg.magpie.icon, ICON_RE);
  assert.equal(pkg.keywords.includes("sybil"), true);
  assert.equal(pkg.scripts["test:sybil"].includes("test/sybil/plugin.test.mjs"), true);
});

test("config declares sybil with featured catalog and preserves user config", async () => {
  const plugin = await makePlugin(jsonResponse);
  const cfg = { provider: {} };
  await plugin.config(cfg);

  const provider = cfg.provider[ID];
  assert.equal(ID, "sybil");
  assert.equal(NAME, "Sybil");
  assert.equal(provider.name, "Sybil");
  assert.equal(provider.npm, NPM);
  assert.equal(provider.api, BASE);
  assert.equal(provider.api, API_BASE);
  assert.equal(provider.website, WEBSITE);
  assert.equal(provider.keysUrl, KEYS_URL);
  assert.equal(WEBSITE, `${ORIGIN}/`);
  assert.deepEqual(Object.keys(provider.models), [...FEATURED_MODEL_IDS]);

  const featured = provider.models["zai-org/GLM-5.3-Flash"];
  assert.ok(featured);
  assert.equal(featured.id, "zai-org/GLM-5.3-Flash");
  assert.equal(featured.name, "GLM 5.3 Flash");
  assert.deepEqual(featured.limit, { context: 262_144, output: 32_768 });
  assert.equal(featured.reasoning, true);
  assert.equal(featured.tool_call, true);
  assert.equal(featured.attachment, false);
  assert.equal(featured.free, true);
  assert.equal(featured.tag, "免费");
  assert.equal(featured.api.url, API_BASE);
  assert.equal(featured.api.npm, "@ai-sdk/openai-compatible");

  const mine = { name: "我的 Sybil", models: { custom: { name: "custom" } } };
  const kept = { provider: { [ID]: mine } };
  await plugin.config(kept);
  assert.equal(kept.provider[ID], mine);
});

test("auth hook declares API-key and browser-login methods with include_non_chat option", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.icon, ICON);
  assert.match(plugin.auth.icon, ICON_RE);
  assert.equal(plugin.auth.keysUrl, KEYS_URL);
  assert.equal(plugin.auth.maxConcurrency, 4);
  assert.deepEqual(plugin.auth.options, AUTH_OPTION_SPECS);
  assert.equal(AUTH_OPTION_SPECS[0].key, "include_non_chat");
  assert.equal(AUTH_OPTION_SPECS[0].default, false);
  assert.equal(plugin.provider.id, ID);

  assert.equal(plugin.auth.methods.length, 2);
  const [apiMethod, browserMethod] = plugin.auth.methods;
  assert.equal(apiMethod.type, "api");
  assert.match(apiMethod.label, /Sybil API Key/);
  assert.deepEqual(apiMethod.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(apiMethod.prompts[0].type, "password");
  assert.equal(typeof apiMethod.authorize, "function");

  assert.equal(browserMethod.type, "oauth");
  assert.match(browserMethod.label, /浏览器登录.*Cookie.*手动 API Key/);
  assert.deepEqual(browserMethod.prompts.map((prompt) => prompt.key), ["apiKey"]);
  assert.equal(typeof browserMethod.authorize, "function");
});

test("API-key login validates locally and checks the key with a zero-token request", async () => {
  const prompt = (await makePlugin(jsonResponse)).auth.methods[0].prompts[0];
  assert.equal(prompt.validate(TEST_KEY), undefined);
  assert.equal(prompt.validate(TEST_KEY_2), undefined);
  assert.match(prompt.validate(""), /不能为空/);
  assert.match(prompt.validate("sybil key with space"), /单行|空格/);
  assert.match(prompt.validate("x".repeat(5000)), /过长/);

  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    seen.push({ url: String(url), method: init.method, auth: headers.get("authorization"), body: init.body });
    if (headers.get("authorization") === `Bearer ${TEST_KEY}`) {
      return jsonResponse(
        {
          error: {
            code: 400,
            message: "Invalid request.",
            type: "invalid_request_error",
            metadata: { error_type: "invalid_request", reason: "invalid_request" },
          },
        },
        400,
      );
    }
    return jsonResponse(
      {
        error: {
          code: 401,
          message: "Provide a valid Sybil API key or sign in to Hub.",
          type: "invalid_request_error",
          metadata: { error_type: "authentication", reason: "invalid_api_key" },
        },
      },
      401,
    );
  };
  const plugin = await makePlugin(fetchImpl);

  const ok = await plugin.auth.methods[0].authorize({ apiKey: `  ${TEST_KEY}  ` });
  assert.deepEqual(ok, { type: "success", key: TEST_KEY, metadata: { loginMethod: "api-key" } });
  assert.equal(seen[0].url, `${API_BASE}/chat/completions`);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].auth, `Bearer ${TEST_KEY}`);
  assert.equal(seen[0].body, "{}");

  const refused = await plugin.auth.methods[0].authorize({ key: TEST_KEY_2 });
  assert.equal(refused.type, "failed");
  assert.match(refused.error, /无效|失效/);
  assert.equal(refused.error.includes(TEST_KEY_2), false);

  const offline = await makePlugin(fetchImpl, { validateKeyOnLogin: false });
  const countBefore = seen.length;
  const saved = await offline.auth.methods[0].authorize({ apiKey: TEST_KEY_2 });
  assert.equal(saved.type, "success");
  assert.equal(seen.length, countBefore);

  const noKey = await offline.auth.methods[0].authorize({});
  assert.equal(noKey.type, "failed");

  let calls = 0;
  const network = await makePlugin(async () => {
    calls++;
    throw new Error("fetch failed");
  });
  const tolerated = await network.auth.methods[0].authorize({ key: TEST_KEY });
  assert.equal(tolerated.type, "success");
  assert.equal(calls, 1);
});

test("options normalize base URL, console origin, timeouts and switches from Magpie input", async () => {
  const plugin = await SybilPlugin(
    {
      magpie: {
        options: {
          base_url: "http://127.0.0.1:9/v1",
          console_origin: "http://127.0.0.1:9",
          browser_login_url: "http://127.0.0.1:9/keys",
          timeout_ms: 500,
          validate_key_on_login: false,
          include_non_chat: true,
        },
      },
    },
    {},
  );
  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].api, "http://127.0.0.1:9/v1");

  assert.equal(normalizeOptions({ timeoutMs: 1 }).timeoutMs, 1_000);
  assert.equal(normalizeOptions({ timeoutMs: 999_999 }).timeoutMs, 120_000);
  assert.equal(normalizeOptions({ browserPollMs: 1 }).browserPollMs, 50);
  assert.equal(normalizeOptions({ browserPollMs: 99_999 }).browserPollMs, 10_000);
  assert.equal(normalizeOptions({ browserLoginTimeoutMs: 1 }).browserLoginTimeoutMs, 100);
  assert.equal(normalizeOptions({ browserLoginTimeoutMs: 9_999_999 }).browserLoginTimeoutMs, 900_000);
  assert.equal(normalizeBaseURL("http://127.0.0.1:9/v1"), "http://127.0.0.1:9/v1");
  assert.equal(normalizeBaseURL("https://api.hub.sybil.com/v1/"), BASE);
  assert.throws(() => normalizeBaseURL("not a url"), /不是有效的 URL/);

  const options = _sybil.resolveOptions(
    { magpie: { options: { include_non_chat: true, timeout_ms: 3000 } } },
    { timeoutMs: 5000, validateKeyOnLogin: false },
  );
  assert.equal(options.includeNonChat, true);
  assert.equal(options.timeoutMs, 5000);
  assert.equal(options.validateKeyOnLogin, false);
  assert.equal(_sybil.resolveOptions({ magpie: { options: { timeout_ms: 3000 } } }).timeoutMs, 3000);
  assert.equal(options.consoleOrigin, ORIGIN);
  assert.equal(options.browserLoginUrl, `${ORIGIN}/keys`);
  assert.equal(DEFAULT_OPTIONS.includeNonChat, false);

  const customOrigin = _sybil.normalizeOptions({
    consoleOrigin: "https://console.example",
  });
  assert.equal(customOrigin.consoleOrigin, "https://console.example");
  assert.equal(customOrigin.browserLoginUrl, "https://console.example/keys");

  assert.equal(_sybil.baseURLOf({ metadata: { baseURL: "http://127.0.0.1:7/v1" } }, options), "http://127.0.0.1:7/v1");
  assert.equal(_sybil.baseURLOf({}, options), BASE);
  assert.equal(
    _sybil.consoleOriginOf({ metadata: { consoleOrigin: "http://127.0.0.1:7" } }, options),
    "http://127.0.0.1:7",
  );
  assert.equal(_sybil.consoleOriginOf({}, options), ORIGIN);
});

test("loader returns base URL and key and follows account switches", async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
    return jsonResponse({ ok: true });
  };
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));
  assert.equal(loader.baseURL, API_BASE);
  assert.equal(loader.apiKey, TEST_KEY);
  assert.equal(typeof loader.fetch, "function");

  const response = await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "sybil/zai-org/GLM-5.3-Flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(seen[0].url, `${API_BASE}/chat/completions`);
  assert.equal(seen[0].auth, `Bearer ${TEST_KEY}`);

  setAuth(makeAuth({ key: TEST_KEY_2, metadata: { baseURL: "http://127.0.0.1:9/v1" } }));
  await loader.fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "zai-org/GLM-5.3-Flash", messages: [] }),
  });
  assert.equal(seen[1].url, "http://127.0.0.1:9/v1/chat/completions");
  assert.equal(seen[1].auth, `Bearer ${TEST_KEY_2}`);

  const noAuth = await makePlugin(fetchImpl);
  assert.deepEqual(await noAuth.auth.loader(async () => ({ type: "api", key: "" })), {});
});

test("usage without a console cookie returns the preview notice without network calls", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({ ok: true });
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(calls, 0);
  assert.equal(usage.plan, "Free");
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.windows[0].name, "Sybil 额度");
  assert.equal(usage.windows[0].aside, true);
  assert.match(usage.windows[0].display, /2027-01-01/);
  assert.match(usage.windows[0].display, /浏览器登录/);
  assert.equal(usage.signIn, "kept");

  const missing = await plugin.auth.usage(async () => ({ type: "api", key: "" }));
  assert.match(missing.error, /未登录/);
  assert.equal(calls, 0);

  const failed = await plugin.auth.usage(async () => {
    throw new Error("auth unreadable");
  });
  assert.match(failed.error, /账号失败/);
});
