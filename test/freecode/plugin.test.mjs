import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FreecodePlugin, _freecode } from "../../src/vendors/freecode/index.mjs";
import {
  API_ORIGIN,
  AUTH_ORIGIN,
  ID,
  NPM,
} from "../../src/vendors/freecode/constants.mjs";
import { generateJwk, validJwk } from "../../src/vendors/freecode/dpop.mjs";
import { createFreecodeClient, handleFreecodeResponse } from "../../src/vendors/freecode/gateway.mjs";
import { readDesktopRelay } from "../../src/vendors/freecode/desktop.mjs";

const KEY = "access-token-1";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function sseResponse(chunks, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", ...headers } });
}

async function makeAuth(extra = {}) {
  return {
    type: "oauth",
    access: KEY,
    refresh: "refresh-1",
    expires: Date.now() + 3600_000,
    dpopJwk: await generateJwk(),
    deviceSalt: "0123456789abcdef0123456789abcdef",
    installId: "h1_" + "0".repeat(64),
    timezone: "Asia/Shanghai",
    platform: "win32",
    arch: "x64",
    deviceLabel: "Free Code on Windows",
    ...extra,
  };
}

async function makePlugin(fetchImpl, options = {}) {
  return FreecodePlugin({}, { fetchImpl, desktopRelay: () => null, ...options });
}

test("exports a provider plugin configured for the Anthropic Messages upstream", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "FreeCode");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, `${API_ORIGIN}/api/workspace/inference/v1`);
  assert.equal(cfg.provider[ID].passthrough, true);
  assert.ok(cfg.provider[ID].models.free);
  assert.equal(cfg.provider[ID].models.free.free, true);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.provider.id, ID);
  assert.equal(plugin.auth.methods.length, 1);
  assert.equal(plugin.auth.methods[0].type, "oauth");
  assert.equal(typeof plugin.auth.checkin, "function");
});

test("device flow login polls for the token and derives a per-account device", async () => {
  const jwk = await generateJwk();
  assert.equal(validJwk(jwk), true);
  const calls = [];
  let polls = 0;
  const plugin = await makePlugin(
    async (url, init) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method || "GET", headers: new Headers(init?.headers), body: init?.body });
      if (u === `${AUTH_ORIGIN}/api/auth/device/code`) {
        return jsonResponse({
          device_code: "dev-code-1",
          user_code: "ABCD-1234",
          verification_uri: "https://auth.freecode.sh/device",
          verification_uri_complete: "https://auth.freecode.sh/device?code=ABCD-1234",
          expires_in: 600,
          interval: 1,
        });
      }
      if (u === `${AUTH_ORIGIN}/api/auth/oauth2/token`) {
        polls += 1;
        assert.ok(init.headers.dpop, "token requests carry a DPoP proof");
        if (polls === 1) return jsonResponse({ error: "authorization_pending", code: "authorization_pending" }, 400);
        return jsonResponse({ access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600 });
      }
      if (u === `${API_ORIGIN}/api/auth/get-session`) {
        return jsonResponse({ user: { id: "user-42", name: "Rina", email: "rina@example.com" } });
      }
      throw new Error(`unexpected ${init?.method} ${u}`);
    },
    { pollScale: 0 },
  );
  const flow = await plugin.auth.methods[0].authorize({});
  assert.equal(flow.url, "https://auth.freecode.sh/device?code=ABCD-1234");
  assert.match(flow.instructions, /ABCD-1234/);
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.access, "acc-1");
  assert.equal(result.refresh, "ref-1");
  assert.equal(result.accountId, "user-42");
  assert.equal(result.email, "rina@example.com");
  assert.ok(validJwk(result.dpopJwk));
  assert.equal(/^[0-9a-f]{32}$/.test(result.deviceSalt), true);
  assert.equal(result.installId.startsWith("h1_"), true);
  assert.equal(polls, 2);
});

