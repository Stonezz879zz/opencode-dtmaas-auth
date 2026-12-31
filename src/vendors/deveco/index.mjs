// DevEco Code (华为 DevEco Code / CodeGenie) provider plugin for Magpie / OpenCode.
//
// Provider id: deveco -> model ids from the account's own modelConfig.
//   - Sign-in: HUAWEI ID browser loopback sign-in (ports 10101, 34567-34570,
//     /console/DevEcoIDE/apply) or pasting a JWT; JWT is the lasting refresh
//     credential, traded for a 30-minute access token via jwToken/check.
//   - Models:  GET /codeGenie/modelConfig (account list, blacklist excluded).
//   - Usage:   POST /codeGenie/credit/query (credits), falling back to the
//     hourly/weekly/monthly queryUsageQuota windows.
//   - Gateway: /sse/codeGenie/maas/v2 with DevEco Code 0.3.1's headers
//     (deveco/0.3.1-stable UA, x-deveco-client, Chat-Id, 30-char ses_/msg_
//     ids), no-stream path for non-stream calls, exitSessionQueue after each
//     call, and suspended-account (403) tracking.

import http from "node:http";
import { randomBytes } from "node:crypto";

import {
  APP_ID,
  ACCESS_MS,
  CLIENT_VERSION,
  ICON,
  ID,
  MESSAGES,
  NAME,
  NPM,
  PORTS,
  REFRESH_LEAD_MS,
  STUDIO,
  WEBSITE,
} from "./constants.mjs";
import {
  checkJwt,
  decodeJwt,
  jwtFor,
  jwtFromInput,
  suspensionOf,
  suspendedReply,
} from "./auth.mjs";
import { resolveOptions } from "./config.mjs";
import { modelsOf } from "./models.mjs";
import { readUsage } from "./quota.mjs";
import { createDevecoGateway } from "./gateway.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;
const REFUSED_SESSIONS = "DevEco Code refused this sign-in; sign in again";

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

async function listenLoopback(ports = PORTS) {
  let last;
  for (const port of ports) {
    try {
      return await listenOn(port);
    } catch (error) {
      last = error;
    }
  }
  throw new Error(`端口 ${ports.join(", ")} 均被占用（是否同时登录了 DevEco Code？）：${last?.message ?? last}`);
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(body));
  });
}

function waitForCallback(server, { state, timeoutMs = 600_000, signal } = {}) {
  const success = `${STUDIO}/console/DevEcoCode/loginSuccess`;
  const failed = `${STUDIO}/console/DevEcoCode/loginFailed`;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, new Error("登录已取消"));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(reject, new Error("等待登录回调超时，请重试")), timeoutMs);
    server.on("request", async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404);
        return res.end("Not Found");
      }
      const body = req.method === "POST" ? await readBody(req) : "";
      const params = body.trim() ? new URLSearchParams(body) : url.searchParams;
      const go = (to) => {
        res.writeHead(302, { Location: to });
        res.end();
      };
      if (params.get("code") !== state) {
        res.writeHead(400);
        return res.end("Bad Request");
      }
      const quit = params.get("quit");
      if (quit === "true" || quit === "access_denied") {
        go(failed);
        return finish(reject, new Error("已在浏览器中取消登录"));
      }
      const tempToken = params.get("tempToken");
      const siteId = params.get("siteId");
      if (!tempToken || !siteId) {
        go(failed);
        return finish(reject, new Error("登录页没有返回 tempToken"));
      }
      if (siteId !== "1") {
        go(failed);
        return finish(reject, new Error(MESSAGES.CHINA_ACCOUNT_ONLY));
      }
      go(success);
      finish(resolve, tempToken);
    });
  });
}

function suspensionStore(now) {
  const holds = new Map();
  return {
    of(jwt) {
      if (!jwt) return null;
      const hold = holds.get(jwt);
      if (!hold) return null;
      if (now() >= hold.until) {
        holds.delete(jwt);
        return null;
      }
      return hold;
    },
    add(jwt, hold) {
      holds.set(jwt, hold);
    },
  };
}

