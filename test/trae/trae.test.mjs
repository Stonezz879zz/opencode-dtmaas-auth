import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";

import { TraeCnPlugin, TraeGlobalPlugin, _trae } from "../../src/vendors/trae/index.mjs";
import { ICON, NPM, SITES } from "../../src/vendors/trae/constants.mjs";
import { _v5, v5Body, v5Parts, v5Seal } from "../../src/vendors/trae/v5.mjs";

const CN = SITES["trae-cn"];
const GLOBAL = SITES["trae-global"];

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function makeAuth(site, extra = {}) {
  return {
    type: "oauth",
    access: "jwt-access-1",
    refresh: "refresh-1",
    expires: Date.now() + 3600_000,
    uid: "uid-1001",
    name: "Test User",
    deviceId: site.id === "trae-cn" ? "123456789012345" : "1234567890123456781",
    machineId: site.id === "trae-cn" ? "a".repeat(64) : "b".repeat(32),
    accountId: "Test User",
    ...extra,
  };
}

test("registers both Trae providers with models and two login methods", async () => {
  for (const [pluginFn, site] of [[TraeCnPlugin, CN], [TraeGlobalPlugin, GLOBAL]]) {
    const plugin = await pluginFn({}, { fetchImpl: async () => jsonResponse({}) });
    const cfg = {};
    await plugin.config(cfg);
    assert.equal(cfg.provider[site.id].name, site.name);
    assert.equal(cfg.provider[site.id].npm, NPM);
    assert.equal(cfg.provider[site.id].api, site.hosts.api);
    assert.equal(cfg.provider[site.id].website, site.hosts.web);
    assert.ok(cfg.provider[site.id].models["deepseek-v4.1-flash"]);
    assert.equal(plugin.auth.provider, site.id);
    assert.equal(plugin.provider.id, site.id);
    assert.equal(plugin.auth.methods.length, 2);
    assert.equal(typeof plugin.auth.checkin, "function");
    assert.equal(typeof plugin.auth.usage, "function");
    assert.equal(typeof plugin.auth.refresh, "function");
  }
  assert.equal(ICON.startsWith("data:image/svg+xml;base64,"), true);
});

test("device shapes match each realm and are stable per account", () => {
  const cn = _trae.newDevice(CN);
  assert.match(cn.deviceId, /^\d{15}$/);
  assert.match(cn.machineId, /^[0-9a-f]{64}$/);
  const global = _trae.newDevice(GLOBAL);
  assert.match(global.deviceId, /^\d{19}$/);
  assert.match(global.machineId, /^[0-9a-f]{32}$/);

  const legacy = { deviceId: "1234567890123456", machineId: "c".repeat(32), uid: "u1" };
  const converted = _trae.chatDevice(legacy, CN);
  assert.match(converted.deviceId, /^\d{15}$/);
  assert.match(converted.machineId, /^[0-9a-f]{64}$/);
  assert.equal(_trae.chatDevice(legacy, CN).deviceId, converted.deviceId);
  assert.equal(_trae.chatDevice(legacy, CN).machineId, converted.machineId);
  assert.equal(_trae.chatDevice(legacy, GLOBAL), legacy);
  assert.equal(_trae.ugDevice({ deviceId: "123456789012345", uid: "u" }), "123456789012345");
});

