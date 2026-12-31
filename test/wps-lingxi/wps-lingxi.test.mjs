import test from "node:test";
import assert from "node:assert/strict";

import { WpsLingxiPlugin, _wpsLingxi } from "../../src/vendors/wps-lingxi/index.mjs";
import {
  AGENT_CHAT_PATH,
  AGENT_RUNS_PATH,
  AGENT_SESSIONS_PATH,
  BALANCE_PATH,
  BASE,
  DEFAULT_MODELS,
  ID,
  NPM,
  PLANS_PATH,
  PROFILE_PATH,
  TASKS_PATH,
} from "../../src/vendors/wps-lingxi/constants.mjs";

const SID = "abcdefghijklmnop123456";
const COOKIE = `wps_sid=${SID}; uid=1001`;
const COOKIE_FULL = `wps_sid=${SID}; uid=888; copilot_server_branch=gray`;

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

function makeAuth(extra = {}) {
  return {
    type: "oauth",
    access: SID,
    accountId: "wps-1001",
    metadata: { sid: SID, uid: "1001", cookie: COOKIE, host: BASE },
    ...extra,
  };
}

function makePlugin(fetchImpl, options = {}) {
  return WpsLingxiPlugin({}, { fetchImpl, ...options });
}

test("registers the wps-lingxi provider with default models and two login methods", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "WPS 灵犀");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, `${BASE}/api`);
  assert.equal(cfg.provider[ID].patience, 240);
  assert.equal(Object.keys(cfg.provider[ID].models).length, DEFAULT_MODELS.length);
  assert.equal(cfg.provider[ID].models["kimi-k3"].rate, 1.6);
  assert.deepEqual(Object.keys(cfg.provider[ID].models["deepseek-v4.1-flash"].variants), ["low", "high", "max"]);
  assert.equal(plugin.auth.provider, ID);
  assert.equal(plugin.provider.id, ID);
  assert.equal(plugin.auth.methods.length, 2);
  assert.equal(typeof plugin.auth.usage, "function");
  assert.equal(typeof plugin.auth.checkin, "function");
});

test("cookie credentials keep only wps_sid/uid/region and derive the account id", () => {
  const cred = _wpsLingxi.parseCookieInput(`Cookie: ${COOKIE_FULL}`);
  assert.equal(cred.sid, SID);
  assert.equal(cred.uid, "888");
  assert.equal(cred.region, "gray");
  assert.equal(cred.cookie, COOKIE_FULL);
  assert.equal(cred.accountId, "wps-888");
  assert.equal(_wpsLingxi.parseCookieInput(SID).accountId, "wps-" + SID.slice(-8));
  assert.equal(_wpsLingxi.parseCookieInput("lang=zh"), null);
  assert.equal(_wpsLingxi.resolveCookie(makeAuth()), COOKIE);
});

test("pasted cookie login verifies the session against the profile endpoint", async () => {
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    if (u === `${BASE}${PROFILE_PATH}`) {
      assert.match(new Headers(init.headers).get("cookie"), /wps_sid=/);
      return jsonResponse({ result: "ok", data: { id: "1001", name: "测试用户" } });
    }
    if (u === `${_wpsLingxi.KDOCS_BASE}${PROFILE_PATH}`) return jsonResponse({}, 404);
    throw new Error(`unexpected ${u}`);
  });
  const flow = await plugin.auth.methods[1].authorize({ cookie: COOKIE_FULL });
  const result = await flow.callback();
  assert.equal(result.type, "success");
  assert.equal(result.accountId, "wps-888");
  assert.equal(result.metadata.uid, "888");
  assert.equal(result.metadata.cookie, COOKIE_FULL);
  assert.equal(result.metadata.host, BASE);
  assert.equal(result.metadata.name, "测试用户");
});

test("rejected cookie login returns a failed callback", async () => {
  const plugin = await makePlugin(async () => jsonResponse({ result: "UserUnauthorized" }, 200));
  const flow = await plugin.auth.methods[1].authorize({ cookie: "zzzzzzzzzzzzzzzz1234" });
  const result = await flow.callback();
  assert.equal(result.type, "failed");
  assert.match(result.error, /Cookie 无效或已过期/);
});

