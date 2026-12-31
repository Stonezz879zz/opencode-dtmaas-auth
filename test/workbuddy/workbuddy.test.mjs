import test from "node:test";
import assert from "node:assert/strict";

import { WorkBuddyPlugin, WorkBuddyAIPlugin, _workbuddy } from "../../src/vendors/workbuddy/index.mjs";
import { SITES } from "../../src/vendors/workbuddy/constants.mjs";

const SITE = SITES.workbuddy;
const KEY = "ck-e704ea9075cd217f";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeAuth(extra = {}) {
  return { type: "oauth", access: "wb-access-1", refresh: "refresh-1", uid: "uid-1", metadata: {}, ...extra };
}

test("registers WorkBuddy CN and AI providers", async () => {
  for (const [factory, site] of [[WorkBuddyPlugin, SITES.workbuddy], [WorkBuddyAIPlugin, SITES["workbuddy-ai"]]]) {
    const plugin = await factory({}, { fetchImpl: async () => jsonResponse({}) });
    const cfg = {};
    await plugin.config(cfg);
    assert.equal(cfg.provider[site.id].name, site.name);
    assert.equal(cfg.provider[site.id].api, `${site.endpoint}/v2`);
    assert.ok(cfg.provider[site.id].models["deepseek-v4.1-flash"]);
    assert.equal(plugin.auth.methods.length, 2);
  }
});

test("API key and pasted token logins validate against WorkBuddy", async () => {
  const calls = [];
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers) });
      return jsonResponse({ code: 0, data: {} });
    },
  });
  const keyFlow = await plugin.auth.methods[0].authorize({ apiKey: KEY });
  const keyRecord = await keyFlow.callback();
  assert.equal(keyRecord.type, "success");
  assert.equal(keyRecord.key, KEY);
  assert.equal(keyRecord.uid, `anonymous_${KEY.slice(-8)}`);
  assert.equal(calls[0].url, `${SITE.endpoint}/v3/config`);
  assert.equal(calls[0]?.headers?.get?.("x-api-key"), KEY);

  const tokenFlow = await plugin.auth.methods[1].authorize({ access: "wb-access-1", refresh: "refresh-1", uid: "uid-1" });
  const record = await tokenFlow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.access, "wb-access-1");
  assert.equal(record.uid, "uid-1");
  assert.ok(calls.some((c) => c.url.endsWith("/billing/meter/get-user-resource-summary")));

  const rejected = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse({}, 401) });
  const badFlow = await rejected.auth.methods[1].authorize({ access: "x" });
  assert.equal((await badFlow.callback()).type, "failed");
});

test("usage maps CreditGroups plan/extra/prepaid into windows", async () => {
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async () =>
      jsonResponse({
        code: 0,
        data: {
          IsPaidUser: true,
          SubscriptionPackageCode: "Pro",
          CreditGroups: [
            { Kind: "plan_base", CycleTotalCapacity: "500", CycleUsedCapacity: "100" },
            { Kind: "addon", CycleTotalCapacity: "200", CycleUsedCapacity: "50" },
          ],
          Packages: [{ CycleRemainCapacity: "80" }],
        },
      }),
  });
  const usage = await plugin.auth.usage(async () => makeAuth());
  assert.equal(usage.plan, "Pro");
  const names = usage.windows.map((w) => w.name);
  assert.deepEqual(names, ["Credits", "Extra credits", "Total credits", "Prepaid credits"]);
  const total = usage.windows.find((w) => w.name === "Total credits");
  assert.equal(total.amount, 150);
  assert.equal(total.limit, 700);
  assert.equal(usage.windows.find((w) => w.name === "Prepaid credits").balance, 80);

  const keyUsage = await plugin.auth.usage(async () => ({ type: "api", key: KEY, metadata: {} }));
  assert.match(keyUsage.error, /API Key/);
});

test("daily check-in states and claim", async () => {
  let checked = false;
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/checkin-activity-status")) return jsonResponse({ code: 0, data: { active: true, today_checked_in: checked } });
      if (u.endsWith("/daily-checkin")) {
        checked = true;
        return jsonResponse({ code: 0, data: { credit: 100, streak_days: 4 } });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  const result = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 100);
  assert.equal(result.streak, 4);
  const again = await plugin.auth.checkin(async () => makeAuth());
  assert.equal(again.outcome, "done");

  const inactive = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse({ code: 0, data: { active: false } }) });
  assert.equal((await inactive.auth.checkin(async () => makeAuth())).outcome, "inactive");
});