test("browser sign-in returns the official authorization URL and completes via the loopback callback", async () => {
  const calls = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body });
        if (String(url).endsWith("/trae/api/v3/oauth/ExchangeToken")) {
          return jsonResponse({ Result: { Token: "bound-token", RefreshToken: "refresh-1", TokenExpireAt: Date.now() + 7200_000 } });
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const flow = await plugin.auth.methods[0].authorize({}, {});
  assert.equal(flow.opened, true);
  const url = new URL(flow.url);
  assert.equal(url.origin, "https://www.trae.cn");
  assert.equal(url.pathname, "/authorization");
  assert.equal(url.searchParams.get("client_id"), "ono9krqynydwx5");
  assert.equal(url.searchParams.get("auth_from"), "solo");
  const callback = new URL(url.searchParams.get("auth_callback_url"));
  assert.equal(callback.hostname, "127.0.0.1");
  assert.equal(callback.pathname, "/authorize");

  const userJwt = JSON.stringify({ Token: "page-token", RefreshToken: "refresh-1", TokenExpireAt: Date.now() + 3600_000 });
  const userInfo = JSON.stringify({ UserID: "uid-1001", ScreenName: "Test User" });
  const cb = new URL(callback.href);
  cb.searchParams.set("userJwt", userJwt);
  cb.searchParams.set("userInfo", userInfo);
  const res = await fetch(cb);
  assert.equal(res.status, 200);
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.uid, "uid-1001");
  assert.equal(result.access, "bound-token");
  assert.match(result.deviceId, /^\d{15}$/);
  assert.match(result.machineId, /^[0-9a-f]{64}$/);
  assert.ok(calls.some((c) => c.url.endsWith("/trae/api/v3/oauth/ExchangeToken")));
});

test("pasted-token sign-in exchanges tokens and keeps the account device", async () => {
  const plugin = await TraeGlobalPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/cloudide/api/v3/trae/oauth/ExchangeToken")) {
          return jsonResponse({ Result: { Token: "exchanged-token", UserID: "uid-7", ScreenName: "Global User" } });
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const flow = await plugin.auth.methods[1].authorize({ refresh: "refresh-global", uid: "uid-7" });
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.access, "exchanged-token");
  assert.equal(result.uid, "uid-7");
  assert.match(result.deviceId, /^\d{19}$/);
  assert.match(result.machineId, /^[0-9a-f]{32}$/);
});

test("auth.refresh renews through the device-bound endpoint and marks invalid refresh as expired", async () => {
  const auth = makeAuth(CN);
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/trae/api/v3/oauth/ExchangeToken")) {
          const body = JSON.parse(init.body);
          assert.ok(body.DeviceInfo.DeviceID);
          assert.ok(body.DeviceProof.Signature);
          return jsonResponse({ Result: { Token: "renewed-token", TokenExpireAt: Date.now() + 3600_000 } });
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const next = await plugin.auth.refresh(auth);
  assert.equal(next.access, "renewed-token");
  assert.equal(next.refresh, "refresh-1");
  assert.ok(next.expires > Date.now());

  const bad = await TraeGlobalPlugin(
    {},
    { fetchImpl: async () => jsonResponse({ error: { message: "refresh token expired" } }, 401) },
  );
  await assert.rejects(() => bad.auth.refresh(makeAuth(GLOBAL)), (error) => {
    assert.equal(error.signIn, "expired");
    return true;
  });
});

test("usage maps Trae CN credits packs and Trae Global dollar entitlements", async () => {
  const cnPlugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        assert.match(String(url), /ide_user_ent_usage$/);
        assert.equal(new Headers(init.headers).get("authorization"), "Cloud-IDE-JWT jwt-access-1");
        return jsonResponse({
          user_entitlement_pack_list: [
            { entitlement_base_info: { quota: { credits_limit: 1000 }, end_time: Date.now() + 86400_000, product_type: 0, charge_amount: 0 }, usage: { credits_amount: 250 } },
          ],
        });
      },
    },
  );
  const cn = await cnPlugin.auth.usage(async () => makeAuth(CN));
  assert.equal(cn.windows.length, 1);
  assert.equal(cn.windows[0].name, "Credits");
  assert.equal(cn.windows[0].used, 25);
  assert.equal(cn.windows[0].amount, 250);
  assert.equal(cn.windows[0].limit, 1000);
  assert.equal(cn.windows[0].unit, "credits");
  assert.equal(cn.windows[0].free, true);

  const globalPlugin = await TraeGlobalPlugin(
    {},
    {
      fetchImpl: async () =>
        jsonResponse({
          user_entitlement_pack_list: [
            { display_desc: "Pro", entitlement_base_info: { quota: { basic_usage_limit: 20, bonus_usage_limit: 5 }, end_time: Date.now() + 86400_000 }, usage: { basic_usage_amount: 4, bonus_usage_amount: 1 } },
          ],
        }),
    },
  );
  const global = await globalPlugin.auth.usage(async () => makeAuth(GLOBAL));
  assert.equal(global.plan, "Pro");
  assert.equal(global.windows[0].name, "Dollar Usage");
  assert.equal(global.windows[0].amount, 5);
  assert.equal(global.windows[0].limit, 25);
  assert.equal(global.windows[0].used, 20);
  assert.equal(global.windows[0].unit, "usd");

  const expiredPlugin = await TraeCnPlugin({}, { fetchImpl: async () => jsonResponse({ code: 1001, message: "not logged in" }) });
  const expired = await expiredPlugin.auth.usage(async () => makeAuth(CN));
  assert.equal(expired.signIn, "expired");
});