export async function DevecoPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("DevecoPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const timezone = typeof explicitOptions?.timezone === "function" ? explicitOptions.timezone : () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  };
  const readOptions = () => resolveOptions(input, explicitOptions);
  const studio = () => readOptions().studio || STUDIO;
  const client = input?.client;
  const suspensions = suspensionStore(now);
  const renewed = new Map();
  let known = {};
  let activeLogin = null;
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf: (auth) => String(auth?.access ?? ""),
    refreshOf: (auth) => String(auth?.refresh ?? ""),
  });

  async function persist(record) {
    await renewer.persist(record);
  }

  async function renewAccess(auth) {
    const out = await renewer.withLock(auth, async (lockArg) => {
      const latest = await renewer.latestOf(lockArg, auth);
      if (!latest?.refresh) return { auth: latest, renewed: false };
      if (latest.access && (latest.expires ?? 0) - now() > 30_000) return { auth: latest, renewed: false };
      const { access, realName } = await checkJwt(fetchImpl, latest.refresh, true);
      if (!realName) throw Object.assign(new Error(MESSAGES.REAL_NAME), { signIn: "expired" });
      const next = { ...latest, access, expires: now() + ACCESS_MS };
      renewed.set(latest.refresh, { access, expires: next.expires });
      await persist(next);
      return { auth: next, renewed: true };
    });
    return out.auth;
  }

  async function resolveAccess(auth) {
    if (!auth?.refresh) return "";
    const mine = renewed.get(auth.refresh);
    const best = mine && mine.expires > (auth.expires ?? 0) ? mine : auth;
    if (best.access && (best.expires ?? 0) - now() > 30_000) return best.access;
    const merged = await renewAccess(auth);
    return merged.access || "";
  }

  const gateway = createDevecoGateway({
    getAuth: async () => (typeof explicitOptions?.getAuth === "function" ? explicitOptions.getAuth() : null),
    resolveAccess,
    fetchImpl,
    now,
    timezone,
    known: new Proxy({}, { get: (_t, key) => known[key] }),
    suspensions,
  });
  // Gateway calls getAuth; rebuild it per loader with the real getAuth below.
  function gatewayFor(getAuth) {
    return createDevecoGateway({
      getAuth,
      resolveAccess,
      fetchImpl,
      now,
      timezone,
      known: new Proxy({}, { get: (_t, key) => known[key] }),
      suspensions,
    });
  }

  async function finishSignIn(jwt) {
    const { access, realName } = await checkJwt(fetchImpl, jwt, true);
    if (!realName) throw new Error(MESSAGES.REAL_NAME);
    const claims = decodeJwt(jwt);
    const userId = typeof claims.userId === "string" || typeof claims.userId === "number" ? String(claims.userId) : "";
    const username = typeof claims.userName === "string" ? claims.userName.trim() : "";
    return {
      type: "success",
      access,
      refresh: jwt,
      expires: now() + ACCESS_MS,
      ...(userId || username ? { accountId: userId || username } : {}),
      ...(username ? { username } : {}),
    };
  }

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: `${studio()}/sse/codeGenie/maas/v2`,
        website: WEBSITE,
        models: {},
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      refreshLead: REFRESH_LEAD_MS,
      keepAlive: false,
      rotating: true,

      methods: [
        {
          type: "api",
          label: "粘贴 JWT token（无浏览器 / 远程机器）",
          prompts: [
            {
              type: "password",
              key: "jwt",
              message: "DevEco Code JWT token（或 JWT.json 的内容）",
              placeholder: "eyJ…",
              validate: (value) => (jwtFromInput(value).split(".").length === 3 ? undefined : "请粘贴有效的 JWT（三个点分段，或含 jwtToken 的 JSON）"),
            },
          ],
          async authorize(inputs = {}) {
            try {
              const jwt = jwtFromInput(inputs.jwt ?? inputs.apiKey ?? inputs.key ?? "");
              if (jwt.split(".").length !== 3) return { type: "failed", error: "不是有效的 JWT token" };
              return await finishSignIn(jwt);
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR) };
            }
          },
        },
        {
          type: "oauth",
          label: "华为账号登录（浏览器回环回调）",
          async authorize(_inputs, context = {}) {
            let server;
            try {
              server = await listenLoopback();
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR) };
            }
            if (activeLogin) {
              try {
                activeLogin.close();
              } catch {
                /* ignore */
              }
            }
            const state = randomBytes(16).toString("hex");
            const port = server.address().port;
            const waiting = waitForCallback(server, {
              state,
              timeoutMs: readOptions().loginWaitMs,
              signal: context?.signal,
            });
            waiting.catch(() => {});
            activeLogin = { close: () => server.close() };
            return {
              url: `${studio()}/console/DevEcoIDE/apply?port=${port}&appid=${APP_ID}&code=${state}`,
              instructions:
                "请在浏览器中用华为账号登录（需中国大陆账号并已完成实名认证，且本机已同意 DevEco Code 产品协议）。登录成功后会自动完成。",
              method: "auto",
              async callback() {
                try {
                  const tempToken = await waiting;
                  const jwt = await jwtFor(fetchImpl, tempToken);
                  return await finishSignIn(jwt);
                } catch (error) {
                  return { type: "failed", error: String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR) };
                } finally {
                  try {
                    server.close();
                  } catch {
                    /* ignore */
                  }
                  if (activeLogin?.close === server.close) activeLogin = null;
                }
              },
            };
          },
        },
      ],

      async refresh(auth) {
        if (!auth?.refresh) return undefined;
        const merged = await renewAccess(auth);
        return { access: merged.access, expires: merged.expires };
      },

      async loader(getAuth) {
        const initial = await getAuth();
        if (!initial?.refresh) return {};
        return {
          baseURL: `${studio()}/sse/codeGenie/maas/v2`,
          apiKey: initial.access || "",
          fetch: (fetchInput, init) => gatewayFor(getAuth)(fetchInput, init),
        };
      },

      async usage(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取 DevEco Code 账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        if (!auth?.refresh) return { windows: [], error: "DevEco Code 未登录", signIn: "expired" };
        const hold = suspensions.of(auth.refresh);
        if (hold) return { windows: [], error: hold.said + "（账号已被暂停使用，恢复前不会发送请求）", signIn: "kept" };
        try {
          const access = await resolveAccess(auth);
          return await readUsage({ studio: studio(), access, fetchImpl, timeoutMs: readOptions().timeoutMs });
        } catch (error) {
          return {
            windows: [],
            error: `读取 DevEco Code 额度失败：${error?.message ?? error}`,
            signIn: error?.signIn === "expired" ? "expired" : "kept",
          };
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const auth = context?.auth;
        if (auth?.type !== "oauth" || !auth?.refresh) return previous;
        if (suspensions.of(auth.refresh)) return previous;
        let access;
        try {
          access = await resolveAccess(auth);
        } catch (error) {
          if (error?.signIn === "expired") throw Object.assign(new Error(error.message), { signIn: "expired" });
          throw error;
        }
        let res;
        try {
          res = await fetchImpl(`${studio()}/codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.${CLIENT_VERSION}`, {
            headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
            signal: context?.signal ?? AbortSignal.timeout(15_000),
            redirect: "error",
          });
        } catch {
          return previous;
        }
        if (res.status === 403) {
          const text = await res.text().catch(() => "");
          const found = suspensionOf(text, now());
          if (found) {
            suspensions.add(auth.refresh, found);
            return previous;
          }
          throw Object.assign(new Error(REFUSED_SESSIONS), { signIn: "expired" });
        }
        if (res.status === 401) throw Object.assign(new Error(REFUSED_SESSIONS), { signIn: "expired" });
        if (!res.ok) throw new Error(`DevEco Code 模型列表 HTTP ${res.status}`);
        let body;
        try {
          body = await res.json();
        } catch {
          throw new Error("DevEco Code 模型列表不是 JSON");
        }
        known = modelsOf(body, studio());
        return known;
      },
    },
  };
}

export const _deveco = {
  ID,
  NAME,
  NPM,
  ICON,
  STUDIO,
  CLIENT_VERSION,
  PORTS,
  APP_ID,
  MESSAGES,
};
