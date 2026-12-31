import assert from "node:assert/strict";
import test from "node:test";
import * as pkg from "../../index.mjs";
import * as opencode from "../../opencode.mjs";
import * as api from "../../src/vendors/qwenwork/index.mjs";
import { CN, INTL, REFRESH_CN, REFRESH_INTL, makeAuth, startFakeGateway } from "./helpers.mjs";

const PLUGIN_FUNCTIONS = ["AutoClawCnPlugin","AutoClawPlugin","BailianPlugin","BosagentPlugin","CodeartsPlugin","DevecoPlugin","DtmaasPlugin","FreecodePlugin","InkstonePlugin","MegaseekPlugin","MiniMaxCodeGlobalPlugin","MiniMaxCodePlugin","PhanthycodePlugin","QiniuPlugin","QwenworkIntlPlugin","QwenworkPlugin","RaccoonPlugin","ScnetPlugin","SenseNovaPlugin","SybilPlugin","TokenhubPlugin","TraeCnPlugin","TraeGlobalPlugin","WorkBuddyAIPlugin","WorkBuddyPlugin","WpsLingxiPlugin","ZenFreePlugin","ZhipuPlugin","ZhipuQingyanPlugin"];

const PROVIDERS = ["dtmaas","tokenhub","zhipuai","zhipu-qingyan","bailian","megaseek","sybil","qwenwork","qwenwork-intl","sensenova","freecode","scnet","wps-lingxi","trae-cn","trae-global","opencode-zen-free","qiniu","minimax-code","minimax-code-global","inkstone","raccoon","autoclaw","autoclaw-cn","workbuddy","workbuddy-ai","deveco","phanthycode","codearts"];

test("exports 28 plugin functions and 28 providers", async () => {
  for (const name of PLUGIN_FUNCTIONS) {
    assert.equal(typeof pkg[name], "function", `index.${name}`);
    assert.equal(typeof opencode[name], "function", `opencode.${name}`);
  }
  assert.equal(Object.keys(opencode).length, PLUGIN_FUNCTIONS.length);
  assert.ok(pkg._qwenwork);

  const configs = {};
  for (const name of PLUGIN_FUNCTIONS) {
    const plugin = await opencode[name]({}, {});
    await plugin?.config?.(configs);
  }
  for (const id of PROVIDERS) {
    assert.equal(typeof configs.provider[id]?.name, "string", id);
  }
});

test("domestic and international sites have distinct presets", () => {
  assert.equal(CN.provider, "qwenwork");
  assert.equal(INTL.provider, "qwenwork-intl");
  assert.equal(CN.gateway, "https://gateway.qwenwork.cn");
  assert.equal(INTL.gateway, "https://gateway.qwenwork.ai");
  assert.notEqual(CN.clientId, INTL.clientId);
  assert.notEqual(CN.redirectUri, INTL.redirectUri);
  assert.notEqual(CN.cosyVersion, INTL.cosyVersion);
  const qw = api._qwenwork;
  assert.deepEqual(
    qw.fallbackModels(CN.id).map((m) => m.key),
    ["pro", "flash", "frontier-1", "qwen3.8-max-preview"],
  );
  assert.deepEqual(
    qw.fallbackModels(INTL.id).map((m) => m.key),
    ["qwork-advanced", "qwork-auto", "qwork-ultimate"],
  );
  assert.equal(qw.normalizeSiteId("global"), "intl");
  assert.equal(qw.normalizeSiteId("qwenwork-intl"), "intl");
  assert.equal(qw.normalizeSiteId("qwenwork"), "cn");
  assert.equal(qw.siteIdOfProvider("qwenwork-intl"), "intl");
});

test("options normalize timeouts and allow loopback gateway override", () => {
  const qw = api._qwenwork;
  const opts = qw.resolveOptions({}, { base_url: "http://127.0.0.1:9000", timeout_ms: 5000, poll_ms: 100 }, "cn");
  assert.equal(opts.baseURL, "http://127.0.0.1:9000");
  assert.equal(opts.timeoutMs, 5000);
  assert.equal(opts.pollMs, 500);
  assert.equal(qw.gatewayOf({}, opts, "cn"), "http://127.0.0.1:9000");
  assert.equal(qw.gatewayOf({ metadata: { baseURL: "http://127.0.0.1:7777" } }, opts, "intl"), "http://127.0.0.1:7777");
  assert.throws(() => qw.resolveOptions({}, { base_url: "http://example.com" }, "cn"), /https/);
});