test("daily check-in claims Trae CN credits and reports idempotent outcomes", async () => {
  let checkedIn = false;
  const calls = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        const u = String(url);
        calls.push(u);
        assert.match(new Headers(init.headers).get("x-device-id"), /^\d{15}$/);
        if (u.endsWith("/checkin_credits/status")) {
          return jsonResponse({ code: "0", enable: true, checked_in: checkedIn, credits: checkedIn ? 100 : 0 });
        }
        if (u.endsWith("/checkin_credits/claim")) {
          assert.equal(JSON.parse(init.body).req_source, 1);
          checkedIn = true;
          return jsonResponse({ code: "0" });
        }
        throw new Error(`unexpected ${u}`);
      },
    },
  );
  const result = await plugin.auth.checkin(async () => makeAuth(CN));
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 100);
  assert.ok(calls.filter((u) => u.endsWith("/status")).length >= 2);
  const again = await plugin.auth.checkin(async () => makeAuth(CN));
  assert.equal(again.outcome, "done");
  assert.equal(again.credit, 100);

  const globalPlugin = await TraeGlobalPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  assert.equal((await globalPlugin.auth.checkin(async () => makeAuth(GLOBAL))).outcome, "inactive");
});

test("check-in maps 9095/9074 to ineligible", async () => {
  for (const code of ["9095", "9074"]) {
    const plugin = await TraeCnPlugin(
      {},
      {
        fetchImpl: async (url) => {
          if (String(url).endsWith("/status")) return jsonResponse({ code: "0", enable: true, checked_in: false });
          return jsonResponse({ code, message: "today already checked in" });
        },
      },
    );
    const result = await plugin.auth.checkin(async () => makeAuth(CN));
    assert.equal(result.outcome, "ineligible");
    assert.match(result.message, new RegExp(code));
  }
});

test("models come from batch_get_detail_param with fallback to the built-in snapshot", async () => {
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        if (String(url).endsWith("/api/ide/v1/batch_get_detail_param")) {
          const body = JSON.parse(init.body);
          assert.deepEqual(body.functions, CN.functions);
          return jsonResponse({
            function_configs: [
              {
                function: "solo_agent",
                config_info_list: [
                  { config_name: "deepseek-v4.1-flash", display_config: { display_name: "DeepSeek V4.1 Flash" } },
                  { config_name: "auto-mode", is_invisible_to_user: true },
                  { config_name: "helper", usage: "title_generation" },
                ],
              },
            ],
          });
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth(CN) });
  assert.deepEqual(Object.keys(models), ["deepseek-v4.1-flash"]);
  assert.equal(models["deepseek-v4.1-flash"].name, "DeepSeek V4.1 Flash");
  assert.equal(models["deepseek-v4.1-flash"].api.npm, NPM);

  const offline = await plugin.provider.models({ models: {} }, { auth: makeAuth(CN) });
  assert.ok(offline["deepseek-v4.1-flash"]);

  const fallbackPlugin = await TraeCnPlugin({}, { fetchImpl: async () => { throw new Error("offline"); } });
  const fallback = await fallbackPlugin.provider.models({ models: {} }, { auth: makeAuth(CN) });
  assert.equal(Object.keys(fallback).length, CN.models.length);
});