test("inference pins the URL, adds DPoP/identity headers and unwraps the progress envelope", async () => {
  const calls = [];
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    calls.push({ url: u, headers: new Headers(init.headers), body: init.body });
    if (u.endsWith("/api/workspace/inference/v1/messages")) {
      const envelope = [
        JSON.stringify({ queued: true }),
        JSON.stringify({ status: 200, headers: [["content-type", "text/event-stream"]] }),
        "",
      ].join("\n");
      return sseResponse([`${envelope}event: message_start\ndata: {"type":"message_start"}\n\n`], {
        "content-type": "application/vnd.freecode.inference-progress",
      });
    }
    if (u.endsWith("/api/workspace/account-slots/turn")) return jsonResponse({ ok: true });
    throw new Error(`unexpected ${u}`);
  });
  const loader = await plugin.auth.loader(async () => auth);
  assert.equal(loader.baseURL, `${API_ORIGIN}/api/workspace/inference/v1`);
  const res = await loader.fetch(`${loader.baseURL}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer leak", cookie: "x=1", "x-magpie-run": "1" },
    body: JSON.stringify({ model: "free", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /message_start/);
  const first = calls[0];
  assert.equal(first.url, `${API_ORIGIN}/api/workspace/inference/v1/messages`);
  assert.equal(first.headers.get("authorization"), `DPoP ${KEY}`);
  assert.ok(first.headers.get("dpop"));
  assert.match(first.headers.get("user-agent"), /^opencode\/latest\/.+\/cli$/);
  assert.equal(first.headers.get("x-freecode-desktop-funded-catalog"), "1");
  assert.equal(first.headers.get("x-freecode-surface"), "cli");
  assert.equal(first.headers.get("x-freecode-resumable"), null);
  assert.equal(first.headers.get("x-freecode-resume-id"), null);
  assert.match(first.headers.get("x-freecode-conversation"), /^ses_freecode_chat_[0-9a-f]{32}$/);
  assert.match(first.headers.get("x-freecode-machine-identity"), /^[A-Za-z0-9_-]+$/);
  assert.ok(first.headers.get("x-freecode-account-turn"));
  assert.equal(first.headers.get("cookie"), null);
  assert.equal(first.headers.get("x-magpie-run"), null);
  assert.equal(JSON.parse(first.body).model, "free");
});

test("带工具历史（tool_use/tool_result）的请求直接压平成纯文本，避开上游 403", async () => {
  const bodies = [];
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url, init) => {
    if (String(url).endsWith("/api/workspace/inference/v1/messages")) {
      bodies.push(JSON.parse(init.body));
      return sseResponse(['event: message_start\ndata: {"type":"message_start"}\n\n']);
    }
    throw new Error(`unexpected ${url}`);
  });
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/messages`, {
    method: "POST",
    body: JSON.stringify({
      model: "free",
      max_tokens: 32,
      stream: true,
      messages: [
        { role: "user", content: "读文件" },
        { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "read", input: { path: "a.txt" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "hello" }] },
      ],
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(bodies.length, 1, "带工具历史时不应把原形态发给上游");
  const flat = JSON.stringify(bodies[0].messages);
  assert.ok(!flat.includes('"type":"tool_use"'));
  assert.ok(!flat.includes('"type":"tool_result"'));
  assert.match(flat, /called tool read/);
  assert.match(flat, /hello/);
});

test("不支持的模型路由（403 unsupported_model_route）翻成中文指引且不判登录失效", async () => {
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/api/workspace/inference/v1/messages")) {
      return jsonResponse({ type: "error", error: { type: "invalid_request_error", code: "unsupported_model_route", message: "This model is not available on your account." } }, 403);
    }
    throw new Error(`unexpected ${url}`);
  });
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/messages`, { method: "POST", body: JSON.stringify({ model: "auto", messages: [] }) });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("x-magpie-hint"), "freecode unsupported model route");
  assert.notEqual(res.headers.get("x-magpie-sign-in"), "expired");
  const body = await res.json();
  assert.equal(body.error.code, "unsupported_model_route");
  assert.match(body.error.message, /模型路由/);
  assert.match(body.error.message, /free/);
});

test("inference refreshes an expired access token on 401 and retries once", async () => {
  let auth = await makeAuth({ expires: Date.now() - 1000 });
  let refreshes = 0;
  let inferences = 0;
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u === `${AUTH_ORIGIN}/api/auth/oauth2/token`) {
      refreshes += 1;
      assert.match(String(init.body), /grant_type=refresh_token/);
      return jsonResponse({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 });
    }
    if (u.endsWith("/api/workspace/inference/v1/messages")) {
      inferences += 1;
      if (inferences === 1) return jsonResponse({ error: { code: "invalid_token" } }, 401);
      return sseResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    }
    if (u.endsWith("/api/workspace/account-slots/turn")) return jsonResponse({});
    throw new Error(`unexpected ${u}`);
  };
  const plugin = await FreecodePlugin(
    { client: { auth: { set: async ({ body }) => { auth = body; } } } },
    { fetchImpl },
  );
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/messages`, { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.equal(refreshes, 1);
  assert.equal(inferences, 2);
  assert.equal(auth.access, "acc-2");
});