test("both providers keep independent auth and can stay signed in simultaneously", async () => {
  const cnFake = await startFakeGateway();
  const intlFake = await startFakeGateway({ site: "intl" });
  try {
    const store = new Map();
    const cnPlugin = await api.QwenworkPlugin({}, { fetchImpl: fetch, base_url: cnFake.baseURL, poll_ms: 100 });
    const intlPlugin = await api.QwenworkIntlPlugin({}, { fetchImpl: fetch, base_url: intlFake.baseURL, poll_ms: 100 });

    const cnMethod = cnPlugin.auth.methods[0];
    const intlMethod = intlPlugin.auth.methods[0];
    assert.equal(cnPlugin.auth.provider, "qwenwork");
    assert.equal(intlPlugin.auth.provider, "qwenwork-intl");
    assert.equal(cnMethod.type, "oauth");
    assert.equal(intlMethod.type, "oauth");

    const cnLogin = await cnMethod.authorize({});
    const intlLogin = await intlMethod.authorize({});
    assert.match(cnLogin.url, /client_id=e883ade2/);
    assert.match(cnLogin.url, /redirect_uri=qwenwork-cn%3A%2F%2F/);
    assert.match(intlLogin.url, /client_id=cc65e5fc/);
    assert.match(intlLogin.url, /redirect_uri=qwenwork%3A%2F%2F/);

    const cnResult = await cnLogin.callback();
    const intlResult = await intlLogin.callback();
    assert.equal(cnResult.type, "success");
    assert.equal(intlResult.type, "success");
    assert.equal(cnResult.metadata.siteId, "cn");
    assert.equal(intlResult.metadata.siteId, "intl");
    assert.ok(cnResult.metadata.machineId);
    assert.ok(intlResult.metadata.machineId);

    // Magpie stores one auth record per provider id, so neither login overwrites the other.
    store.set("qwenwork", { type: "api", key: cnResult.key, metadata: cnResult.metadata });
    store.set("qwenwork-intl", { type: "api", key: intlResult.key, metadata: intlResult.metadata });
    const cnLoader = await cnPlugin.auth.loader(() => Promise.resolve(store.get("qwenwork")));
    const intlLoader = await intlPlugin.auth.loader(() => Promise.resolve(store.get("qwenwork-intl")));
    assert.equal(cnLoader.baseURL, cnFake.baseURL + "/v1");
    assert.equal(intlLoader.baseURL, intlFake.baseURL + "/v1");
    assert.notEqual(cnLoader.apiKey, intlLoader.apiKey);
  } finally {
    await cnFake.close();
    await intlFake.close();
  }
});

test("expired token refreshes once and persists rotated refresh token", async () => {
  const fake = await startFakeGateway();
  try {
    const sets = [];
    const client = { auth: { set: async (payload) => sets.push(payload) } };
    const auth = makeAuth("expired-token", CN, "machine-a", {
      refreshToken: REFRESH_CN,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const plugin = await api.QwenworkPlugin({ client }, { fetchImpl: fetch, base_url: fake.baseURL });
    const loader = await plugin.auth.loader(() => Promise.resolve(auth));
    const res = await loader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwenwork/flash", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(fake.state.refreshes, 1);
    assert.equal(sets.length, 1);
    assert.equal(sets[0].body.key, "cn-refreshed-token");
    assert.equal(sets[0].body.metadata.refreshToken, "cn-refreshed-v2");
  } finally {
    await fake.close();
  }
});

test("international refresh uses the international gateway and token", async () => {
  const fake = await startFakeGateway();
  try {
    const auth = makeAuth("expired-intl", INTL, "machine-b", {
      refreshToken: REFRESH_INTL,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const plugin = await api.QwenworkIntlPlugin({}, { fetchImpl: fetch, base_url: fake.baseURL });
    const loader = await plugin.auth.loader(() => Promise.resolve(auth));
    const res = await loader.fetch(`${fake.baseURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwenwork-intl/qwork-auto", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(fake.state.refreshes, 1);
    assert.equal(JSON.parse(fake.state.requests.find((r) => r.path === "/api/v1/deviceToken/refresh").body).refresh_token, REFRESH_INTL);
  } finally {
    await fake.close();
  }
});