test("gateway streams OpenAI chunks, uses official client headers and the 15/64 device shape", async () => {
  const calls = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      v5: false,
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
        if (String(url).endsWith("/api/agent/v3/llm_utils_chat")) {
          return sseResponse([
            'event: output\ndata: {"response":"你好"}\n\n',
            'event: output\ndata: {"reasoning_content":"想一想"}\n\n',
            'event: token_usage\ndata: {"prompt_tokens":5,"completion_tokens":2}\n\n',
            'event: done\ndata: {"finish_reason":"stop"}\n\n',
          ]);
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const auth = makeAuth(CN);
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer leak" },
    body: JSON.stringify({
      model: "trae-cn/deepseek-v4.1-flash",
      stream: true,
      messages: [{ role: "developer", content: "sys" }, { role: "user", content: "hi" }],
    }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /"content":"你好"/);
  assert.match(text, /"reasoning_content":"想一想"/);
  assert.match(text, /"total_tokens":7/);
  assert.match(text, /"finish_reason":"stop"/);
  assert.match(text, /data: \[DONE\]/);

  const first = calls[0];
  assert.equal(first.url, "https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat");
  assert.equal(first.headers.get("authorization"), "Cloud-IDE-JWT jwt-access-1");
  assert.equal(first.headers.get("x-cloudide-token"), "jwt-access-1");
  assert.equal(first.headers.get("x-app-id"), CN.appId);
  assert.match(first.headers.get("x-device-id"), /^\d{15}$/);
  assert.match(first.headers.get("x-machine-id"), /^[0-9a-f]{64}$/);
  assert.equal(first.headers.get("x-uid"), "uid-1001");
  const sent = JSON.parse(first.body);
  assert.equal(sent.function, "chat_v3");
  assert.equal(sent.model, "deepseek-v4.1-flash");
  assert.equal(sent.config_name, "deepseek-v4.1-flash");
  assert.equal(sent.messages[0].role, "system");
  assert.equal(sent.messages[0].content[0].text, "sys");
  assert.equal(sent.messages[1].content[0].text, "hi");
  assert.ok(sent.session_id);
  assert.equal(sent.session_id, sent.conversation_id);
});

test("gateway maps Trae CN 4011 access_rejected to 429 with Retry-After and explanation", async () => {
  const plugin = await TraeCnPlugin(
    {},
    {
      v5: false,
      fetchImpl: async () =>
        jsonResponse({ code: 4011, message: "access_rejected: requests from non-client platforms are not allowed" }, 200),
    },
  );
  const loader = await plugin.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "1800");
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept");
  const json = await res.json();
  assert.equal(json.error.code, "4011");
  assert.match(json.error.message, /4011|access_rejected/);
  assert.match(json.error.message, /非官方客户端/);
});

