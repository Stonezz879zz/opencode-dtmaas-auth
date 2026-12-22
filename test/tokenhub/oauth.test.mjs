import test from "node:test";
import assert from "node:assert/strict";

import {
  TencentOAuthError,
  beginOAuthLogin,
  buildOAuthAuthorizeUrl,
  callbackUrlOf,
  ensureTencentCloudCredential,
  getTempCred,
  refreshUserToken,
  tokenBaseOf,
  tokenFromCallbackQuery,
} from "../../src/shared/tencent/oauth.mjs";
import { FUTURE, TEST_CLOUD, TEST_OAUTH, jsonResponse } from "./helpers.mjs";

const PORTAL = Object.freeze({
  appId: 123456,
  authUrl: "https://auth.example.com/open/authorize",
  authBackend: "https://oauth.example.com",
  callbackPath: "/cli/auth",
  tokenPathPrefix: "/cli",
  lang: "zh-CN",
  landingUrl: "https://cloud.tencent.com",
});

function oauthFetch(handlers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: target.href, path: target.pathname, method: init.method, headers: new Headers(init.headers), body });
    if (target.pathname === "/cli/refresh_user_token") {
      if (typeof handlers.refresh === "function") return handlers.refresh(body, calls);
      return jsonResponse(handlers.refresh ?? { AccessToken: "at-refreshed", ExpiresAt: FUTURE });
    }
    if (target.pathname === "/cli/get_temp_cred") {
      if (typeof handlers.temp === "function") return handlers.temp(body, calls);
      return jsonResponse(
        handlers.temp ?? {
          SecretId: "temp-sid-1",
          SecretKey: "temp-skey-1",
          Token: "temp-token-1",
          ExpiresAt: FUTURE,
        },
      );
    }
    throw new Error(`unexpected OAuth request ${target.href}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function callbackUrl(port, params = {}) {
  const query = new URLSearchParams({
    open_id: "oid-cb",
    access_token: "at-callback",
    refresh_token: "rt-callback",
    expires_at: String(FUTURE),
    state: params.state ?? "state-1",
    site: "cn",
    redirect_url: "https://cloud.tencent.com",
    ...params,
  });
  return `http://127.0.0.1:${port}/?${query.toString()}`;
}

test("buildOAuthAuthorizeUrl nests the loopback redirect and keeps state/app_id/site", () => {
  const url = new URL(buildOAuthAuthorizeUrl(PORTAL, { state: "abc123", port: 9001, site: "cn" }));
  assert.equal(`${url.origin}${url.pathname}`, PORTAL.authUrl);
  assert.equal(url.searchParams.get("scope"), "login");
  assert.equal(url.searchParams.get("app_id"), "123456");
  assert.equal(url.searchParams.get("state"), "abc123");
  const outer = new URL(url.searchParams.get("redirect_url"));
  assert.equal(`${outer.origin}${outer.pathname}`, "https://oauth.example.com/cli/auth");
  assert.equal(outer.searchParams.get("redirect_url"), "http://localhost:9001");
  assert.equal(outer.searchParams.get("lang"), "zh-CN");
  assert.equal(outer.searchParams.get("site"), "cn");
});

test("tokenBaseOf and callbackUrlOf handle default and empty token prefixes", () => {
  assert.equal(tokenBaseOf(PORTAL), "https://oauth.example.com/cli");
  assert.equal(callbackUrlOf(PORTAL), "https://oauth.example.com/cli/auth");
  assert.equal(tokenBaseOf({ ...PORTAL, tokenPathPrefix: "" }), "https://oauth.example.com");
  assert.equal(tokenBaseOf({ ...PORTAL, tokenPathPrefix: "/" }), "https://oauth.example.com");
  assert.equal(callbackUrlOf({ ...PORTAL, authBackend: "https://oauth.example.com/" }), "https://oauth.example.com/cli/auth");
});

test("tokenFromCallbackQuery normalizes snake_case callback parameters", () => {
  const token = tokenFromCallbackQuery(
    new URLSearchParams(
      "open_id=o1&access_token=a1&refresh_token=r1&expires_at=123&state=s1&site=cn&redirect_url=https%3A%2F%2Fcloud.tencent.com",
    ),
  );
  assert.deepEqual(token, {
    openId: "o1",
    accessToken: "a1",
    refreshToken: "r1",
    expiresAt: 123,
    state: "s1",
    site: "cn",
    redirectUrl: "https://cloud.tencent.com",
  });
  assert.deepEqual(tokenFromCallbackQuery({}), {
    openId: "",
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    state: "",
    site: "",
    redirectUrl: "",
  });
});

