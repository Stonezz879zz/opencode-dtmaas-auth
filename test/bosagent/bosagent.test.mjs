import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";

import { BosagentPlugin, _bosagent } from "../../src/vendors/bosagent/index.mjs";
import {
  BASE,
  CHAT_URL,
  DEFAULT_OPTIONS,
  FALLBACK_MODELS,
  ID,
  MODELS_URL,
} from "../../src/vendors/bosagent/constants.mjs";
import {
  canonicalMessage,
  credentialOf,
  credentialProblem,
  derToRawSignature,
  isSignedIn,
  parseCredentialInput,
  signInRecord,
  signRequest,
} from "../../src/vendors/bosagent/auth.mjs";
import { normalizeCatalog, normalizeModel, fallbackCatalog } from "../../src/vendors/bosagent/models.mjs";
import {
  planFromEntitlement,
  usageFromOverview,
  formatAmount,
  parseCredits,
} from "../../src/vendors/bosagent/quota.mjs";
import { classifySignIn, signedIn } from "../../src/vendors/bosagent/gateway.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PRIV_PEM = privateKey.export({ type: "pkcs8", format: "pem" });
const USER_ID = "7725115606663442576";
const DEVICE_ID = "7725115606663442558";
const CREDENTIAL = { userId: USER_ID, deviceId: DEVICE_ID, privateKey: PRIV_PEM };
const CREDENTIAL_TEXT = JSON.stringify(CREDENTIAL);

function authRecord(credential = CREDENTIAL) {
  return signInRecord(credential, 1700000000);
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function rawToDer(raw) {
  const trim = (buf) => {
    let i = 0;
    while (i < buf.length - 1 && buf[i] === 0) i++;
    return buf.subarray(i);
  };
  let r = trim(raw.subarray(0, 32));
  let s = trim(raw.subarray(32));
  if (r[0] & 0x80) r = Buffer.concat([Buffer.from([0]), r]);
  if (s[0] & 0x80) s = Buffer.concat([Buffer.from([0]), s]);
  const rEnc = Buffer.concat([Buffer.from([0x02, r.length]), r]);
  const sEnc = Buffer.concat([Buffer.from([0x02, s.length]), s]);
  return Buffer.concat([Buffer.from([0x30, rEnc.length + sEnc.length]), rEnc, sEnc]);
}

test("signs the BOS-AUTH-V2 canonical message and verifies with the public key", () => {
  const ts = 1767000000;
  const body = '{"model":"DeepSeek-V4.1-Flash","messages":[]}';
  const message = canonicalMessage({
    userId: USER_ID,
    deviceId: DEVICE_ID,
    timestamp: ts,
    method: "POST",
    target: "/official/v1/chat/completions",
    bodyHash: createHash("sha256").update(body).digest("hex"),
  });
  assert.equal(
    message,
    [
      "BOS-AUTH-V2",
      USER_ID,
      DEVICE_ID,
      String(ts),
      "POST",
      "/official/v1/chat/completions",
      createHash("sha256").update(body).digest("hex"),
    ].join("\n"),
  );
  const headers = signRequest(CREDENTIAL, {
    method: "POST",
    target: "/official/v1/chat/completions",
    body,
    timestamp: ts,
    nonce: "n-test",
  });
  assert.equal(headers["x-auth-type"], "ecc_p256_v2");
  assert.equal(headers["x-user-id"], USER_ID);
  assert.equal(headers["x-device-id"], DEVICE_ID);
  assert.equal(headers["x-timestamp"], String(ts));
  assert.equal(headers["bos-nonce"], "n-test");
  const raw = Buffer.from(headers["x-sign"], "base64url");
  assert.equal(raw.length, 64);
  assert.equal(verify("sha256", Buffer.from(message, "utf8"), publicKey, rawToDer(raw)), true);
});

test("derToRawSignature decodes a DER ECDSA signature into 64 bytes", () => {
  const raw = Buffer.alloc(64, 0x11);
  const rEnc = Buffer.concat([Buffer.from([0x02, 32]), raw.subarray(0, 32)]);
  const sEnc = Buffer.concat([Buffer.from([0x02, 32]), raw.subarray(32)]);
  const der = Buffer.concat([Buffer.from([0x30, rEnc.length + sEnc.length]), rEnc, sEnc]);
  const out = derToRawSignature(der);
  assert.equal(out.length, 64);
  assert.deepEqual(out, raw);
  assert.throws(() => derToRawSignature(Buffer.from([0x00])));
});

test("parses credential JSON and validates the private key", () => {
  const parsed = parseCredentialInput(CREDENTIAL_TEXT);
  assert.equal(parsed.userId, USER_ID);
  assert.equal(parsed.deviceId, DEVICE_ID);
  assert.ok(parsed.privateKey.includes("BEGIN PRIVATE KEY"));
  assert.equal(credentialProblem(CREDENTIAL_TEXT), "");
  assert.match(credentialProblem(""), /需要 JSON 凭据/);
  assert.match(credentialProblem('{"userId":"1","deviceId":"2","privateKey":"bad"}'), /不是有效的 PEM/);
  assert.equal(isSignedIn(authRecord()), true);
  assert.equal(isSignedIn(null), false);
  assert.equal(credentialOf(authRecord()).userId, USER_ID);
});

test("signInRecord stores the credential JSON and metadata", () => {
  const record = signInRecord(CREDENTIAL, 1700000000);
  assert.equal(record.type, "success");
  assert.equal(record.provider, "bosagent");
  assert.equal(record.metadata.userId, USER_ID);
  assert.equal(record.metadata.deviceId, DEVICE_ID);
  assert.equal(record.metadata.pairedAt, 1700000000);
  assert.equal(JSON.parse(record.metadata.credential).userId, USER_ID);
});

test("registers the provider and exposes the official channel catalog", async () => {
  const plugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "BosAgent");
  assert.equal(cfg.provider[ID].api, BASE);
  assert.equal(cfg.provider[ID].website, "https://bosagent.cn/");
  const models = cfg.provider[ID].models;
  assert.ok(models["DeepSeek-V4.1-Flash"]);
  assert.ok(models["GLM-5.3-Flash"]);
  assert.ok(models["gpt-6.3-astra"]);
  assert.equal(Object.keys(models).length, FALLBACK_MODELS.length);
  assert.equal(models["DeepSeek-V4.1-Flash"].pointsMultiplier, 1.0);
  assert.equal(models["gpt-6.3-astra"].pointsMultiplier, 51.23);
});