test("403 device_verification_required registers the device and retries", async () => {
  const seen = [];
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    seen.push(u);
    if (u.endsWith("/api/workspace/inference/v1/messages")) {
      if (seen.filter((x) => x.endsWith("/messages")).length === 1) {
        return jsonResponse({ error: { code: "device_verification_required" } }, 403);
      }
      return sseResponse(["data: done\n\n"]);
    }
    if (u.endsWith("/api/auth/get-session")) return jsonResponse({ user: { id: "u1" } });
    if (u.endsWith("/api/workspace/account-slots/turn")) return jsonResponse({});
    throw new Error(`unexpected ${u}`);
  });
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/messages`, { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.equal(seen.filter((u) => u.endsWith("/api/auth/get-session")).length, 1);
  assert.equal(seen.filter((u) => u.endsWith("/messages")).length, 2);
});

test("errors keep the upstream body with x-magpie-sign-in", async () => {
  const auth = await makeAuth();
  const plugin = await makePlugin(async () => jsonResponse({ error: { code: "invalid_token", message: "unauthorized" } }, 401));
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/messages`, { method: "POST", body: "{}" });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("x-magpie-sign-in"), "expired");

  const plugin403 = await makePlugin(async () => jsonResponse({ code: "desktop_client_required", message: "desktop required" }, 403));
  const loader403 = await plugin403.auth.loader(async () => auth);
  const res403 = await loader403.fetch(`${loader403.baseURL}/messages`, { method: "POST", body: "{}" });
  assert.equal(res403.status, 403);
  assert.equal(res403.headers.get("x-magpie-sign-in"), "kept");
  assert.match(res403.headers.get("x-magpie-hint"), /desktop/);
});

test("usage maps today's ratio and totals into a window", async () => {
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/api/workspace/usage")) {
      return jsonResponse({ usage: { today: { usedRatio: 0.42, resetsAt: 1800000000 }, totals: { tokens: 1234, messages: 5 } } });
    }
    throw new Error(`unexpected ${url}`);
  });
  const usage = await plugin.auth.usage(async () => auth);
  assert.equal(usage.plan, "FreeCode");
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.windows[0].name, "今日额度");
  assert.equal(usage.windows[0].used, 42);
  assert.equal(usage.windows[0].span, 86400);
  assert.equal(usage.display, "1234 tokens · 5 条消息");
});

test("checkin claims the next claimable model voucher", async () => {
  const auth = await makeAuth();
  let claimCalls = 0;
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u.endsWith("/api/workspace/funded-models")) {
      return jsonResponse({
        models: [{ id: "free", label: "DeepSeek 4.1 Flash" }],
        ergoVoucher: { activeVoucher: null, nextClaimableVoucherId: "v-1" },
      });
    }
    if (u.endsWith("/api/workspace/model-vouchers/claim")) {
      claimCalls += 1;
      assert.equal(JSON.parse(init.body).voucherId, "v-1");
      return jsonResponse({ voucher: { status: "active", expiresAt: "2026-12-31T00:00:00Z" } });
    }
    throw new Error(`unexpected ${u}`);
  });
  const result = await plugin.auth.checkin(async () => auth);
  assert.equal(result.outcome, "claimed");
  assert.match(result.message, /2026-12-31/);
  assert.equal(claimCalls, 1);
});

test("checkin is done when a voucher is already active and does not claim again", async () => {
  const auth = await makeAuth();
  let claims = 0;
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/api/workspace/funded-models")) {
      return jsonResponse({ models: [{ id: "free" }], ergoVoucher: { activeVoucher: { id: "a" } } });
    }
    if (String(url).endsWith("/claim")) claims += 1;
    throw new Error(`unexpected ${url}`);
  });
  assert.deepEqual(await plugin.auth.checkin(async () => auth), { outcome: "done", message: "今日模型凭证已领取" });
  assert.equal(claims, 0);
});

