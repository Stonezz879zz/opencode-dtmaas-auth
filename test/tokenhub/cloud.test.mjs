import test from "node:test";
import assert from "node:assert/strict";

import {
  cloudApiCall,
  cloudApiErrorKind,
  fetchTencentAccountIdentity,
  tc3Authorization,
} from "../../src/shared/tencent/tc3.mjs";
import {
  describeCloudApiKey,
  describeTokenPlanPersonalModelList,
  describeTokenPlanPersonalPackage,
  describeTokenPlanPersonalSharedKey,
  describeTokenPlanPersonalSharedKeySecret,
  describeUsageRank,
  discoverApiKey,
  fetchAccountIdentity,
  listCloudApiKeys,
  listCloudModels,
  rankApiKeyCandidates,
  verifyKeyAtBase,
} from "../../src/vendors/tokenhub/cloud.mjs";
import { normalizeOptions } from "../../src/vendors/tokenhub/config.mjs";
import {
  CLOUD_ENDPOINT,
  TEST_CLOUD,
  TEST_KEY,
  TEST_PLAN_KEY,
  cloudEnvelope,
  cloudError,
  jsonResponse,
} from "./helpers.mjs";

function makeCtx(fetchImpl, options = normalizeOptions({ base_url: "https://api.example.com/v1", plan_base_url: "https://plan.example.com/plan/v3" })) {
  return {
    fetchImpl,
    cloud: { ...TEST_CLOUD },
    site: "cn",
    region: "gz",
    apiEndpoint: options.apiEndpoint,
    apiVersion: options.apiVersion,
    apiRegion: options.apiRegion,
    camEndpoint: options.camEndpoint,
    portal: options.portal,
    timeoutMs: options.timeoutMs,
    now: () => 1_800_000_000_000,
    secrets: [TEST_CLOUD.secretId, TEST_CLOUD.secretKey, TEST_CLOUD.token],
  };
}

function cloudFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const headers = new Headers(init.headers);
    const entry = {
      url: target.href,
      method: init.method || "GET",
      action: headers.get("x-tc-action"),
      headers,
      token: headers.get("x-tc-token"),
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(entry);
    return handler(entry, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("tc3Authorization matches the official Tencent Cloud TC3-HMAC-SHA256 vector", () => {
  const payload = JSON.stringify({ Platform: "maas", Limit: 1 });
  const signed = tc3Authorization({
    secretId: "test-id",
    secretKey: "SECRETEXAMPLE",
    host: "tokenhub.tencentcloudapi.com",
    path: "/",
    payload,
    timestamp: 1_798_000_000,
    service: "tokenhub",
  });
  // Computed with tencentcloud-sdk-nodejs-common sign3() for the same payload.
  assert.equal(signed.date, "2026-12-23");
  assert.equal(signed.signature, "5598133e2df995b05fbd564fea93101b73b7f7f64de53ea558bc502d12260827");
  assert.equal(
    signed.authorization,
    `TC3-HMAC-SHA256 Credential=test-id/2026-12-23/tokenhub/tc3_request, SignedHeaders=content-type;host, Signature=${signed.signature}`,
  );
  assert.throws(() => tc3Authorization({ secretId: "x", secretKey: "y", host: "h", timestamp: "nope" }), /timestamp/);
});

test("cloudApiCall signs requests, sends TC3 headers and unwraps Response", async () => {
  const fetchImpl = cloudFetch(() => jsonResponse(cloudEnvelope({ Foo: "bar" })));
  const result = await cloudApiCall({
    fetchImpl,
    endpoint: CLOUD_ENDPOINT,
    action: "DescribeApiKeyList",
    params: { Platform: "maas", Limit: 1 },
    credentials: { ...TEST_CLOUD },
    version: "2026-03-22",
    region: "ap-guangzhou",
    timeoutMs: 5000,
    now: () => 1_798_000_000_000,
    secrets: [TEST_CLOUD.secretKey, TEST_CLOUD.token],
  });
  assert.equal(result.Foo, "bar");
  assert.equal(result.RequestId, "cloud-request-id");

  const call = fetchImpl.calls[0];
  assert.equal(call.method, "POST");
  assert.equal(call.url, `${CLOUD_ENDPOINT}/`);
  assert.equal(call.action, "DescribeApiKeyList");
  assert.equal(call.token, TEST_CLOUD.token);
  assert.equal(call.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(call.headers.get("x-tc-version"), "2026-03-22");
  assert.equal(call.headers.get("x-tc-region"), "ap-guangzhou");
  assert.equal(call.headers.get("x-tc-timestamp"), "1798000000");
  assert.match(call.headers.get("authorization"), /^TC3-HMAC-SHA256 Credential=/);
  assert.deepEqual(call.body, { Platform: "maas", Limit: 1 });

  const noToken = cloudFetch(() => jsonResponse(cloudEnvelope({})));
  await cloudApiCall({
    fetchImpl: noToken,
    endpoint: CLOUD_ENDPOINT,
    action: "DescribeApiKeyList",
    credentials: { secretId: "id", secretKey: "key" },
    version: "2026-03-22",
    region: "ap-guangzhou",
  });
  assert.equal(noToken.calls[0].token, null);
});

test("cloudApiCall classifies Tencent Cloud API errors and redacts secrets", async () => {
  const cases = [
    ["AuthFailure.SecretIdNotFound", "cloud_auth"],
    ["AuthFailure.SignatureFailure", "cloud_auth"],
    ["AuthFailure.TokenFailure", "cloud_auth"],
    ["AuthFailure.UnauthorizedOperation", "cloud_permission"],
    ["UnauthorizedOperation", "cloud_permission"],
    ["ResourceNotFound.ApiKeyNotFound", "not_found"],
    ["InvalidParameter", "invalid_request"],
    ["RequestLimitExceeded", "rate_limit"],
    ["InternalError.UnknownError", "upstream"],
    ["FailedOperation", "upstream"],
    ["SomethingElse", "cloud_error"],
  ];
  for (const [code, kind] of cases) {
    assert.equal(cloudApiErrorKind(code), kind, code);
  }

  const fetchImpl = cloudFetch((call) =>
    jsonResponse(cloudError("AuthFailure.TokenFailure", `token ${call.token} expired; key ${TEST_CLOUD.secretKey}`)),
  );
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
        secrets: [TEST_CLOUD.secretKey, TEST_CLOUD.token],
      }),
    (error) => {
      assert.equal(error.name, "TencentCloudApiError");
      assert.equal(error.kind, "cloud_auth");
      assert.equal(error.code, "AuthFailure.TokenFailure");
      assert.equal(error.status, 200);
      assert.equal(error.message.includes(TEST_CLOUD.token), false);
      assert.equal(error.message.includes(TEST_CLOUD.secretKey), false);
      assert.match(error.message, /\[AuthFailure\.TokenFailure\]/);
      return true;
    },
  );

  const httpError = cloudFetch(() => jsonResponse(cloudError("InternalError", "boom"), 500));
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: httpError,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
      }),
    (error) => error.kind === "upstream" && error.status === 500,
  );

  const garbage = cloudFetch(() => new Response("not json", { status: 200 }));
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: garbage,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
      }),
    (error) => error.kind === "cloud_error" || error.kind === "format",
  );

  const missingResponse = cloudFetch(() => jsonResponse({ Foo: 1 }));
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: missingResponse,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
      }),
    (error) => error.kind === "format",
  );
});

test("cloudApiCall handles network failures, timeouts, cancellation and missing credentials", async () => {
  const network = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: network,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
        timeoutMs: 1000,
      }),
    (error) => error.kind === "network" && /无法连接腾讯云 API/.test(error.message),
  );

  const hanging = async (url, init) =>
    new Promise((resolve, reject) => {
      const fail = () => reject(init.signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (init.signal?.aborted) return fail();
      init.signal?.addEventListener("abort", fail, { once: true });
    });
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: hanging,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
        timeoutMs: 30,
      }),
    (error) => error.kind === "timeout",
  );

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: hanging,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: { ...TEST_CLOUD },
        version: "2026-03-22",
        region: "ap-guangzhou",
        timeoutMs: 1000,
        signal: controller.signal,
      }),
    (error) => error.name === "AbortError" && error.kind === "abort",
  );

  await assert.rejects(
    () =>
      cloudApiCall({
        fetchImpl: network,
        endpoint: CLOUD_ENDPOINT,
        action: "DescribeApiKeyList",
        credentials: {},
        version: "2026-03-22",
        region: "ap-guangzhou",
      }),
    (error) => error.kind === "cloud_auth",
  );
});