test("paste JSON credential signs in", async () => {
  const plugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const flow = await plugin.auth.methods[1].authorize({ credential: CREDENTIAL_TEXT });
  assert.equal(flow.type, "success");
  assert.equal(flow.metadata.userId, USER_ID);
  assert.equal(flow.metadata.deviceId, DEVICE_ID);
});

test("loader returns the signed host, credential and gateway fetch", async () => {
  const plugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const loader = await plugin.auth.loader(async () => authRecord());
  assert.equal(loader.baseURL, BASE);
  assert.equal(JSON.parse(loader.apiKey).userId, USER_ID);
  assert.equal(typeof loader.fetch, "function");
});

test("loader returns nothing when not signed in", async () => {
  const plugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const loader = await plugin.auth.loader(async () => null);
  assert.deepEqual(loader, {});
});

test("discovers the live model catalogue with a signed request", async () => {
  let seenHeaders;
  const plugin = await BosagentPlugin({}, {
    fetchImpl: async (url, init) => {
      assert.equal(String(url), MODELS_URL);
      seenHeaders = new Headers(init.headers);
      return jsonResponse({
        data: [
          { id: "DeepSeek-V4.1-Flash", max_input_tokens: 524287, max_output_tokens: 524288, multiplier: "1.00", reasoning: true, supported_reasoning_efforts: ["low", "high"], default_reasoning_effort: "high" },
          { id: "gpt-6-luna", max_input_tokens: 1058575, max_output_tokens: 32768, multiplier: "1.71" },
        ],
      });
    },
  });
  const models = await plugin.provider.models({ models: {} }, { auth: authRecord() });
  assert.deepEqual(Object.keys(models).sort(), ["DeepSeek-V4.1-Flash", "gpt-6-luna"]);
  assert.equal(models["gpt-6-luna"].limit.context, 1058575);
  assert.equal(models["gpt-6-luna"].limit.output, 32768);
  assert.equal(models["gpt-6-luna"].pointsMultiplier, 1.71);
  assert.equal(models["DeepSeek-V4.1-Flash"].reasoning, true);
  assert.deepEqual(models["DeepSeek-V4.1-Flash"].reasoningLevels, ["low", "high"]);
  assert.equal(models["DeepSeek-V4.1-Flash"].defaultReasoning, "high");
  assert.equal(seenHeaders.get("x-auth-type"), "ecc_p256_v2");
  assert.equal(seenHeaders.get("x-user-id"), USER_ID);
  assert.equal(seenHeaders.get("x-device-id"), DEVICE_ID);
  assert.ok(seenHeaders.get("x-sign"));
});

