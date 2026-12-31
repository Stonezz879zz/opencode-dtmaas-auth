import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import opencode2, * as opencode2Module from "../../opencode2.mjs";
import * as opencode from "../../opencode.mjs";
import RootDefault, {
  MegaseekPlugin as RootMegaseekPlugin,
  DtmaasPlugin,
  _megaseek as rootMegaseek,
} from "../../index.mjs";
import { MegaseekPlugin, _megaseek } from "../../src/vendors/megaseek/index.mjs";
import {
  AUTH_OPTION_SPECS,
  BASE,
  CHAT_MODEL,
  DEFAULT_OPTIONS,
  ICON,
  ID,
  KEYS_URL,
  MAX_CONCURRENCY,
  NAME,
  NPM,
  WEBSITE,
} from "../../src/vendors/megaseek/constants.mjs";
import { normalizeBaseURL, normalizeOptions } from "../../src/vendors/megaseek/config.mjs";
import {
  API_BASE,
  TEST_KEY,
  TEST_KEY_2,
  jsonResponse,
  makeAuth,
  makeLoader,
  makePlugin,
  tempStateFile,
} from "./helpers.mjs";

const ICON_RE = /^data:image\/svg\+xml;base64,/;

function packageJson() {
  return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
}

test("one package exports all six provider plugin functions", () => {
  assert.equal(typeof MegaseekPlugin, "function");
  assert.equal(RootMegaseekPlugin, MegaseekPlugin);
  assert.equal(rootMegaseek, _megaseek);
  assert.equal(RootDefault, DtmaasPlugin);
  assert.deepEqual(Object.keys(opencode).sort(), ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"]);
  assert.equal("default" in opencode, false);
  assert.equal(typeof opencode2, "object");
  assert.equal(typeof opencode2.setup, "function");
  assert.equal(opencode2Module.default, opencode2);
});

test("MegaSeek metadata and default options are wired into package.json", () => {
  const pkg = packageJson();
  assert.equal(pkg.version, "0.10.3");
  assert.match(pkg.description, /MegaSeek/);
  assert.match(pkg.magpie.summary.zh, /MegaSeek/);
  assert.match(pkg.magpie.summary.en, /MegaSeek/);
  assert.equal(pkg.magpie.name, "大模型插件提供商");
  assert.equal(pkg.magpie.options.seed_usage, true);
  assert.equal(Buffer.byteLength(pkg.magpie.name, "utf8") <= 80, true);
  for (const language of ["zh", "en"]) {
    assert.equal(Buffer.byteLength(pkg.magpie.summary[language], "utf8") <= 300, true);
    assert.equal(pkg.magpie.summary[language].includes("\n"), false);
  }
  assert.match(pkg.magpie.icon, ICON_RE);
  assert.equal(pkg.keywords.includes("megaseek"), true);
});

test("config declares megaseek with builtin catalog and preserves user config", async () => {
  const plugin = await makePlugin(jsonResponse);
  const cfg = { provider: {} };
  await plugin.config(cfg);

  const provider = cfg.provider[ID];
  assert.equal(ID, "megaseek");
  assert.equal(provider.name, "MegaSeek");
  assert.equal(provider.npm, NPM);
  assert.equal(provider.api, API_BASE);
  assert.equal(provider.website, WEBSITE);
  assert.equal(provider.keysUrl, KEYS_URL);
  const model = provider.models[CHAT_MODEL];
  assert.ok(model);
  assert.equal(model.id, "deepseek-v4.1-flash");
  assert.deepEqual(model.limit, { context: 200_000, output: 65_536 });
  assert.equal(model.tool_call, true);
  assert.equal(model.attachment, false);
  assert.deepEqual(model.modalities, { input: ["text"], output: ["text"] });
  assert.equal(model.api.url, API_BASE);

  const mine = { name: "我的 MegaSeek", models: { custom: { name: "custom" } } };
  const kept = { provider: { [ID]: mine } };
  await plugin.config(kept);
  assert.equal(kept.provider[ID], mine);
});

test("auth hook declares one API-key method with concurrency 3 and seed_usage option", async () => {
  const plugin = await makePlugin(jsonResponse);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.auth.icon, ICON);
  assert.match(plugin.auth.icon, ICON_RE);
  assert.equal(plugin.auth.keysUrl, KEYS_URL);
  assert.equal(plugin.auth.maxConcurrency, MAX_CONCURRENCY);
  assert.equal(plugin.auth.maxConcurrency, 3);
  assert.deepEqual(plugin.auth.options, AUTH_OPTION_SPECS);
  assert.equal(AUTH_OPTION_SPECS[0].key, "seed_usage");
  assert.equal(AUTH_OPTION_SPECS[0].default, true);
  assert.equal(plugin.provider.id, ID);

  assert.equal(plugin.auth.methods.length, 1);
  const [method] = plugin.auth.methods;
  assert.equal(method.type, "api");
  assert.match(method.label, /MegaSeek API Key/);
  assert.deepEqual(method.prompts.map((prompt) => prompt.key), ["key"]);
  assert.equal(method.prompts[0].type, "password");
  assert.equal(typeof method.authorize, "function");
});