test("usage reports 智点 balance, quota window and expiring bonus batches", async () => {
  const soon = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
  const later = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u === `${BASE}${PROFILE_PATH}`) return jsonResponse({ result: "ok", data: { id: "1001", name: "测试用户" } });
    if (u === `${BASE}${BALANCE_PATH}`) {
      return jsonResponse({
        result: "ok",
        data: {
          total_balance: 1200,
          bonus_summary: { total_value: 2000, total_consumed: 800 },
          bonus_credits: [
            { balance: 100, value: 200, consumed: 100, expire_time: soon },
            { balance: 300, value: 500, consumed: 200, expire_time: later },
          ],
        },
      });
    }
    throw new Error(`unexpected ${u}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "WPS 灵犀");
  assert.equal(usage.balance, "1,200 智点");
  assert.equal(usage.user, "测试用户");
  assert.equal(usage.windows.length, 2);
  assert.equal(usage.windows[0].name, "临时积分");
  assert.equal(usage.windows[0].remaining, 100);
  assert.match(usage.windows[0].display, /100 智点 · \d{4}-\d{2}-\d{2} 到期/);
  assert.equal(usage.windows[1].name, "智点");
  assert.equal(usage.windows[1].used, 40);
  assert.equal(usage.windows[1].amount, 800);
  assert.equal(usage.windows[1].limit, 2000);
  assert.equal(usage.windows[1].display, "1,200 / 2,000 智点");
  assert.ok(usage.until);
});

test("usage reports an expired sign-in when the balance endpoint answers 401", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u === `${BASE}${PROFILE_PATH}`) return jsonResponse({ result: "ok", data: {} });
    if (u === `${BASE}${BALANCE_PATH}`) return jsonResponse({ result: "UserUnauthorized" }, 401);
    throw new Error(`unexpected ${u}`);
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.signIn, "expired");
  assert.match(usage.error, /失效/);
});

test("daily check-in claims daily_check_in, reports the reward and claims claimable one-time tasks", async () => {
  const calls = [];
  let claimedDaily = false;
  let claimedTask = false;
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method || "GET", body: init?.body });
    if (u.startsWith(`${BASE}${TASKS_PATH}/daily_check_in/claim`)) {
      claimedDaily = true;
      return jsonResponse({ result: "ok", data: { extra: { today_reward: 20 } } });
    }
    if (u.startsWith(`${BASE}${TASKS_PATH}/try_group_chat/claim`)) {
      claimedTask = true;
      return jsonResponse({ result: "ok", data: {} });
    }
    if (u === `${BASE}${TASKS_PATH}`) {
      return jsonResponse({
        result: "ok",
        data: {
          tasks: [
            {
              task_key: "daily_check_in",
              name: "每日签到",
              status: claimedDaily ? "claimed" : "available",
              reward_amount: 20,
              extra: { consecutive_days: 4, check_in_days: [{ date: "2026-12-30", status: "locked" }] },
            },
            { task_key: "try_group_chat", name: "体验一次群聊", status: claimedTask ? "claimed" : "claimable", reward_amount: 400 },
          ],
        },
      });
    }
    if (u === `${BASE}${BALANCE_PATH}`) {
      return jsonResponse({ result: "ok", data: { total_balance: claimedDaily ? 1220 : 1200 } });
    }
    throw new Error(`unexpected ${u}`);
  }, { now: () => Date.parse("2026-12-30T04:00:00Z") });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 420);
  assert.match(result.message, /体验一次群聊/);
  assert.ok(calls.some((c) => c.url.includes("/daily_check_in/claim?date=")));
  assert.ok(calls.some((c) => c.url.includes("/try_group_chat/claim")));
});

test("check-in is idempotent (done) when the daily task is already claimed", async () => {
  const plugin = await makePlugin(async (url) => {
    if (String(url) === `${BASE}${TASKS_PATH}`) {
      return jsonResponse({
        result: "ok",
        data: { tasks: [{ task_key: "daily_check_in", status: "claimed", extra: { consecutive_days: 5 } }] },
      });
    }
    throw new Error(`unexpected ${url}`);
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "done");
  assert.equal(result.streak, 5);
});

test("models come from the live plans endpoint with fallback to the snapshot", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u === `${BASE}${PLANS_PATH}`) {
      return jsonResponse({
        result: "ok",
        data: {
          models: [
            { key: "kimi-k3.1-pro", name: "Kimi-K3.1 Pro", multiplier: "1.2x", max_context_tokens: 512000, max_new_tokens: 32768, reasoning_efforts: ["low", "high"] },
            { key: "auto", name: "自动" },
          ],
        },
      });
    }
    throw new Error(`unexpected ${u}`);
  });
  const models = await plugin.provider.models({}, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models), ["kimi-k3.1-pro"]);
  assert.equal(models["kimi-k3.1-pro"].limit.context, 512000);
  assert.equal(models["kimi-k3.1-pro"].limit.output, 32768);
  assert.equal(models["kimi-k3.1-pro"].rate, 1.2);
  assert.deepEqual(Object.keys(models["kimi-k3.1-pro"].variants), ["low", "high"]);

  const fallback = await plugin.provider.models({}, { auth: null });
  assert.equal(Object.keys(fallback).length, DEFAULT_MODELS.length);
});

test("gateway runs cowork session -> credits run -> agent-runtime and translates SSE to OpenAI chunks", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    const u = String(url);
    calls.push({ url: u, headers: new Headers(init?.headers), body: init?.body });
    if (u === `${BASE}${AGENT_SESSIONS_PATH}`) {
      return jsonResponse({ result: "ok", data: { session_id: "sess-1" } });
    }
    if (u === `${BASE}${AGENT_RUNS_PATH}`) {
      const body = JSON.parse(init.body);
      assert.equal(body.session_id, "sess-1");
      assert.equal(body.model_provider, "lingxi");
      assert.equal(body.model_id, "deepseek-v4.1-flash");
      assert.equal(body.agent_input.text, "你好");
      return jsonResponse({ result: "ok", data: { run_id: "run-1" } });
    }
    if (u === `${BASE}${AGENT_CHAT_PATH}`) {
      return sseResponse([
        'data:{"code":"Success","choices":[{"text":"你"}]}\n\n',
        'data:{"code":"Success","choices":[{"text":"好","reasoning_content":"思考"}]}\n\n',
        'data:{"code":"Success","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":99},"choices":[{"text":"","finish_reason":"stop"}]}\n\n',
      ]);
    }
    throw new Error(`unexpected ${u}`);
  });
  const auth = makeAuth({ metadata: { sid: SID, uid: "7", cookie: `wps_sid=${SID}; uid=7`, host: BASE } });
  const loader = await plugin.auth.loader(async () => auth);
  assert.equal(loader.baseURL, `${BASE}/api`);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "wps-lingxi/deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "你好" }] }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"content":"你"/);
  assert.match(text, /"content":"好"/);
  assert.match(text, /"reasoning_content":"思考"/);
  assert.match(text, /"finish_reason":"stop"/);
  assert.match(text, /"total_tokens":15/);
  assert.match(text, /data: \[DONE\]/);

  const chatCall = calls.find((c) => c.url === `${BASE}${AGENT_CHAT_PATH}`);
  assert.match(chatCall.headers.get("cookie"), new RegExp(`wps_sid=${SID}`));
  assert.equal(chatCall.headers.get("x-client-type"), "lingxi_claw");
  assert.equal(chatCall.headers.get("x-cc-agent-type"), "lingxi_claw");
  assert.equal(chatCall.headers.get("x-cc-session-id"), "sess-1");
  assert.equal(chatCall.headers.get("x-cc-run-id"), "run-1");
  const sent = JSON.parse(chatCall.body);
  assert.equal(sent.stream, true);
  assert.equal(sent.model, "deepseek-v4.1-flash");
  assert.equal(sent.messages[0].content, "你好");
});

test("gateway folds the stream into a single chat.completion when stream=false", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u === `${BASE}${AGENT_SESSIONS_PATH}`) return jsonResponse({ result: "ok", data: { session_id: "sess-2" } });
    if (u === `${BASE}${AGENT_RUNS_PATH}`) return jsonResponse({ result: "ok", data: { run_id: "run-2" } });
    if (u === `${BASE}${AGENT_CHAT_PATH}`) {
      return sseResponse([
        'data:{"code":"Success","choices":[{"text":"答案"}]}\n\n',
        'data:{"code":"Success","usage":{"prompt_tokens":3,"completion_tokens":2},"choices":[{"text":"","finish_reason":"stop"}]}\n\n',
      ]);
    }
    throw new Error(`unexpected ${u}`);
  });
  const loader = await plugin.auth.loader(async () => makeAuth({ metadata: { sid: SID, cookie: `wps_sid=${SID}` } }));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "kimi-k3", stream: false, messages: [{ role: "user", content: "问题" }] }),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.object, "chat.completion");
  assert.equal(json.model, "kimi-k3");
  assert.equal(json.choices[0].message.content, "答案");
  assert.equal(json.choices[0].finish_reason, "stop");
  assert.equal(json.usage.total_tokens, 5);
});

test("gateway maps a missing cookie to 401 expired and upstream 400 to 404", async () => {
  const plugin = await makePlugin(async (url) => {
    const u = String(url);
    if (u.endsWith(AGENT_SESSIONS_PATH)) {
      return jsonResponse({ result: "failed", hint: "AI服务异常" }, 400);
    }
    throw new Error(`unexpected ${u}`);
  });
  const unauth = await plugin.auth.loader(async () => ({ type: "oauth", access: "", metadata: {} }));
  assert.deepEqual(unauth, {});
  const loader = await plugin.auth.loader(async () => makeAuth({ metadata: { sid: SID, cookie: `wps_sid=${SID}` } }));
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "kimi-k3", messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(res.status, 404);
  const json = await res.json();
  assert.match(json.error.message, /WPS 灵犀/);
});

test("translator surfaces an AuditFailed frame as an upstream error", () => {
  const translator = new _wpsLingxi.LingxiTranslator("kimi-k3");
  assert.throws(() => translator.push('data:{"code":"AuditFailed","message":"内容被审核拦截"}\n'), /AuditFailed/);
});