test("falls back to the snapshot catalogue when the upstream is unreachable", async () => {
  const plugin = await BosagentPlugin({}, {
    fetchImpl: async () => { throw new Error("network down"); },
  });
  const models = await plugin.provider.models({ models: {} }, { auth: authRecord() });
  assert.deepEqual(Object.keys(models).sort(), Object.keys(fallbackCatalog(BASE)).sort());
});

test("normalises catalogue payloads in all shapes", () => {
  assert.deepEqual(normalizeCatalog({ data: [{ id: "a", name: "A" }] }, BASE).map((m) => m.id), ["a"]);
  assert.deepEqual(normalizeCatalog({ models: [{ id: "b", name: "B" }] }, BASE).map((m) => m.id), ["b"]);
  assert.deepEqual(normalizeCatalog([{ id: "c", name: "C" }], BASE).map((m) => m.id), ["c"]);
  assert.deepEqual(normalizeCatalog({ error: "nope" }, BASE), []);
  assert.equal(normalizeModel(null, BASE), null);
  assert.equal(normalizeModel({ id: "   " }, BASE), null);
});

test("gateway signs the request and pins the official path", async () => {
  const calls = [];
  const plugin = await BosagentPlugin({}, {
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init.headers), body: init.body });
      return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    },
  });
  const loader = await plugin.auth.loader(async () => authRecord());
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "bosagent/DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  const sent = calls[0];
  assert.equal(sent.url, CHAT_URL);
  assert.equal(JSON.parse(sent.body).model, "DeepSeek-V4.1-Flash");
  assert.equal(sent.headers.get("x-auth-type"), "ecc_p256_v2");
  assert.equal(sent.headers.get("x-user-id"), USER_ID);
  assert.equal(sent.headers.get("x-device-id"), DEVICE_ID);
  assert.equal(sent.headers.get("x-timestamp").length > 0, true);
  assert.equal(Buffer.from(sent.headers.get("x-sign"), "base64url").length, 64);
  assert.ok(sent.headers.get("bos-nonce"));
  assert.ok(sent.headers.get("idempotency-key"));
  const second = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "bosagent/DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(second.status, 200);
  assert.notEqual(calls[1].headers.get("idempotency-key"), sent.headers.get("idempotency-key"));
  const message = canonicalMessage({
    userId: USER_ID,
    deviceId: DEVICE_ID,
    timestamp: Number(sent.headers.get("x-timestamp")),
    method: "POST",
    target: "/official/v1/chat/completions",
    bodyHash: createHash("sha256").update(sent.body).digest("hex"),
  });
  const raw = Buffer.from(sent.headers.get("x-sign"), "base64url");
  assert.equal(verify("sha256", Buffer.from(message, "utf8"), publicKey, rawToDer(raw)), true);
});

test("gateway keeps 403/429 as kept and 401 as expired", async () => {
  const keptPlugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({ error: { code: "quota_exceeded" } }, 403) });
  const keptLoader = await keptPlugin.auth.loader(async () => authRecord());
  const kept = await keptLoader.fetch(`${keptLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "x" }] }) });
  assert.equal(kept.status, 403);
  assert.equal(kept.headers.get("x-magpie-sign-in"), "kept");

  const authPlugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({ error: { message: "invalid signature" } }, 401) });
  const authLoader = await authPlugin.auth.loader(async () => authRecord());
  const expired = await authLoader.fetch(`${authLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "x" }] }) });
  assert.equal(expired.status, 401);
  assert.equal(expired.headers.get("x-magpie-sign-in"), "expired");
});