test("API-key login validates locally and checks /models only when enabled", async () => {
  const prompt = (await makePlugin(jsonResponse)).auth.methods[0].prompts[0];
  assert.equal(prompt.validate(TEST_KEY), undefined);
  assert.equal(prompt.validate(TEST_KEY_2), undefined);
  assert.match(prompt.validate(""), /不能为空/);
  assert.match(prompt.validate("msk-a b"), /单行|空格/);
  assert.match(prompt.validate("x".repeat(5000)), /过长/);

  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization") });
    if (String(url).endsWith("/models")) return jsonResponse({ data: [{ id: CHAT_MODEL }] });
    return jsonResponse({ ok: true });
  };
  const plugin = await makePlugin(fetchImpl);

  const ok = await plugin.auth.methods[0].authorize({ key: `  ${TEST_KEY}  ` });
  assert.deepEqual(ok, { type: "success", key: TEST_KEY, metadata: { loginMethod: "api-key" } });
  assert.equal(seen[0].url, `${API_BASE}/models`);
  assert.equal(seen[0].auth, `Bearer ${TEST_KEY}`);

  const offline = await makePlugin(fetchImpl, { validateKeyOnLogin: false });
  const countBefore = seen.length;
  const saved = await offline.auth.methods[0].authorize({ apiKey: TEST_KEY_2 });
  assert.equal(saved.type, "success");
  assert.equal(saved.key, TEST_KEY_2);
  assert.equal(seen.length, countBefore);

  assert.match((await plugin.auth.methods[0].authorize({ key: " " })).error, /不能为空/);
  assert.match((await plugin.auth.methods[0].authorize("msk-has space")).error, /单行|空格/);
});

test("API-key login rejects 401/403 from /models and tolerates network failures", async () => {
  const rejecting = await makePlugin(async () =>
    jsonResponse({ error: { code: "invalid_api_key", message: "Incorrect API key provided." } }, 401),
  );
  const refused = await rejecting.auth.methods[0].authorize({ key: TEST_KEY });
  assert.equal(refused.type, "failed");
  assert.match(refused.error, /无效|失效/);
  assert.equal(refused.error.includes(TEST_KEY), false);

  let calls = 0;
  const offline = await makePlugin(async () => {
    calls++;
    throw new Error("fetch failed");
  });
  const saved = await offline.auth.methods[0].authorize({ key: TEST_KEY });
  assert.equal(saved.type, "success");
  assert.equal(calls, 1);

  const noKey = await offline.auth.methods[0].authorize({});
  assert.equal(noKey.type, "failed");
});