test("fetchTencentAccountIdentity calls cam:GetUserAppId with the CAM service scope", async () => {
  const fetchImpl = cloudFetch(() => jsonResponse(cloudEnvelope({ Uin: "100012345678", OwnerUin: "100012345678", AppId: 1250000000 })));
  const identity = await fetchTencentAccountIdentity({
    fetchImpl,
    endpoint: "https://cam.tencentcloudapi.com",
    credentials: { ...TEST_CLOUD },
    timeoutMs: 5000,
    now: () => 1_798_000_000_000,
  });
  assert.deepEqual(identity, { uin: "100012345678", ownerUin: "100012345678", appId: "1250000000" });
  const call = fetchImpl.calls[0];
  assert.equal(call.action, "GetUserAppId");
  assert.equal(call.url, "https://cam.tencentcloudapi.com/");
  assert.equal(call.headers.get("x-tc-version"), "2019-01-16");
  assert.equal(call.headers.get("x-tc-region"), "ap-guangzhou");
  assert.match(call.headers.get("authorization"), /\/cam\/tc3_request/);

  const empty = cloudFetch(() => jsonResponse(cloudEnvelope({ OwnerUin: "1" })));
  const none = await fetchTencentAccountIdentity({
    fetchImpl: empty,
    endpoint: "https://cam.tencentcloudapi.com",
    credentials: { ...TEST_CLOUD },
    version: undefined,
    timeoutMs: 5000,
  });
  assert.equal(none, null);

  const ctx = makeCtx(cloudFetch(() => jsonResponse(cloudEnvelope({ Uin: "10009", OwnerUin: "10009", AppId: 125 }))));
  assert.equal((await fetchAccountIdentity(ctx)).uin, "10009");
});

test("rankApiKeyCandidates prefers magpie/opencode keys, then thcli, all-scope keys and newest", () => {
  const keys = [
    { ApiKeyId: "k-old-other", Name: "other", BindType: "all", CreateTime: "2026-01-01 00:00:00" },
    { ApiKeyId: "k-default", Name: "default-key", BindType: "custom", CreateTime: "2026-05-01 00:00:00" },
    { ApiKeyId: "k-thcli", Name: "thcli-key", BindType: "custom", CreateTime: "2026-04-01 00:00:00" },
    { ApiKeyId: "k-magpie-custom", Name: "magpie-tokenhub", BindType: "custom", CreateTime: "2026-03-01 00:00:00" },
    { ApiKeyId: "k-magpie-all", Name: "opencode-key", BindType: "all", CreateTime: "2026-02-01 00:00:00" },
    { ApiKeyId: "k-new-other", Name: "new-other", BindType: "all", CreateTime: "2026-06-01 00:00:00" },
  ];
  assert.deepEqual(
    rankApiKeyCandidates(keys).map((key) => key.ApiKeyId),
    ["k-magpie-all", "k-magpie-custom", "k-thcli", "k-default", "k-new-other", "k-old-other"],
  );
  assert.deepEqual(rankApiKeyCandidates(null), []);
});