test("gateway sends WorkBuddy CLI headers and content parts", async () => {
  const calls = [];
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
      return new Response('data: {"choices":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
    },
  });
  const loader = await plugin.auth.loader(async () => makeAuth());
  assert.equal(loader.baseURL, `${SITE.endpoint}/v2`);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "claude-cli" },
    body: JSON.stringify({ model: "workbuddy/deepseek-v4.1-flash", messages: [{ role: "developer", content: "sys" }, { role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const sent = calls[0];
  assert.equal(sent.url, `${SITE.endpoint}/v2/chat/completions`);
  assert.equal(sent.headers.get("authorization"), "Bearer wb-access-1");
  assert.equal(sent.headers.get("x-domain"), SITE.domain);
  assert.equal(sent.headers.get("x-product"), "SaaS");
  assert.equal(sent.headers.get("x-agent-purpose"), "conversation");
  assert.equal(sent.headers.get("x-private-data"), "true");
  assert.equal(sent.headers.get("x-agent-type"), "main");
  assert.match(sent.headers.get("user-agent"), /^WorkBuddy\/.+ CLI\/.+/);
  assert.match(sent.headers.get("x-stainless-package-version"), /^\d/);
  assert.equal(sent.body.model, "deepseek-v4.1-flash");
  assert.equal(sent.body.messages[0].role, "system");
  assert.deepEqual(sent.body.messages[0].content, [{ type: "text", text: "sys" }]);
  assert.deepEqual(sent.body.messages[1].content, [{ type: "text", text: "hi" }]);

  const denied = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse({ msg: "invalid token" }, 401) });
  const dLoader = await denied.auth.loader(async () => makeAuth());
  const dRes = await dLoader.fetch(`${dLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "x", messages: [] }) });
  assert.equal(dRes.headers.get("x-magpie-sign-in"), "expired");
});

test("refresh rotates tokens through the plugin refresh endpoint", async () => {
  const calls = [];
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), refreshHeader: init.headers["X-Refresh-Token"] });
      return jsonResponse({ code: 0, data: { accessToken: "wb-new-access", refreshToken: "wb-new-refresh", expiresAt: Date.now() + 3600_000 } });
    },
  });
  const next = await plugin.auth.refresh(makeAuth());
  assert.equal(next.access, "wb-new-access");
  assert.equal(next.refresh, "wb-new-refresh");
  assert.equal(calls[0].url, `${SITE.endpoint}/v2/plugin/auth/token/refresh`);
  assert.equal(calls[0].refreshHeader, "refresh-1");
});

test("refresh reads expiresIn/refreshExpiresIn and surfaces revoked refresh tokens", async () => {
  const plugin = await WorkBuddyPlugin({}, {
    fetchImpl: async () =>
      jsonResponse({
        code: 0,
        data: { accessToken: "a1", refreshToken: "r1", expiresIn: 3600, refreshExpiresIn: 7200, domain: "www.workbuddy.cn" },
      }),
  });
  const before = Date.now();
  const next = await plugin.auth.refresh(makeAuth());
  assert.equal(next.access, "a1");
  assert.ok(next.expires >= before + 3600_000 - 5_000 && next.expires <= Date.now() + 3600_000 + 5_000);
  assert.ok(next.refreshExpiresAt >= before + 7200_000 - 5_000);
  assert.equal(next.domain, "www.workbuddy.cn");

  const revoked = await WorkBuddyPlugin({}, {
    fetchImpl: async () => jsonResponse({ code: 12153, msg: "refresh token revoked" }, 401),
  });
  await assert.rejects(() => revoked.auth.refresh(makeAuth()), (error) => error?.signIn === "expired");
});

test("pasted-token login stores a usable domain and usage/checkin refresh an expired token", async () => {
  const persisted = [];
  const authState = { access: "old-access", refresh: "r", uid: "u1", metadata: { domain: SITE.domain } };
  const calls = [];
  const plugin = await WorkBuddyPlugin(
    {
      client: {
        auth: {
          set: async ({ body }) => {
            persisted.push(body);
            if (body?.access) Object.assign(authState, body);
            return {};
          },
        },
      },
    },
    {
      fetchImpl: async (url, init) => {
        const u = String(url);
        const domain = init.headers["X-Domain"] ?? "";
        calls.push({ url: u, domain });
        if (u.endsWith("/v2/plugin/auth/token/refresh")) {
          return jsonResponse({ code: 0, data: { accessToken: "fresh-access", refreshToken: "fresh-refresh", expiresIn: 3600 } });
        }
        if (u.endsWith("/billing/meter/get-user-resource-summary")) {
          if (String(init.headers.Authorization ?? "").includes("fresh-access")) {
            return jsonResponse({ code: 0, data: { IsPaidUser: false, SubscriptionPackageName: "体验版", CreditGroups: [] } });
          }
          return jsonResponse({ code: 12153, msg: "expired" }, 401);
        }
        if (u.endsWith("/checkin-activity-status")) {
          return jsonResponse({ code: 0, data: { active: true, today_checked_in: true, today_credit: 100 } });
        }
        if (u.endsWith("/daily-checkin")) return jsonResponse({ code: 10001, msg: "今天已签到，请明天再来" }, 400);
        throw new Error(`unexpected ${u}`);
      },
    },
  );
  const usage = await plugin.auth.usage(async () => authState);
  assert.equal(usage.plan, "体验版");
  assert.equal(usage.signIn, "kept");
  assert.equal(authState.access, "fresh-access");
  assert.equal(persisted.at(-1).access, "fresh-access");
  const refreshed = await plugin.auth.refresh(authState);
  assert.equal(refreshed.access, "fresh-access");
  assert.equal(refreshed.refresh, "fresh-refresh");

  let claimToken = "";
  const checker = await WorkBuddyPlugin({}, {
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/checkin-activity-status")) {
        claimToken = String(init.headers.Authorization ?? "");
        if (!claimToken.includes("fresh-access")) return jsonResponse({}, 401);
        return jsonResponse({ code: 0, data: { active: true, today_checked_in: true, today_credit: 100 } });
      }
      throw new Error(`unexpected ${u}`);
    },
  });
  const again = await checker.auth.checkin(async () => authState);
  assert.equal(again.outcome, "done");
  assert.equal(again.credit, 100);
  assert.match(claimToken, /fresh-access/);
  const onDisk = await WorkBuddyPlugin({}, {
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/billing/meter/get-user-resource-summary")) {
        return jsonResponse({ code: 0, data: { IsPaidUser: false, SubscriptionPackageName: "体验版", CreditGroups: [] } });
      }
      if (u.endsWith("/checkin-activity-status")) return jsonResponse({ code: 0, data: { active: true, today_checked_in: true, today_credit: 100 } });
      throw new Error(`unexpected ${u}`);
    },
  });
  const onDiskUsage = await onDisk.auth.usage(async () => ({ ...authState, metadata: { domain: SITE.domain } }));
  assert.equal(onDiskUsage.plan, "体验版");
});

test("并发续期只消费一次 refresh token，并在锁内持久化", async () => {
  let store = makeAuth({ access: "old-access", refresh: "old-refresh", expires: Date.now() + 3600_000, metadata: {} });
  let refreshCalls = 0;
  let tail = Promise.resolve();
  const lock = async (_opts, fn) => {
    const prev = tail;
    let release;
    tail = new Promise((r) => (release = r));
    await prev;
    try {
      return await fn(structuredClone(store));
    } finally {
      release();
    }
  };
  const plugin = await WorkBuddyPlugin(
    {
      client: {
        auth: {
          get: async () => ({ data: structuredClone(store) }),
          set: async ({ body }) => {
            store = body;
          },
          lock,
        },
      },
    },
    {
      fetchImpl: async (url) => {
        if (String(url).endsWith("/v2/plugin/auth/token/refresh")) {
          refreshCalls += 1;
          const n = refreshCalls;
          await new Promise((r) => setTimeout(r, 30));
          return jsonResponse({ code: 0, data: { accessToken: `new-access-${n}`, refreshToken: `new-refresh-${n}`, expiresIn: 3600 } });
        }
        throw new Error(`unexpected ${url}`);
      },
    },
  );
  const [a, b] = await Promise.all([plugin.auth.refresh(structuredClone(store)), plugin.auth.refresh(structuredClone(store))]);
  assert.equal(refreshCalls, 1);
  assert.equal(a.access, "new-access-1");
  assert.equal(b.access, "new-access-1");
  assert.equal(store.access, "new-access-1");
  assert.equal(store.refresh, "new-refresh-1");
});

test("WorkBuddy 关闭 Magpie 后台保活并标记 rotating", async () => {
  const plugin = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  assert.equal(plugin.auth.keepAlive, false);
  assert.equal(plugin.auth.rotating, true);
  assert.equal(plugin.auth.refreshLead, 5 * 60 * 1000);
});

test("/v3/config 只保留 cli agent 的对话模型并映射真实能力", async () => {
  const payload = {
    code: 0,
    data: {
      agents: [{ name: "cli", models: ["deepseek-v4.1-flash", "hy4.1-flash", "hy4.1-flash-paid", "custom:团队模型|team"] }],
      models: [
        {
          id: "deepseek-v4.1-flash",
          name: "DeepSeek-V4.1-Flash",
          maxInputTokens: 1000000,
          maxOutputTokens: 128000,
          supportsImages: true,
          supportsToolCall: true,
          supportsReasoning: true,
        },
        {
          id: "hy4.1-flash",
          name: "Hy4.1 flash",
          maxInputTokens: 960000,
          maxOutputTokens: 64000,
          supportsImages: false,
          supportsToolCall: true,
          supportsReasoning: true,
        },
        {
          id: "hy4.1-flash-paid",
          name: "Hy4.1 flash",
          maxInputTokens: 960000,
          maxOutputTokens: 64000,
          supportsImages: true,
          supportsToolCall: true,
          supportsReasoning: false,
        },
        { id: "custom:团队模型|team", name: "团队模型", maxInputTokens: 200000, maxOutputTokens: 32000, supportsToolCall: true },
        { id: "codewise-completions", name: "codewise-completions" },
        { id: "hunyuan-image-alpha", name: "Hunyuan Image Alpha" },
        { id: "kling-video-v3", name: "Kling-Video-V3" },
        { id: "minimax-video-h3", name: "MiniMax-H3" },
        { id: "wb-lite", name: "wb-lite" },
        { id: "hy4dev1128a-exp1", name: "Hy4" },
      ],
    },
  };
  const plugin = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse(payload) });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["custom:团队模型|team", "deepseek-v4.1-flash", "hy4.1-flash", "hy4.1-flash-paid"]);
  assert.equal(models["deepseek-v4.1-flash"].limit.context, 1000000);
  assert.equal(models["deepseek-v4.1-flash"].limit.output, 128000);
  assert.equal(models["deepseek-v4.1-flash"].attachment, true);
  assert.equal(models["deepseek-v4.1-flash"].tool_call, true);
  assert.equal(models["deepseek-v4.1-flash"].reasoning, true);
  assert.equal(models["hy4.1-flash"].attachment, false);
  assert.equal(models["hy4.1-flash"].name, "Hy4.1 flash");
  assert.equal(models["hy4.1-flash-paid"].name, "Hy4.1 flash (PAID)");
  assert.equal(models["hy4.1-flash-paid"].reasoning, false);
  assert.equal(models["custom:团队模型|team"].limit.context, 200000);
});

test("/v3/config 缺少 cli agent 列表时退回对话模型并过滤图像/视频/补全模型", async () => {
  const payload = {
    code: 0,
    data: {
      models: [
        { id: "default-1.1", name: "Claude-3.7-Sonnet", maxInputTokens: 200000, maxOutputTokens: 8192 },
        { id: "quick-answer", name: "quick-answer", supportsToolCall: false },
        { id: "hunyuan-image-alpha", name: "Hunyuan Image Alpha" },
        { id: "kling-video-v3", name: "Kling-Video-V3" },
        { id: "codewise-jump", name: "codewise-jump" },
        { id: "completion-gf", name: "completion-gf" },
        { id: "wb-lite", name: "wb-lite" },
      ],
    },
  };
  const plugin = await WorkBuddyPlugin({}, { fetchImpl: async () => jsonResponse(payload) });
  const models = await plugin.provider.models({ models: {} }, { auth: makeAuth() });
  assert.deepEqual(Object.keys(models).sort(), ["default-1.1", "quick-answer"]);
  assert.equal(models["default-1.1"].limit.context, 200000);
  assert.equal(models["default-1.1"].reasoning, true);
  assert.equal(models["quick-answer"].tool_call, false);
});
