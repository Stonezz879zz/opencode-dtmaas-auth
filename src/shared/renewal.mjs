// Magpie 账号续期安全助手（跨厂商共享）。
//
// 背景：很多厂商的 refresh token 是一次性轮换（OAuth2 refresh token rotation），
// 多个 Magpie 宿主（网关、CLI 配额进程、插件宿主重启后的新宿主）或同一宿主的多个钩子
// （models / usage / checkin / gateway 401 重试）若同时用同一个 refresh token 续期，
// 先到的会使旧令牌失效，后到的被服务端拒绝（invalid_grant / revoked），并可能被标记为
// signIn: "expired" 导致账号在界面「已退出登录」、账号池全部下线。
//
// 本模块提供两层保护：
//   1. 账号级锁：优先使用 Magpie 的 client.auth.lock（跨进程文件锁，回调收到存储里的最新
//      凭据）；老版本 Magpie 没有 lock 时退化为进程内按 refresh token 单飞。
//   2. 只消费一次：锁内比较存储凭据与调用方手里的 refresh token，若已被别处轮换则直接
//      返回最新凭据，不再调用上游；续期成功立即通过 client.auth.set 写回。

export function createAccountRenewer({ client, providerId, accessOf, refreshOf }) {
  const inflight = new Map();
  const authApi = () => client?.auth;

  function refreshTokenOf(auth) {
    try {
      return String(refreshOf(auth) ?? "").trim();
    } catch {
      return "";
    }
  }

  function accessTokenOf(auth) {
    try {
      return String(accessOf(auth) ?? "").trim();
    } catch {
      return "";
    }
  }

  function hasAuth(auth) {
    return Boolean(auth && typeof auth === "object" && (refreshTokenOf(auth) || accessTokenOf(auth) || auth.key));
  }

  /** 在账号续期锁内运行 fn(lockArg)：lockArg 为锁回调提供的最新存储凭据（老宿主为 undefined）。 */
  async function withLock(auth, fn) {
    const api = authApi();
    if (typeof api?.lock === "function") {
      let ran = false;
      let result;
      let outer;
      try {
        outer = await api.lock({ path: { id: providerId } }, async (stored) => {
          ran = true;
          result = await fn(stored && typeof stored === "object" ? stored : undefined);
          return result;
        });
      } catch (error) {
        if (ran) throw error;
        /* 老宿主 lock 是桩函数，未调用 fn：忽略桩返回，退化为进程内单飞 */
      }
      if (ran) return result !== undefined ? result : outer;
    }
    const token = refreshTokenOf(auth);
    if (token) {
      const running = inflight.get(`${providerId}\n${token}`);
      if (running) return running;
      const run = Promise.resolve().then(() => fn(undefined));
      const tracked = run.finally(() => {
        const key = `${providerId}\n${token}`;
        if (inflight.get(key) === tracked) inflight.delete(key);
      });
      inflight.set(`${providerId}\n${token}`, tracked);
      return tracked;
    }
    return Promise.resolve().then(() => fn(undefined));
  }

  /** 锁内读取存储里的最新凭据：有 lock 回调凭据就用它，其次尝试 client.auth.get，最后退回调用方凭据。 */
  async function latestOf(lockArg, auth) {
    if (hasAuth(lockArg)) return lockArg;
    try {
      const got = await authApi()?.get?.({ path: { id: providerId } });
      const data = got?.data;
      if (hasAuth(data)) return data;
    } catch {
      /* 老宿主可能没有 get */
    }
    return auth;
  }

  async function persist(record) {
    try {
      const api = authApi();
      if (typeof api?.set === "function") await api.set({ path: { id: providerId }, body: record });
    } catch {
      /* best effort */
    }
  }

  /**
   * 安全续期：
   *   run(latest, refreshToken) → 上游刷新，返回需要合并进凭据对象的字段
   *   merge(latest, next) → 合并后的完整凭据（默认 { ...latest, ...next }）
   * 返回 { auth: 合并/最新凭据, renewed: boolean }。
   * 若存储里的 refresh token 已被别处轮换（与调用方手里的不同），直接返回最新凭据且不消耗令牌。
   */
  async function renew(auth, run, merge) {
    return withLock(auth, async (lockArg) => {
      const latest = await latestOf(lockArg, auth);
      const storedToken = refreshTokenOf(latest);
      if (!storedToken) return { auth: latest, renewed: false };
      const mine = refreshTokenOf(auth);
      if (mine && storedToken !== mine) return { auth: latest, renewed: false };
      const next = await run(latest, storedToken);
      const merged = typeof merge === "function" ? merge(latest, next) : { ...latest, ...next };
      if (merged && latest && JSON.stringify(merged) !== JSON.stringify(latest)) await persist(merged);
      return { auth: merged, renewed: true };
    });
  }

  /** 仅凭据字段（供 auth.refresh 返回给 Magpie 合并）：去掉 type 防止老宿主类型漂移。 */
  function fieldsOf(merged, keys = ["access", "refresh", "expires"]) {
    const out = {};
    for (const key of keys) {
      if (merged?.[key] !== undefined) out[key] = merged[key];
    }
    return out;
  }

  return { withLock, latestOf, persist, renew, fieldsOf, refreshTokenOf, accessTokenOf, hasAuth };
}