test("beginOAuthLogin resolves temp credentials from a loopback callback and closes the server", async () => {
  const fetchImpl = oauthFetch();
  const handle = await beginOAuthLogin({
    portal: PORTAL,
    site: "cn",
    timeoutMs: 5000,
    fetchImpl,
    portStart: 0,
    label: "腾讯云",
  });
  assert.ok(handle.port > 0);
  assert.match(handle.url, /^https:\/\/auth\.example\.com\/open\/authorize\?/);
  assert.equal(handle.settled, false);

  // Non-callback requests (favicon, root probes) do not settle the login.
  const probe = await fetch(`http://127.0.0.1:${handle.port}/favicon.ico`);
  assert.equal(probe.status, 404);
  assert.equal(handle.settled, false);

  const response = await fetch(callbackUrl(handle.port, { state: handle.state }), { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://cloud.tencent.com");

  const result = await handle.promise;
  assert.equal(result.token.openId, "oid-cb");
  assert.equal(result.token.accessToken, "at-callback");
  assert.equal(result.token.refreshToken, "rt-callback");
  assert.equal(result.token.state, handle.state);
  assert.equal(result.credential.secretId, "temp-sid-1");
  assert.equal(result.credential.secretKey, "temp-skey-1");
  assert.equal(result.credential.token, "temp-token-1");
  assert.equal(result.credential.expiresAt, FUTURE);

  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, "https://oauth.example.com/cli/get_temp_cred");
  assert.equal(call.method, "POST");
  assert.equal(call.body.AccessToken, "at-callback");
  assert.equal(call.body.Site, "cn");
  assert.equal(typeof call.body.TraceId, "string");

  // The listener is closed after success.
  await assert.rejects(() => fetch(`http://127.0.0.1:${handle.port}/`));
});

test("wrong state is rejected without settling; the legitimate callback still succeeds", async () => {
  const fetchImpl = oauthFetch();
  const handle = await beginOAuthLogin({ portal: PORTAL, site: "cn", timeoutMs: 5000, fetchImpl, portStart: 0 });

  const bad = await fetch(callbackUrl(handle.port, { state: "attacker-state" }));
  assert.equal(bad.status, 400);
  assert.equal(handle.settled, false);
  assert.equal(fetchImpl.calls.length, 0, "state is verified before exchanging any token");

  const good = await fetch(callbackUrl(handle.port, { state: handle.state }), { redirect: "manual" });
  assert.equal(good.status, 302);
  const result = await handle.promise;
  assert.equal(result.credential.secretKey, "temp-skey-1");
  assert.equal(fetchImpl.calls.length, 1);
});

test("callback without access_token fails the login and does not exchange a token", async () => {
  const fetchImpl = oauthFetch();
  const handle = await beginOAuthLogin({ portal: PORTAL, site: "cn", timeoutMs: 5000, fetchImpl, portStart: 0 });
  const response = await fetch(callbackUrl(handle.port, { state: handle.state, access_token: "" }));
  assert.equal(response.status, 400);
  await assert.rejects(() => handle.promise, /缺少访问令牌/);
  assert.equal(fetchImpl.calls.length, 0);
});

test("get_temp_cred failures reject the login, sanitize browser text and close the server", async () => {
  const fetchImpl = oauthFetch({
    temp: () => jsonResponse({ Error: { Code: "FailedOperation", Message: "user access token error or expire" } }, 502),
  });
  const handle = await beginOAuthLogin({ portal: PORTAL, site: "cn", timeoutMs: 5000, fetchImpl, portStart: 0 });
  const response = await fetch(callbackUrl(handle.port, { state: handle.state }));
  assert.equal(response.status, 400);
  assert.equal(await response.text(), "login failed");
  await assert.rejects(
    () => handle.promise,
    (error) => {
      assert.ok(error instanceof TencentOAuthError);
      assert.equal(error.kind, "oauth_access");
      assert.equal(error.code, "FailedOperation");
      return true;
    },
  );
  await assert.rejects(() => fetch(`http://127.0.0.1:${handle.port}/`));
});

test("beginOAuthLogin times out, cancels via signal and rejects when the port range is exhausted", async () => {
  const timeoutHandle = await beginOAuthLogin({
    portal: PORTAL,
    site: "cn",
    timeoutMs: 80,
    fetchImpl: oauthFetch(),
    portStart: 0,
  });
  await assert.rejects(
    () => timeoutHandle.promise,
    (error) => error instanceof TencentOAuthError && error.kind === "timeout" && /80 毫秒|1 秒|超时/.test(error.message),
  );

  const controller = new AbortController();
  const abortHandle = await beginOAuthLogin({
    portal: PORTAL,
    site: "cn",
    timeoutMs: 5000,
    fetchImpl: oauthFetch(),
    portStart: 0,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(() => abortHandle.promise, (error) => error.name === "AbortError");

  const alreadyAborted = AbortSignal.abort();
  await assert.rejects(
    () => beginOAuthLogin({ portal: PORTAL, timeoutMs: 5000, fetchImpl: oauthFetch(), portStart: 0, signal: alreadyAborted }),
    (error) => error.name === "AbortError",
  );

  // Holding a port makes a one-port range fail cleanly.
  const held = await beginOAuthLogin({ portal: PORTAL, site: "cn", timeoutMs: 5000, fetchImpl: oauthFetch(), portStart: 0 });
  await assert.rejects(
    () =>
      beginOAuthLogin({
        portal: PORTAL,
        site: "cn",
        timeoutMs: 5000,
        fetchImpl: oauthFetch(),
        portStart: held.port,
        portCount: 1,
      }),
    /无法在 .* 范围内找到可用的本机回调端口/,
  );
  held.cancel();
  await assert.rejects(() => held.promise, (error) => error.name === "AbortError");
});

test("getTempCred and refreshUserToken validate payloads and classify backend errors", async () => {
  const fetchImpl = oauthFetch();
  const cred = await getTempCred(PORTAL, "at-1", "cn", { fetchImpl });
  assert.deepEqual(cred, { secretId: "temp-sid-1", secretKey: "temp-skey-1", token: "temp-token-1", expiresAt: FUTURE });
  const refreshed = await refreshUserToken(PORTAL, "rt-1", "oid-1", "cn", { fetchImpl });
  assert.deepEqual(refreshed, { accessToken: "at-refreshed", expiresAt: FUTURE });
  assert.equal(fetchImpl.calls[0].body.AccessToken, "at-1");
  assert.equal(fetchImpl.calls[0].body.Site, "cn");
  assert.equal(fetchImpl.calls[1].body.RefreshToken, "rt-1");
  assert.equal(fetchImpl.calls[1].body.OpenId, "oid-1");
  assert.equal(fetchImpl.calls[1].body.Site, "cn");

  const refreshRejected = oauthFetch({
    refresh: () =>
      jsonResponse(
        { Error: { Code: "FailedOperation.RefreshTokenError", Message: "refresh user access token error!" } },
        502,
      ),
  });
  await assert.rejects(
    () => refreshUserToken(PORTAL, "rt-bad", "oid-1", "cn", { fetchImpl: refreshRejected }),
    (error) => error.kind === "oauth_expired" && error.code === "FailedOperation.RefreshTokenError",
  );

  const incomplete = oauthFetch({ temp: () => jsonResponse({ SecretId: "only-id" }) });
  await assert.rejects(
    () => getTempCred(PORTAL, "at-1", "cn", { fetchImpl: incomplete }),
    (error) => error.kind === "format" && /完整/.test(error.message),
  );

  const network = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => getTempCred(PORTAL, "at-1", "cn", { fetchImpl: network, timeoutMs: 1000 }),
    (error) => error.kind === "network" && /无法连接/.test(error.message),
  );
});

test("ensureTencentCloudCredential reuses a fresh temp credential without network calls", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return jsonResponse({});
  };
  const cache = new Map();
  const state = await ensureTencentCloudCredential(
    { oauth: TEST_OAUTH, cloud: TEST_CLOUD, site: "cn", portal: PORTAL },
    { fetchImpl, now: () => 1_800_000_000_000, cache },
  );
  assert.equal(state.changed, false);
  assert.equal(state.cloud.secretId, TEST_CLOUD.secretId);
  assert.equal(calls, 0);
  assert.equal(cache.size, 0);
});