test("gateway maps sign-in errors to 401 expired and quota codes to 429", async () => {
  const authed = await TraeCnPlugin(
    {},
    { v5: false, fetchImpl: async () => jsonResponse({ code: 1001, message: "not logged in" }, 200) },
  );
  const loader = await authed.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "x", messages: [] }),
  });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("x-magpie-sign-in"), "expired");

  const quota = await TraeCnPlugin(
    {},
    { v5: false, fetchImpl: async () => jsonResponse({ code: 4008, message: "no credits" }, 200) },
  );
  const qLoader = await quota.auth.loader(async () => makeAuth(CN));
  const qRes = await qLoader.fetch(`${qLoader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "x", messages: [] }),
  });
  assert.equal(qRes.status, 429);
  assert.equal(qRes.headers.get("retry-after"), "1800");
});

test("gateway folds the stream when stream=false", async () => {
  const plugin = await TraeCnPlugin(
    {},
    {
      v5: false,
      fetchImpl: async () =>
        sseResponse([
          'data: {"response":"答案"}\n\n',
          'event: done\ndata: {"finish_reason":"stop","usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n',
        ]),
    },
  );
  const loader = await plugin.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "glm-5.2", stream: false, messages: [{ role: "user", content: "问" }] }),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.object, "chat.completion");
  assert.equal(json.model, "glm-5.2");
  assert.equal(json.choices[0].message.content, "答案");
  assert.equal(json.choices[0].finish_reason, "stop");
  assert.equal(json.usage.total_tokens, 3);
});

test("gateway refuses requests without a signed-in account", async () => {
  const plugin = await TraeCnPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const loader = await plugin.auth.loader(async () => null);
  assert.deepEqual(loader, {});
});

test("personal/custom relay models (display_config.is_custom_model or config_source 3) are excluded", async () => {
  const plugin = await TraeCnPlugin({}, { fetchImpl: async () => jsonResponse({
    function_configs: [
      {
        function: "solo_agent",
        config_info_list: [
          { config_name: "qwen4-max", config_source: 1, config_switch: true, usage: "chat_completion", display_config: { display_name: "Qwen4-Max", is_custom_model: false } },
          { config_name: "gpt-6.3-astra", config_source: 3, config_switch: true, usage: "chat_completion", display_config: { display_name: "678API · gpt-6.3-astra", is_custom_model: true } },
          { config_name: "glm-5.4", config_source: 1, config_switch: true, usage: "chat_completion", display_config: { display_name: "678API · glm-5.4", is_custom_model: true } },
          { config_name: "gemini-4-neon", config_source: 3, config_switch: true, usage: "chat_completion", display_config: { display_name: "678API · gemini-4-neon" } },
        ],
      },
    ],
  }) });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth(CN) });
  assert.deepEqual(Object.keys(models), ["qwen4-max"]);
  assert.equal(models["qwen4-max"].name, "Qwen4-Max");
});

test("Trae 模型配置解析上下文、输出上限、多模态与推理能力", () => {
  const specs = _trae.specsFromConfigInfo([
    {
      config_name: "deepseek-v4.1-flash-1214",
      config_source: 1,
      config_switch: true,
      context_window_tokens: { dev: 350000, max: 1000000 },
      display_config: {
        display_name: "DeepSeek-V4.1-Flash-1214",
        model_capability: "reasoning_model",
        multimodal: true,
      },
      model_detail_list: [{ max_tokens: 32000 }],
    },
    {
      config_name: "chat-only",
      config_source: 1,
      config_switch: true,
      context_window_tokens: { dev: 184000 },
      display_config: { display_name: "Chat Only", model_capability: "chat_model", multimodal: false },
      model_detail_list: [{ max_tokens: 16000 }],
    },
  ]);
  const models = _trae.catalogFromSpecs(specs, CN, {});
  const ds = models["deepseek-v4.1-flash-1214"];
  assert.equal(ds.limit.context, 1000000);
  assert.equal(ds.limit.output, 32000);
  assert.equal(ds.attachment, true);
  assert.equal(ds.reasoning, true);
  assert.deepEqual(Object.keys(ds.variants), ["low", "high", "max"]);
  const chat = models["chat-only"];
  assert.equal(chat.limit.context, 184000);
  assert.equal(chat.limit.output, 16000);
  assert.equal(chat.attachment, false);
  assert.equal(chat.reasoning, false);
  assert.deepEqual(chat.variants, {});
});

function unsealV5(body, pin, requestedAt) {
  const key = Buffer.from(_v5.V5_BASE_KEY, "hex");
  const salt = Buffer.from(pin, "hex");
  for (let i = 0; i < 8; i += 1) key[i] ^= salt[i];
  const bytes = Buffer.from(body, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(requestedAt), "ascii"));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString("utf8");
}

function v5Frames({ text = "你好", reasoning = "想想", tool = null } = {}) {
  const frames = [
    'event: context_config\ndata: {"context_id":"ctx_1"}\n\n',
    `event: reasoning_delta\ndata: ${JSON.stringify({ delta: reasoning })}\n\n`,
    `event: output_text_delta\ndata: ${JSON.stringify({ delta: text })}\n\n`,
    'event: token_usage\ndata: {"prompt_tokens":7,"completion_tokens":3,"reasoning_tokens":1}\n\n',
  ];
  if (tool) {
    frames.push(`event: tool_call_delta\ndata: ${JSON.stringify({ index: 0, tool_call_id: "call_1", tool_name: tool.name, arguments_delta: JSON.stringify(tool.arguments) })}\n\n`);
    frames.push('event: tool_call_done\ndata: {"index":0,"tool_call_id":"call_1","status":"completed"}\n\n');
  }
  frames.push(`event: request_completion\ndata: ${JSON.stringify({ status: "completed", finish_reason: tool ? "tool_calls" : "stop" })}\n\n`);
  return frames;
}

test("v5 密封体可解密回原文并按请求派生密钥", () => {
  const sealed = v5Seal(JSON.stringify({ hello: "世界" }));
  assert.match(sealed.pin, /^[0-9a-f]{16}$/);
  assert.match(sealed.requestedAt, /^\d+$/);
  assert.equal(JSON.parse(unsealV5(sealed.body, sealed.pin, sealed.requestedAt)).hello, "世界");
  const again = v5Seal(JSON.stringify({ hello: "世界" }));
  assert.notEqual(again.pin, sealed.pin);
  assert.notEqual(again.body, sealed.body);
  assert.throws(() => unsealV5(again.body, sealed.pin, sealed.requestedAt));
});

test("v5 请求体按通道写 agent_type、说明工具并带上会话 id", () => {
  const plain = v5Body({
    messages: [{ role: "system", content: "系统" }, { role: "user", content: "你好" }],
    model: "deepseek-v4.1-flash",
    agentType: "chat_v3",
    deviceId: "123456789012345",
    effort: "low",
  });
  assert.equal(plain.run_context.agent.agent_type, "chat_v3");
  assert.equal(plain.run_context.agent.model_name, "deepseek-v4.1-flash");
  assert.match(plain.input.user_message.messages[0].text_content, /系统[\s\S]*User: 你好/);
  assert.match(plain.turn.user_message_id, /^[0-9a-f]{24}$/);
  assert.match(plain.turn.agent_run_id, /^arun_[0-9a-f]{20}$/);
  assert.deepEqual(plain.history_id_list, []);
  assert.equal(plain.options.reasoning_effort_level, "light");
  assert.deepEqual(plain.run_context.capabilities.available_tool_list, []);

  const withTools = v5Body({
    messages: [{ role: "user", content: "读文件" }],
    model: "glm-5.2",
    agentType: "solo_work_lite",
    tools: [{ type: "function", function: { name: "read", description: "read", parameters: "{\"type\":\"object\"}" } }],
  });
  assert.deepEqual(withTools.run_context.capabilities.available_tool_list, ["read"]);
  assert.deepEqual(withTools.run_context.capabilities.mcp_tool_names, { client: ["read"] });
  assert.equal(withTools.run_context.capabilities.mcp_tools[0].tools[0].input_schema, "{\"type\":\"object\"}");
});

test("v5 事件流解析出正文、思考、工具调用、用量与结束原因", async () => {
  const parts = [];
  for await (const part of v5Parts(_trae.parseSse(sseResponse(v5Frames({ tool: { name: "read", arguments: { path: "a.txt" } } })).body))) {
    parts.push(part);
  }
  assert.equal(parts.filter((p) => p.text).map((p) => p.text).join(""), "你好");
  assert.equal(parts.filter((p) => p.reasoning).map((p) => p.reasoning).join(""), "想想");
  const call = parts.find((p) => p.toolCall)?.toolCall;
  assert.equal(call.name, "read");
  assert.deepEqual(JSON.parse(call.arguments), { path: "a.txt" });
  assert.equal(parts.find((p) => p.usage).usage.total_tokens, 10);
  assert.equal(parts.find((p) => p.usage).usage.completion_tokens_details.reasoning_tokens, 1);
  assert.equal(parts.find((p) => p.finish).finish, "tool_calls");
});

test("网关优先走 v5：密封请求体、harness 请求头，并流式回填正文", async () => {
  const calls = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
        if (String(url).endsWith("/api/agent/v5/generate")) return sseResponse(v5Frames({ text: "你好 v5" }));
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const loader = await plugin.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"content":"你好 v5"/);
  assert.match(text, /"reasoning_content":"想想"/);
  assert.match(text, /"finish_reason":"stop"/);

  assert.equal(calls.length, 1);
  const first = calls[0];
  assert.equal(first.url, "https://trae-api-cn.mchost.guru/api/agent/v5/generate");
  assert.equal(first.headers.get("x-harness"), "1");
  assert.equal(first.headers.get("x-bridge-transport"), "aha");
  assert.equal(first.headers.get("package-type"), "stable_cn");
  assert.equal(first.headers.get("authorization"), "Cloud-IDE-JWT jwt-access-1");
  assert.match(first.headers.get("x-request-pin"), /^[0-9a-f]{16}$/);
  assert.match(first.headers.get("x-requested-at"), /^\d+$/);
  assert.match(first.headers.get("x-ide-version"), /^3\.\d+\.\d+$/);
  const sent = JSON.parse(unsealV5(first.body, first.headers.get("x-request-pin"), first.headers.get("x-requested-at")));
  assert.equal(sent.run_context.agent.agent_type, "chat_v3");
  assert.equal(sent.run_context.agent.config_name, "deepseek-v4.1-flash");
  assert.match(sent.input.user_message.messages[0].text_content, /User: hi/);
});

test("网关按通道回退：v5 U002 先换 agent_type，再拒才报 429 kept", async () => {
  const seen = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url, init) => {
        const headers = new Headers(init.headers);
        const sent = JSON.parse(unsealV5(init.body, headers.get("x-request-pin"), headers.get("x-requested-at")));
        seen.push(sent.run_context.agent.agent_type);
        if (sent.run_context.agent.agent_type === "solo_work_lite") {
          return jsonResponse({ code: 4011, message: "access_rejected [U002]" }, 403);
        }
        return sseResponse(v5Frames({ text: "ok" }));
      },
    },
  );
  const loader = await plugin.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({
      model: "deepseek-v4.1-flash",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
    }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"content":"ok"/);
  assert.deepEqual(seen, ["solo_work_lite", "chat_v3"]);

  const refused = await TraeCnPlugin({}, { fetchImpl: async () => jsonResponse({ code: 4011, message: "access_rejected [U002]" }, 403) });
  const refusedLoader = await refused.auth.loader(async () => makeAuth(CN));
  const bad = await refusedLoader.fetch(`${refusedLoader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(bad.status, 429);
  assert.equal(bad.headers.get("x-magpie-sign-in"), "kept");
  const json = await bad.json();
  assert.equal(json.error.code, "4011");
  assert.match(json.error.message, /对话通道/);
});

test("v5 端点不存在（404）时回落到旧入口 llm_utils_chat", async () => {
  const urls = [];
  const plugin = await TraeCnPlugin(
    {},
    {
      fetchImpl: async (url) => {
        urls.push(String(url));
        if (String(url).endsWith("/api/agent/v5/generate")) return jsonResponse({ code: 404, message: "not found" }, 404);
        if (String(url).endsWith("/api/agent/v3/llm_utils_chat")) {
          return sseResponse(['event: output\ndata: {"response":"legacy ok"}\n\n', 'event: done\ndata: {"finish_reason":"stop"}\n\n']);
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const loader = await plugin.auth.loader(async () => makeAuth(CN));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /legacy ok/);
  assert.deepEqual(urls, [
    "https://trae-api-cn.mchost.guru/api/agent/v5/generate",
    "https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat",
  ]);
});