test("listCloudApiKeys paginates, DescribeApiKey returns plaintext, and helper wrappers send expected actions", async () => {
  const page1 = Array.from({ length: 100 }, (_, index) => ({ ApiKeyId: `key-${index}`, Name: `n${index}`, Status: "enable" }));
  const page2 = [{ ApiKeyId: "key-100", Name: "n100", Status: "enable" }];
  const fetchImpl = cloudFetch((call) => {
    if (call.action === "DescribeApiKeyList") {
      return jsonResponse(cloudEnvelope({ ApiKeySet: call.body.Offset === 0 ? page1 : page2, TotalCount: 101 }));
    }
    if (call.action === "DescribeApiKey") {
      return jsonResponse(cloudEnvelope({ ApiKeyId: call.body.ApiKeyId, ApiKey: TEST_KEY, Name: "magpie-key", Status: "enable", Uin: "10001" }));
    }
    if (call.action === "DescribeApiKeyInfo") return jsonResponse(cloudEnvelope({}));
    if (call.action === "DescribeTokenPlanPersonalPackage") {
      return jsonResponse(cloudEnvelope({ ProductType: call.body.ProductType, PackageStatus: "unpurchased" }));
    }
    if (call.action === "DescribeTokenPlanPersonalApiKey") {
      return jsonResponse(cloudEnvelope({ ApiKeyId: "key-plan", Name: "plan", Status: "enable" }));
    }
    if (call.action === "DescribeTokenPlanPersonalApiKeySecret") {
      return jsonResponse(cloudEnvelope({ ApiKey: TEST_PLAN_KEY }));
    }
    if (call.action === "DescribeTokenPlanPersonalModelList") {
      return jsonResponse(cloudEnvelope({ Models: [{ ModelId: "hy4", DisplayName: "Hy4" }] }));
    }
    if (call.action === "DescribeUsageRankList") {
      return jsonResponse(cloudEnvelope({ TotalStats: { TotalToken: 5 } }));
    }
    if (call.action === "DescribeModelList") {
      return jsonResponse(cloudEnvelope({ ModelSet: call.body.Offset === 0 ? [{ ModelId: "hy4" }] : [], TotalCount: 1 }));
    }
    throw new Error(`unexpected action ${call.action}`);
  });
  const ctx = makeCtx(fetchImpl);

  const keys = await listCloudApiKeys(ctx);
  assert.equal(keys.length, 101);
  assert.deepEqual(fetchImpl.calls.slice(0, 2).map((call) => call.body.Offset), [0, 100]);
  assert.equal(fetchImpl.calls[0].body.Platform, "maas");
  assert.equal(fetchImpl.calls[0].body.Limit, 100);

  const detail = await describeCloudApiKey(ctx, { apiKeyId: "key-7" });
  assert.equal(detail.ApiKey, TEST_KEY);
  assert.equal(detail.Name, "magpie-key");
  assert.deepEqual(fetchImpl.calls.at(-1).body, { Platform: "maas", ApiKeyId: "key-7" });

  const byPlain = await describeCloudApiKey(ctx, { apiKey: TEST_KEY });
  assert.equal(byPlain.ApiKey, TEST_KEY);
  assert.deepEqual(fetchImpl.calls.at(-1).body, { Platform: "maas", ApiKey: TEST_KEY });

  const unwrapped = await describeCloudApiKey(ctx, { apiKeyId: "key-7" });
  assert.equal(unwrapped.ApiKeyId, "key-7");

  const pkg = await describeTokenPlanPersonalPackage(ctx, "personal-hunyuan");
  assert.equal(pkg.ProductType, "personal-hunyuan");
  const shared = await describeTokenPlanPersonalSharedKey(ctx);
  assert.equal(shared.ApiKeyId, "key-plan");
  const secret = await describeTokenPlanPersonalSharedKeySecret(ctx, "key-plan");
  assert.equal(secret.ApiKey, TEST_PLAN_KEY);
  const models = await describeTokenPlanPersonalModelList(ctx, "personal");
  assert.equal(models[0].ModelId, "hy4");
  const usage = await describeUsageRank(ctx, { startTime: "2026-12-01T00:00:00Z", endTime: "2026-12-22T00:00:00Z" });
  assert.equal(usage.TotalStats.TotalToken, 5);
  const usageCall = fetchImpl.calls.at(-1);
  assert.deepEqual(usageCall.body, {
    Dimension: "model",
    MetricType: "tokens",
    StartTime: "2026-12-01T00:00:00Z",
    EndTime: "2026-12-22T00:00:00Z",
    Period: 86400,
  });
  const cloudModels = await listCloudModels(ctx);
  assert.equal(cloudModels.length, 1);
  assert.equal(cloudModels[0].ModelId, "hy4");
});