test("ensureTencentCloudCredential refreshes the access token and temp credential when both expired", async () => {
  const fetchImpl = oauthFetch();
  const cache = new Map();
  const now = () => 1_800_000_000_000;
  const state = await ensureTencentCloudCredential(
    {
      oauth: { ...TEST_OAUTH, accessToken: "at-old", expiresAt: 1_800_000_000 - 10, refreshToken: "rt-old", openId: "oid-old" },
      cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 },
      site: "cn",
      portal: PORTAL,
    },
    { fetchImpl, now, cache, timeoutMs: 5000 },
  );
  assert.equal(state.changed, true);
  assert.equal(state.oauth.accessToken, "at-refreshed");
  assert.equal(state.oauth.expiresAt, FUTURE);
  assert.equal(state.oauth.refreshToken, "rt-old");
  assert.equal(state.oauth.openId, "oid-old");
  assert.equal(state.cloud.secretId, "temp-sid-1");
  assert.equal(state.cloud.expiresAt, FUTURE);
  assert.deepEqual(
    fetchImpl.calls.map((call) => call.path),
    ["/cli/refresh_user_token", "/cli/get_temp_cred"],
  );
  assert.equal(fetchImpl.calls[0].body.RefreshToken, "rt-old");
  assert.equal(fetchImpl.calls[0].body.OpenId, "oid-old");
  assert.equal(fetchImpl.calls[1].body.AccessToken, "at-refreshed");
  assert.equal(fetchImpl.calls[1].body.Site, "cn");
  assert.equal(cache.get("rt-old").cloud.secretId, "temp-sid-1");

  // A second call for the same account reuses the cached credential.
  const again = await ensureTencentCloudCredential(
    {
      oauth: { ...TEST_OAUTH, accessToken: "at-old", expiresAt: 1_800_000_000 - 10, refreshToken: "rt-old", openId: "oid-old" },
      cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 },
      site: "cn",
      portal: PORTAL,
    },
    { fetchImpl, now, cache, timeoutMs: 5000 },
  );
  assert.equal(again.changed, false);
  assert.equal(again.cloud.secretId, "temp-sid-1");
  assert.equal(fetchImpl.calls.length, 2);
});