test("models come from the funded-models catalogue", async () => {
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url, init) => {
    if (String(url).endsWith("/api/workspace/funded-models")) {
      assert.equal(new Headers(init.headers).get("x-freecode-desktop-funded-catalog"), "1");
      return jsonResponse({ models: [{ id: "free", label: "DeepSeek 4.1 Flash" }, { id: "muse-ember", label: "Muse Ember 1.1" }] });
    }
    throw new Error(`unexpected ${url}`);
  });
  const models = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(models).sort(), ["free", "muse-ember"]);
  assert.equal(models.free.name, "DeepSeek 4.1 Flash");
  assert.equal(models["muse-ember"].api.npm, "@ai-sdk/anthropic");
});

test("auth.refresh rotates the refresh token and reports an invalid grant as expired", async () => {
  const auth = await makeAuth();
  const plugin = await makePlugin(async (url) => {
    if (String(url).endsWith("/api/auth/oauth2/token")) {
      return jsonResponse({ access_token: "acc-9", refresh_token: "ref-9", expires_in: 1800 });
    }
    throw new Error(`unexpected ${url}`);
  });
  const refreshed = await plugin.auth.refresh(auth);
  assert.deepEqual(refreshed, { access: "acc-9", refresh: "ref-9", expires: refreshed.expires });
  assert.ok(refreshed.expires > Date.now());

  const bad = await makePlugin(async () => jsonResponse({ code: "invalid_grant", message: "refresh expired" }, 400));
  await assert.rejects(() => bad.auth.refresh(auth), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("unknown account (no auth) yields an empty loader and the plugin stays usable", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const loader = await plugin.auth.loader(async () => null);
  assert.deepEqual(loader, {});
  const models = await plugin.provider.models({ models: { keep: { id: "keep" } } }, { auth: null });
  assert.deepEqual(models, { keep: { id: "keep" } });
});

test("终端暂停与桌面端校验的上游错误翻成中文提示且不判登录失效", async () => {
  const paused = await handleFreecodeResponse(
    jsonResponse({ type: "error", error: { type: "api_error", code: "client_update_required", message: "The freecode terminal is paused." } }, 409),
  );
  assert.equal(paused.status, 409);
  assert.equal(paused.headers.get("x-magpie-hint"), "freecode terminal paused");
  assert.notEqual(paused.headers.get("x-magpie-sign-in"), "expired");
  const pausedBody = await paused.json();
  assert.equal(pausedBody.error.code, "client_update_required");
  assert.match(pausedBody.error.message, /暂停终端版/);
  assert.match(pausedBody.error.message, /freecode\.sh\/download/);

  const desktop = await handleFreecodeResponse(
    jsonResponse({ code: "desktop_client_required", message: "Open the latest Freecode Desktop app and sign in to continue." }, 403),
  );
  assert.equal(desktop.headers.get("x-magpie-hint"), "freecode requires desktop client");
  assert.notEqual(desktop.headers.get("x-magpie-sign-in"), "expired");
  assert.match((await desktop.json()).error.message, /桌面端/);

  const other = await handleFreecodeResponse(jsonResponse({ error: { code: "rate_limited" } }, 429));
  assert.equal(other.headers.get("x-magpie-sign-in"), "kept");
  assert.deepEqual(await other.json(), { error: { code: "rate_limited" } });
});

test("desktop relay is discovered only for the signed-in account on a loopback origin", () => {
  const home = mkdtempSync(join(tmpdir(), "freecode-desktop-"));
  try {
    const root = join(home, ".freecode", "native", "desktop");
    mkdirSync(join(root, "config", "opencode"), { recursive: true });
    writeFileSync(join(root, "engine-owner.json"), JSON.stringify({ subject: "acc-1" }));
    writeFileSync(
      join(root, "config", "opencode", "opencode.json"),
      JSON.stringify({
        plugins: [{ package: "tui-v2", options: { relayOrigin: "http://127.0.0.1:55386", relayKey: "relay-key-1" } }],
        providers: { freecode: { settings: { baseURL: "http://127.0.0.1:55386/v1", apiKey: "relay-key-1" } } },
      }),
    );
    assert.deepEqual(readDesktopRelay({ home, accountId: "acc-1" }), {
      origin: "http://127.0.0.1:55386",
      key: "relay-key-1",
      subject: "acc-1",
    });
    assert.equal(readDesktopRelay({ home, accountId: "acc-2" }), null);
    assert.equal(readDesktopRelay({ home, accountId: "" }), null);
    writeFileSync(
      join(root, "config", "opencode", "opencode.json"),
      JSON.stringify({ plugins: [{ options: { relayOrigin: "http://10.0.0.8:55386", relayKey: "relay-key-1" } }] }),
    );
    assert.equal(readDesktopRelay({ home, accountId: "acc-1" }), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("inference goes through the desktop relay when it belongs to the account", async () => {
  const calls = [];
  const auth = await makeAuth({ accountId: "acc-1" });
  const client = createFreecodeClient({
    getAuth: async () => auth,
    persist: async () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
      return sseResponse(['event: message_start\ndata: {"type":"message_start"}\n\n']);
    },
    readOptions: () => ({ timeoutMs: 5000 }),
    desktopRelay: ({ accountId }) =>
      accountId === "acc-1" ? { origin: "http://127.0.0.1:55386", key: "relay-key-1", subject: "acc-1" } : null,
  });
  const res = await client.inference(`${API_ORIGIN}/api/workspace/inference/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer leak", "user-agent": "Anthropic/JS 0.70.0", "x-magpie-run": "1" },
    body: JSON.stringify({ model: "free", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /message_start/);
  assert.equal(calls.length, 1);
  const first = calls[0];
  assert.equal(first.url, "http://127.0.0.1:55386/v1/messages");
  assert.equal(first.headers.get("x-api-key"), "relay-key-1");
  assert.equal(first.headers.get("authorization"), null);
  assert.equal(first.headers.get("x-magpie-run"), null);
  assert.match(first.headers.get("user-agent"), /^opencode\/latest\/.+\/cli$/);
  assert.match(first.headers.get("x-freecode-conversation"), /^ses_freecode_magpie_[0-9a-f]{32}$/);
  assert.match(first.headers.get("x-freecode-conversation-created-at"), /^\d+$/);
  assert.equal(JSON.parse(first.body).model, "free");
});

test("inference falls back to the direct API when the desktop relay is missing or unreachable", async () => {
  const auth = await makeAuth({ accountId: "acc-1" });
  const direct = [];
  const client = createFreecodeClient({
    getAuth: async () => auth,
    persist: async () => {},
    fetchImpl: async (url, init) => {
      direct.push({ url: String(url), headers: new Headers(init.headers) });
      return jsonResponse({ error: { code: "client_update_required", message: "The freecode terminal is paused." } }, 409);
    },
    readOptions: () => ({ timeoutMs: 5000 }),
    desktopRelay: () => null,
  });
  const res = await client.inference(`${API_ORIGIN}/api/workspace/inference/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "free", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 409);
  assert.equal(direct[0].url, `${API_ORIGIN}/api/workspace/inference/v1/messages`);
  assert.equal(direct[0].headers.get("authorization"), `DPoP ${KEY}`);

  const closed = [];
  const fallback = createFreecodeClient({
    getAuth: async () => auth,
    persist: async () => {},
    fetchImpl: async (url) => {
      const u = String(url);
      closed.push(u);
      if (u.startsWith("http://127.0.0.1:55386")) throw new TypeError("fetch failed");
      return jsonResponse({ error: { code: "client_update_required", message: "The freecode terminal is paused." } }, 409);
    },
    readOptions: () => ({ timeoutMs: 5000 }),
    desktopRelay: () => ({ origin: "http://127.0.0.1:55386", key: "relay-key-1", subject: "acc-1" }),
  });
  const res2 = await fallback.inference(`${API_ORIGIN}/api/workspace/inference/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "free", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res2.status, 409);
  assert.equal(closed[0], "http://127.0.0.1:55386/v1/messages");
  assert.equal(closed[1], `${API_ORIGIN}/api/workspace/inference/v1/messages`);
});