test("options normalize base URL, timeout, and boolean switches from Magpie input", async () => {
  const plugin = await MegaseekPlugin(
    { magpie: { options: { seed_usage: false, base_url: "http://127.0.0.1:9/v1", timeout_ms: 500, validate_key_on_login: false } } },
    {},
  );
  const cfg = { provider: {} };
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].api, "http://127.0.0.1:9/v1");
  assert.equal(normalizeOptions({ timeoutMs: 1 }).timeoutMs, 1_000);
  assert.equal(normalizeOptions({ timeoutMs: 999_999 }).timeoutMs, 120_000);
  assert.equal(normalizeBaseURL("http://127.0.0.1:9/v1"), "http://127.0.0.1:9/v1");
  assert.equal(normalizeBaseURL("https://api.megaseek.dev/v1/"), BASE);
  assert.throws(() => normalizeBaseURL("not a url"), /不是有效的 URL/);

  const options = _megaseek.resolveOptions(
    { magpie: { options: { seed_usage: false } } },
    { timeoutMs: 3000, seedUsage: true },
  );
  assert.equal(options.seedUsage, true);
  assert.equal(options.timeoutMs, 3000);
});

test("loader returns base URL and key and follows account switches", async () => {
  const fetchImpl = async () => jsonResponse({ ok: true });
  const { loader, setAuth } = await makeLoader(fetchImpl, makeAuth({ key: TEST_KEY }));
  assert.equal(loader.baseURL, API_BASE);
  assert.equal(loader.apiKey, TEST_KEY);
  assert.equal(typeof loader.fetch, "function");

  setAuth(makeAuth({ key: TEST_KEY_2, metadata: { baseURL: "http://127.0.0.1:9/v1" } }));
  assert.equal(loader.apiKey, TEST_KEY);

  const noAuth = await makePlugin(fetchImpl);
  assert.deepEqual(await noAuth.auth.loader(async () => ({ type: "api", key: "" })), {});
});

test("usage seeds once with a minimal chat and surfaces official figures", async () => {
  const stateFile = tempStateFile();
  const reset = Math.floor(Date.UTC(2030, 0, 1, 0, 0, 0) / 1000);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body });
    return jsonResponse(
      { id: "chatcmpl-seed", choices: [], usage: { total_tokens: 123 } },
      200,
      {
        "x-quota-limit": "100000000",
        "x-quota-used": "1000",
        "x-quota-remaining": "99999000",
        "x-quota-reset": String(reset),
      },
    );
  };
  const plugin = await makePlugin(fetchImpl, { stateFile });
  const auth = makeAuth();
  const usage = await plugin.auth.usage(async () => auth);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${API_BASE}/chat/completions`);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, CHAT_MODEL);
  assert.equal(body.max_tokens, 1);
  assert.equal(body.stream, false);

  assert.equal(usage.plan, "Free");
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.windows[0].limit, 100_000_000);
  assert.equal(usage.windows[0].amount, 1123);
  assert.equal(usage.windows[0].unit, "tokens");
  assert.equal(usage.windows[0].resetsAt, new Date(reset * 1000).toISOString());

  // A second read uses the ledger and sends no probe.
  const again = await plugin.auth.usage(async () => auth);
  assert.equal(calls.length, 1);
  assert.equal(again.windows[0].amount, 1123);

  // seed_usage=false shows the placeholder window without touching the network.
  const offState = tempStateFile();
  let offCalls = 0;
  const off = await makePlugin(
    async () => {
      offCalls++;
      return jsonResponse({ ok: true });
    },
    { stateFile: offState, seedUsage: false },
  );
  const placeholder = await off.auth.usage(async () => auth);
  assert.equal(offCalls, 0);
  assert.equal(placeholder.plan, "Free");
  assert.equal(placeholder.windows.length, 1);
  assert.match(placeholder.windows[0].display, /1 亿|100/);
  assert.equal("used" in placeholder.windows[0], false);
});

test("usage reports missing sign-in without touching the network", async () => {
  let calls = 0;
  const plugin = await makePlugin(async () => {
    calls++;
    return jsonResponse({ ok: true });
  });
  const usage = await plugin.auth.usage(async () => ({ type: "api", key: "" }));
  assert.match(usage.error, /未登录/);
  assert.equal(calls, 0);
  const failed = await plugin.auth.usage(async () => {
    throw new Error("auth unreadable");
  });
  assert.match(failed.error, /账号失败/);
});
