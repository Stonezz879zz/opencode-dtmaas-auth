import test from "node:test";
import assert from "node:assert/strict";

import { createAccountRenewer } from "../../src/shared/renewal.mjs";

const accessOf = (auth) => String(auth?.access ?? "");
const refreshOf = (auth) => String(auth?.refresh ?? "");

test("并发续期只消费一次 refresh token，并在锁内持久化", async () => {
  let store = { type: "oauth", access: "old-access", refresh: "old-refresh", expires: 1 };
  let calls = 0;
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
  const renewer = createAccountRenewer({
    client: {
      auth: {
        lock,
        set: async ({ body }) => {
          store = body;
        },
      },
    },
    providerId: "demo",
    accessOf,
    refreshOf,
  });
  const run = async () => {
    calls += 1;
    const n = calls;
    await new Promise((r) => setTimeout(r, 20));
    return { access: `new-access-${n}`, refresh: `new-refresh-${n}`, expires: Date.now() + 3600_000 };
  };
  const [a, b] = await Promise.all([
    renewer.renew({ ...store }, run),
    renewer.renew({ ...store }, run),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.auth.access, "new-access-1");
  assert.equal(b.auth.access, "new-access-1");
  assert.equal(store.access, "new-access-1");
  assert.equal(store.refresh, "new-refresh-1");
});

test("存储里的 refresh token 已被别处轮换时，不再消耗旧令牌", async () => {
  let calls = 0;
  let store = { type: "oauth", access: "fresh-access", refresh: "fresh-refresh", expires: Date.now() + 3600_000 };
  const renewer = createAccountRenewer({
    client: {
      auth: {
        lock: async (_opts, fn) => fn(structuredClone(store)),
        set: async ({ body }) => {
          store = body;
        },
      },
    },
    providerId: "demo",
    accessOf,
    refreshOf,
  });
  const out = await renewer.renew(
    { type: "oauth", access: "stale-access", refresh: "old-refresh", expires: 1 },
    async () => {
      calls += 1;
      return { access: "should-not-happen", refresh: "should-not-happen", expires: 0 };
    },
  );
  assert.equal(calls, 0);
  assert.equal(out.renewed, false);
  assert.equal(out.auth.access, "fresh-access");
  assert.equal(store.refresh, "fresh-refresh");
});

test("无 auth.lock 的老宿主下进程内按 refresh token 单飞", async () => {
  let calls = 0;
  const renewer = createAccountRenewer({
    client: { auth: { set: async () => {} } },
    providerId: "demo",
    accessOf,
    refreshOf,
  });
  const run = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { access: "a", refresh: "r", expires: 1 };
  };
  const [a, b] = await Promise.all([
    renewer.renew({ type: "oauth", access: "old", refresh: "same" }, run),
    renewer.renew({ type: "oauth", access: "old", refresh: "same" }, run),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.auth.refresh, "r");
  assert.equal(b.auth.refresh, "r");
});

test("老宿主 auth.lock 为桩函数（不调用回调）时仍能续期", async () => {
  let calls = 0;
  const store = { type: "oauth", access: "old", refresh: "old-refresh", expires: 1 };
  const renewer = createAccountRenewer({
    client: {
      auth: {
        lock: async () => ({ data: undefined }),
        set: async () => {
          calls += 1;
        },
      },
    },
    providerId: "demo",
    accessOf,
    refreshOf,
  });
  const out = await renewer.renew(store, async () => ({ access: "new", refresh: "new-refresh", expires: Date.now() + 3600_000 }));
  assert.equal(out.auth.access, "new");
  assert.equal(calls, 1);
});
