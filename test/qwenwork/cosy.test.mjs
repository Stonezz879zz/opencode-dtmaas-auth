import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildCosyHeaders, decodeBody, encodeBody, looksEncoded } from "../../src/vendors/qwenwork/cosy.mjs";
import { createPkce, newNonce } from "../../src/vendors/qwenwork/auth.mjs";
import { CN, INTL, makeAuth } from "./helpers.mjs";

test("COSY body encoding round-trips UTF-8 JSON", () => {
  for (const text of [
    "{}",
    '{"messages":[{"role":"user","content":"你好，QwenWork"}]}',
    "a",
    "ab",
    "abc",
    "x".repeat(1000),
  ]) {
    const wire = encodeBody(text);
    assert.ok(looksEncoded(wire), `encoded string should look encoded: ${wire.slice(0, 20)}`);
    assert.equal(decodeBody(wire), text);
  }
  assert.equal(looksEncoded('{"a":1}'), false);
  assert.equal(looksEncoded(""), false);
});

test("COSY headers carry the expected envelope fields", () => {
  const auth = makeAuth("test-token", CN);
  const credential = { token: auth.key, user: auth.metadata.user };
  const { headers } = buildCosyHeaders({
    url: "https://gateway.qwenwork.cn/algo/api/v2/model/list?Encode=1",
    credential,
    machineId: "machine-1",
    cosyVersion: CN.cosyVersion,
    mode: "json",
    nowSeconds: 1_700_000_000,
  });
  assert.match(headers.Authorization, /^Bearer COSY\.[A-Za-z0-9+/=]+\.[0-9a-f]{32}$/);
  assert.equal(headers["Cosy-Date"], "1700000000");
  assert.equal(headers["Cosy-User"], "user-cn");
  assert.equal(headers["Cosy-MachineId"], "machine-1");
  assert.equal(headers["Cosy-MachineToken"], "machine-1");
  assert.equal(headers["Cosy-Version"], CN.cosyVersion);
  assert.equal(headers["Cosy-Organization-Id"], "org-cn");
  assert.equal(headers["Cosy-Scene"], "assistant");
  assert.equal(headers["Cosy-Business-Product"], "qoder_work");
  assert.equal(headers["Login-Version"], "v2");
  assert.equal(headers.Accept, "application/json");
  assert.equal(headers["X-Model-Key"], undefined);
});

test("chat mode adds X-Model-Key and SSE accept header", () => {
  const auth = makeAuth("test-token", INTL);
  const { headers } = buildCosyHeaders({
    url: `${INTL.gateway}/algo/api/v2/service/pro/sse/agent_chat_generation?Encode=1`,
    credential: { token: auth.key, user: auth.metadata.user },
    machineId: "machine-2",
    cosyVersion: INTL.cosyVersion,
    body: encodeBody("{}"),
    mode: "chat",
    modelKey: "qwork-auto",
    nowSeconds: 1_700_000_000,
  });
  assert.equal(headers["X-Model-Key"], "qwork-auto");
  assert.equal(headers.Accept, "text/event-stream");
  assert.equal(headers["Cosy-Version"], INTL.cosyVersion);
  assert.equal(headers["Cosy-Organization-Id"], "org-intl");
});

test("PKCE verifier/challenge and nonce match the device-flow contract", () => {
  const { verifier, challenge } = createPkce();
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
  assert.match(newNonce(), /^[0-9a-f-]{36}$/);
});