test("usage reads overview + entitlement and maps windows", async () => {
  const calls = [];
  const plugin = await BosagentPlugin({}, {
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/user/growth/overview")) {
        return jsonResponse({
          code: 0,
          data: {
            state: { can_checkin: false, checked_in_today: true },
            balance: {
              points: "10520.00",
              windows: [
                { window_seconds: "18000", limit: "30000000", used: "0", remaining: "30000000", reset_at: "2026-12-31T07:39:28Z" },
                { window_seconds: "604800", limit: "1000000000", used: "5", remaining: "999999995", reset_at: "2027-01-07T02:39:28Z" },
              ],
            },
            checkin_progress: { streak_days: 1, today_checked: true, next_milestone_day: 3, next_milestone_bonus: "30.00" },
          },
        });
      }
      if (String(url).endsWith("/user/billing/entitlement")) {
        return jsonResponse({ code: 0, data: { plan_name: "Free", plan_code: "free", entitlement: { max_pc_devices: 1, max_phone_devices: 1, max_parallel_tasks: 3, max_scheduled_tasks: 10 } } });
      }
      return jsonResponse({}, 404);
    },
  });
  const usage = await plugin.auth.usage(async () => authRecord());
  assert.equal(usage.plan, "Free");
  assert.equal(usage.windows.length, 3);
  const credits = usage.windows.find((w) => w.unit === "credits");
  assert.equal(credits.remaining, 10520);
  const fiveHour = usage.windows.find((w) => w.label === "5 小时 Token");
  assert.equal(fiveHour.limit, 30000000);
  assert.equal(fiveHour.unit, "tokens");
  const sevenDay = usage.windows.find((w) => w.label === "7 天 Token");
  assert.equal(sevenDay.used, 5);
  assert.equal(sevenDay.remaining, 999999995);
  assert.equal(usage.checkin.checked, true);
  assert.equal(usage.checkin.streak, 1);
  assert.equal(calls.length, 2);
});

test("usage reports a sign-in error when not logged in", async () => {
  const plugin = await BosagentPlugin({}, { fetchImpl: async () => jsonResponse({}) });
  const usage = await plugin.auth.usage(async () => null);
  assert.equal(usage.signIn, "expired");
  assert.equal(usage.windows.length, 0);
});

test("usage maps backend failures to sign-in state", async () => {
  const plugin = await BosagentPlugin({}, {
    fetchImpl: async () => jsonResponse({ error: "unauthorized" }, 401),
  });
  const usage = await plugin.auth.usage(async () => authRecord());
  assert.equal(usage.signIn, "expired");
  assert.match(usage.error, /读取 BosAgent 额度失败/);
});

test("overview parsing: credits, windows, check-in progress", () => {
  assert.equal(parseCredits("1,234.5"), 1234.5);
  assert.equal(parseCredits(null), 0);
  const usage = usageFromOverview({
    data: {
      state: { can_checkin: true, checked_in_today: false },
      balance: { points: "20.00", windows: [] },
      checkin_progress: { streak_days: 3, today_checked: false, next_milestone_day: 5, next_milestone_bonus: "50.00" },
    },
  });
  assert.equal(usage.balance, 20);
  assert.equal(usage.windows.length, 1);
  assert.equal(usage.checkin.checked, false);
  assert.equal(usage.checkin.canCheckin, true);
  assert.equal(usage.checkin.streak, 3);
  assert.equal(usage.checkin.nextMilestoneDay, 5);
  assert.equal(usage.checkin.nextMilestoneBonus, 50);
  assert.equal(formatAmount(15000), "1.50 万");
  assert.equal(formatAmount(null), "");
  const plan = planFromEntitlement({ data: { plan_name: "Pro", plan_code: "pro", entitlement: { max_pc_devices: 3, max_parallel_tasks: 10 } } });
  assert.equal(plan.plan, "Pro");
  assert.equal(plan.details.maxParallelTasks, 10);
});

test("signedIn reflects the credential state", () => {
  assert.equal(signedIn(authRecord()), true);
  assert.equal(signedIn({}), false);
  assert.equal(signedIn(null), false);
  assert.equal(classifySignIn(401, {}), "expired");
  assert.equal(classifySignIn(429, {}), "kept");
  assert.equal(classifySignIn(200, {}), "");
});

test("internal surface exposes the constants and helpers", () => {
  assert.equal(_bosagent.ID, ID);
  assert.equal(_bosagent.BASE, BASE);
  assert.equal(_bosagent.MODELS_URL, MODELS_URL);
  assert.equal(_bosagent.CHAT_URL, CHAT_URL);
  assert.equal(_bosagent.DEFAULT_OPTIONS.baseURL, BASE);
  assert.equal(typeof _bosagent.signRequest, "function");
  assert.equal(typeof _bosagent.gatewayFetch, "function");
  assert.equal(typeof _bosagent.usageFromOverview, "function");
  assert.equal(_bosagent.FALLBACK_MODELS.length, FALLBACK_MODELS.length);
});