test("ensureTencentCloudCredential only swaps the temp credential when the access token is still valid", async () => {
  const fetchImpl = oauthFetch();
  const now = () => 1_800_000_000_000;
  const state = await ensureTencentCloudCredential(
    {
      oauth: { ...TEST_OAUTH, accessToken: "at-still-good", expiresAt: 1_800_000_000 + 3600, refreshToken: "rt-1", openId: "oid-1" },
      cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 },
      site: "cn",
      portal: PORTAL,
    },
    { fetchImpl, now, timeoutMs: 5000 },
  );
  assert.equal(state.changed, true);
  assert.equal(state.oauth.accessToken, "at-still-good");
  assert.deepEqual(fetchImpl.calls.map((call) => call.path), ["/cli/get_temp_cred"]);
  assert.equal(fetchImpl.calls[0].body.AccessToken, "at-still-good");
});

test("ensureTencentCloudCredential refreshes the access token when get_temp_cred rejects it, and maps rejected refresh tokens", async () => {
  const fetchImpl = oauthFetch({
    temp: (body, calls) => {
      if (body.AccessToken === "at-rejected") {
        return jsonResponse(
          { Error: { Code: "FailedOperation", Message: "user access token error or expire" } },
          502,
        );
      }
      return jsonResponse({ SecretId: "temp-sid-2", SecretKey: "temp-skey-2", Token: "temp-token-2", ExpiresAt: FUTURE });
    },
  });
  const state = await ensureTencentCloudCredential(
    {
      oauth: { ...TEST_OAUTH, accessToken: "at-rejected", expiresAt: 1_800_000_000 + 3600, refreshToken: "rt-2", openId: "oid-2" },
      cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 },
      site: "cn",
      portal: PORTAL,
    },
    { fetchImpl, now: () => 1_800_000_000_000, timeoutMs: 5000 },
  );
  assert.equal(state.oauth.accessToken, "at-refreshed");
  assert.equal(state.cloud.secretId, "temp-sid-2");
  assert.deepEqual(
    fetchImpl.calls.map((call) => call.path),
    ["/cli/get_temp_cred", "/cli/refresh_user_token", "/cli/get_temp_cred"],
  );

  const rejected = oauthFetch({
    refresh: () =>
      jsonResponse({ Error: { Code: "FailedOperation.RefreshTokenError", Message: "refresh user access token error!" } }, 502),
  });
  await assert.rejects(
    () =>
      ensureTencentCloudCredential(
        {
          oauth: { ...TEST_OAUTH, accessToken: "at-old", expiresAt: 1_800_000_000 - 10, refreshToken: "rt-bad", openId: "oid-1" },
          cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 },
          site: "cn",
          portal: PORTAL,
        },
        { fetchImpl: rejected, now: () => 1_800_000_000_000, timeoutMs: 5000 },
      ),
    (error) => error instanceof TencentOAuthError && error.kind === "oauth_expired",
  );
});

test("ensureTencentCloudCredential rejects missing OAuth state and force bypasses a fresh temp credential", async () => {
  await assert.rejects(
    () =>
      ensureTencentCloudCredential(
        { oauth: {}, cloud: { ...TEST_CLOUD, expiresAt: 1_800_000_000 - 10 }, site: "cn", portal: PORTAL },
        { fetchImpl: oauthFetch(), now: () => 1_800_000_000_000 },
      ),
    (error) => error.kind === "oauth_missing",
  );

  const fetchImpl = oauthFetch();
  const state = await ensureTencentCloudCredential(
    { oauth: TEST_OAUTH, cloud: TEST_CLOUD, site: "cn", portal: PORTAL, force: true },
    { fetchImpl, now: () => 1_800_000_000_000, timeoutMs: 5000 },
  );
  assert.equal(state.changed, true);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].path, "/cli/get_temp_cred");
});