test("verifyKeyAtBase calls /models with Bearer auth and surfaces 401002 as an auth error", async () => {
  const okFetch = async (url, init) => {
    assert.equal(url, "https://api.example.com/v1/models");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${TEST_KEY}`);
    return jsonResponse({ object: "list", data: [{ id: "hy4" }] });
  };
  const models = await verifyKeyAtBase("https://api.example.com/v1", TEST_KEY, { fetchImpl: okFetch, timeoutMs: 1000 });
  assert.equal(models[0].id, "hy4");

  const badFetch = async () =>
    jsonResponse(
      { error: { type: "authentication_error", code: "401002", message: "The API Key does not exist" } },
      401,
    );
  await assert.rejects(
    () => verifyKeyAtBase("https://api.example.com/v1", TEST_KEY, { fetchImpl: badFetch }),
    (error) => error.kind === "auth" && error.code === "401002" && error.message.includes(TEST_KEY) === false,
  );
});

function discoveryHandler(state = {}) {
  return cloudFetch((call, calls) => {
    if (call.url.startsWith("https://plan.example.com/") || call.url.startsWith("https://api.example.com/")) {
      const auth = call.headers.get("authorization");
      if (call.url.includes("/models")) {
        if (state.failPlanVerify && call.url.startsWith("https://plan.example.com/")) {
          return jsonResponse({ error: { code: "401002", message: "bad plan key" } }, 401);
        }
        if (state.failKeys?.has(auth)) {
          return jsonResponse({ error: { code: "401002", message: "bad key" } }, 401);
        }
        return jsonResponse({ object: "list", data: [{ id: "hy4" }] });
      }
    }
    switch (call.action) {
      case "DescribeTokenPlanPersonalPackage": {
        const type = call.body.ProductType;
        const status = state.personal?.[type] ?? "unpurchased";
        return jsonResponse(cloudEnvelope({
          ProductType: type,
          PackageStatus: status,
          ...(status === "active" ? { TotalCredits: "1980", TotalUsed: "10", CycleCredits: "1980" } : {}),
        }));
      }
      case "DescribeTokenPlanPersonalApiKey":
        if (state.sharedKey === null) {
          return jsonResponse(cloudEnvelope({}));
        }
        return jsonResponse(cloudEnvelope({
          ApiKeyId: "key-plan-1",
          Name: "personal-plan-key",
          Status: state.sharedStatus ?? "enable",
          Uin: "10001",
          AppId: "125",
        }));
      case "DescribeTokenPlanPersonalApiKeySecret":
        return jsonResponse(cloudEnvelope({ ApiKey: TEST_PLAN_KEY }));
      case "DescribeApiKeyList":
        return jsonResponse(cloudEnvelope({ ApiKeySet: state.keys ?? [], TotalCount: (state.keys ?? []).length }));
      case "DescribeApiKey": {
        const key = (state.details ?? {})[call.body.ApiKeyId];
        if (!key) return jsonResponse(cloudError("ResourceNotFound.ApiKeyNotFound", "not found"));
        return jsonResponse(cloudEnvelope(key));
      }
      default:
        throw new Error(`unexpected action ${call.action} at ${call.url}`);
    }
  });
}

const DISCOVERY_OPTIONS = normalizeOptions({
  base_url: "https://api.example.com/v1",
  plan_base_url: "https://plan.example.com/plan/v3",
});

test("discoverApiKey prefers an active personal Token Plan shared key", async () => {
  const fetchImpl = discoveryHandler({ personal: { personal: "active" } });
  const ctx = makeCtx(fetchImpl, DISCOVERY_OPTIONS);
  const result = await discoverApiKey({ ctx, options: DISCOVERY_OPTIONS, identity: { uin: "10000", appId: "125" } });
  assert.equal(result.ok, true);
  assert.equal(result.key, TEST_PLAN_KEY);
  assert.equal(result.apiKeyType, "personal_plan");
  assert.equal(result.apiKeyId, "key-plan-1");
  assert.equal(result.apiKeyName, "personal-plan-key");
  assert.equal(result.series, "common");
  assert.equal(result.uin, "10001");
  assert.equal(result.appId, "125");
  assert.deepEqual(fetchImpl.calls.map((call) => call.action ?? call.url), [
    "DescribeTokenPlanPersonalPackage",
    "DescribeTokenPlanPersonalApiKey",
    "DescribeTokenPlanPersonalApiKeySecret",
    "https://plan.example.com/plan/v3/models",
  ]);
  assert.equal(fetchImpl.calls[0].body.ProductType, "personal");
  assert.equal(fetchImpl.calls.at(-1).headers.get("authorization"), `Bearer ${TEST_PLAN_KEY}`);
});

test("discoverApiKey falls back to standard keys when plan key is absent, disabled, failing or not preferred", async () => {
  const standard = {
    keys: [
      { ApiKeyId: "key-magpie", Name: "magpie-key", Status: "enable", BindType: "all", CreateTime: "2026-02-01 00:00:00", Uin: "10001" },
    ],
    details: {
      "key-magpie": { ApiKeyId: "key-magpie", Name: "magpie-key", ApiKey: TEST_KEY, Status: "enable", Uin: "10001", AppId: "125" },
    },
  };

  for (const scenario of [
    { ...standard, personal: { personal: "active" }, sharedKey: null },
    { ...standard, personal: { personal: "active" }, sharedStatus: "disable" },
    { ...standard, personal: { personal: "active" }, failPlanVerify: true },
  ]) {
    const fetchImpl = discoveryHandler(scenario);
    const result = await discoverApiKey({ ctx: makeCtx(fetchImpl, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
    assert.equal(result.ok, true);
    assert.equal(result.key, TEST_KEY);
    assert.equal(result.apiKeyType, "api_key");
    assert.equal(result.apiKeyId, "key-magpie");
    assert.ok(fetchImpl.calls.some((call) => call.action === "DescribeApiKeyList"));
    assert.equal(fetchImpl.calls.at(-1).url, "https://api.example.com/v1/models");
  }

  // Hy-only active plan is discovered too.
  const hyFetch = discoveryHandler({ personal: { "personal-hunyuan": "active" } });
  const hy = await discoverApiKey({ ctx: makeCtx(hyFetch, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(hy.ok, true);
  assert.equal(hy.series, "hy");
  assert.equal(hy.apiKeyType, "personal_plan");
  assert.equal(hyFetch.calls[0].body.ProductType, "personal");
  assert.equal(hyFetch.calls[1].body.ProductType, "personal-hunyuan");

  // preferPlanKey=false skips personal packages entirely.
  const noPref = discoveryHandler(standard);
  const noPrefOptions = normalizeOptions({
    base_url: "https://api.example.com/v1",
    plan_base_url: "https://plan.example.com/plan/v3",
    prefer_plan_key: false,
  });
  const standardResult = await discoverApiKey({ ctx: makeCtx(noPref, noPrefOptions), options: noPrefOptions });
  assert.equal(standardResult.apiKeyType, "api_key");
  assert.equal(noPref.calls.some((call) => call.action === "DescribeTokenPlanPersonalPackage"), false);
});

test("discoverApiKey skips disabled, quota-exhausted and failing candidates and verifies each key", async () => {
  const keys = [
    { ApiKeyId: "key-best", Name: "magpie-best", Status: "enable", BindType: "all", CreateTime: "2026-05-01 00:00:00" },
    { ApiKeyId: "key-second", Name: "magpie-second", Status: "enable", BindType: "all", CreateTime: "2026-04-01 00:00:00" },
    { ApiKeyId: "key-disabled", Name: "magpie-disabled", Status: "disable", CreateTime: "2026-06-01 00:00:00" },
    { ApiKeyId: "key-exhausted", Name: "magpie-exhausted", Status: "enable", QuotaStatus: "inactive", CreateTime: "2026-06-01 00:00:00" },
    { ApiKeyId: "key-no-id", Name: "magpie-no-id", Status: "enable" },
  ];
  const details = {
    "key-best": { ApiKeyId: "key-best", Name: "magpie-best", ApiKey: "sk-test-key-123", Status: "enable" },
    "key-second": { ApiKeyId: "key-second", Name: "magpie-second", ApiKey: TEST_PLAN_KEY, Status: "enable", Uin: "10001" },
    "key-disabled": { ApiKeyId: "key-disabled", Name: "magpie-disabled", ApiKey: "sk-test-key-123", Status: "enable" },
    "key-exhausted": { ApiKeyId: "key-exhausted", Name: "magpie-exhausted", ApiKey: "sk-test-key-123", Status: "enable" },
  };
  const fetchImpl = discoveryHandler({
    keys,
    details,
    failKeys: new Set(["Bearer sk-test-key-123"]),
  });
  const result = await discoverApiKey({ ctx: makeCtx(fetchImpl, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(result.ok, true);
  assert.equal(result.apiKeyId, "key-second");
  assert.equal(result.key, TEST_PLAN_KEY);
  assert.equal(result.apiKeyType, "api_key");
  assert.equal(result.uin, "10001");
  const detailCalls = fetchImpl.calls.filter((call) => call.action === "DescribeApiKey").map((call) => call.body.ApiKeyId);
  assert.deepEqual(detailCalls, ["key-best", "key-second"]);
  assert.equal(fetchImpl.calls.some((call) => call.body?.ApiKeyId === "key-disabled"), false);
  assert.equal(fetchImpl.calls.some((call) => call.body?.ApiKeyId === "key-exhausted"), false);
});

test("discoverApiKey reports actionable failures without leaking keys", async () => {
  const none = discoveryHandler({ keys: [] });
  const noneResult = await discoverApiKey({ ctx: makeCtx(none, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(noneResult.ok, false);
  assert.match(noneResult.error, /未在 TokenHub 控制台找到已启用/);
  assert.match(noneResult.error, /浏览器登录 \+ 手动 API Key/);
  assert.equal(noneResult.notes.length > 0, true);

  const badDetails = {
    "key-a": { ApiKeyId: "key-a", Name: "key-a", ApiKey: "sk-test-key-123", Status: "enable" },
  };
  const allFail = discoveryHandler({
    keys: [{ ApiKeyId: "key-a", Name: "key-a", Status: "enable", CreateTime: "2026-01-01 00:00:00" }],
    details: badDetails,
    failKeys: new Set(["Bearer sk-test-key-123"]),
  });
  const failResult = await discoverApiKey({ ctx: makeCtx(allFail, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(failResult.ok, false);
  assert.match(failResult.error, /找到 1 个启用的 API Key，但均无法通过 \/v1\/models 验证/);
  assert.equal(failResult.error.includes("sk-test-key-123"), false);

  const masked = discoveryHandler({
    keys: [{ ApiKeyId: "key-a", Name: "key-a", Status: "enable" }],
    details: { "key-a": { ApiKeyId: "key-a", Name: "key-a", ApiKey: "sk-lsxa-****-944", Status: "enable" } },
  });
  const maskedResult = await discoverApiKey({ ctx: makeCtx(masked, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(maskedResult.ok, false);
  assert.match(maskedResult.error, /未能读取明文 Key/);

  const listError = cloudFetch((call) => {
    if (call.action === "DescribeTokenPlanPersonalPackage") {
      return jsonResponse(cloudEnvelope({ ProductType: call.body.ProductType, PackageStatus: "unpurchased" }));
    }
    if (call.action === "DescribeApiKeyList") {
      return jsonResponse(cloudError("UnauthorizedOperation", "no permission"));
    }
    throw new Error(`unexpected ${call.action}`);
  });
  const listResult = await discoverApiKey({ ctx: makeCtx(listError, DISCOVERY_OPTIONS), options: DISCOVERY_OPTIONS });
  assert.equal(listResult.ok, false);
  assert.match(listResult.error, /读取 TokenHub API Key 列表失败/);
  assert.match(listResult.error, /UnauthorizedOperation/);
});
