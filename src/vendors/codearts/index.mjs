// 华为云 CodeArts (码道) provider plugin for Magpie / OpenCode.
//
// Provider id: codearts -> model ids like codearts/glm-5.3.
//   - Sign-in: Huawei Cloud OAuth (PKCE + ES256 DPoP to STS) via loopback, or
//     pasting a temporary credential JSON (AK/SK/security token). STS answers
//     temporary AK/SK/security-token credentials and a refresh token.
//   - Models:  snap /v1/model/builtin (signed), built-in snapshot fallback.
//   - Usage:   signed snap credit overview / statistics.
//   - Checkin: daily free benefit claim (POST /api/v1/benefit/claim).
//   - Gateway: signed SDK-HMAC-SHA256 requests to snap-access chat
//     completions with the CodeArts Agent's UA and stable session/turn ids;
//     expired credentials are refreshed once on 401/APIG.0613/DEV.*.

import http from "node:http";
import { randomBytes } from "node:crypto";

import {
  CHAT_API_BASE,
  CLIENT_ID,
  CREDIT_OVERVIEW_URL,
  ICON,
  ID,
  NAME,
  NPM,
  REDIRECT_PATH,
  REFRESH_LEAD_MS,
  WEBSITE,
} from "./constants.mjs";
import {
  buildLoginUrl,
  credentialFromToken,
  credentialOf,
  exchangeCode,
  expiresFromCredential,
  generateDpopKey,
  makePkce,
  profileOf,
  refreshCredential,
  safeJson,
  signInFromCredential,
  signedFetch,
} from "./auth.mjs";
import { normalizeOptions, resolveOptions } from "./config.mjs";
import { listModels, fallbackCatalog } from "./models.mjs";
import { claimBenefit, readUsage } from "./quota.mjs";
import { classifySignIn, gatewayFetch } from "./gateway.mjs";
import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

function normalizeCredentialInput(raw) {
  const json = safeJson(raw);
  if (!isObject(json)) return null;
  const flat = isObject(json.credential) ? json.credential : json;
  const pick = (...keys) => {
    for (const k of keys) {
      if (typeof flat[k] === "string" && flat[k].trim()) return flat[k].trim();
    }
    return "";
  };
  const cred = {
    access_key_id: pick("access_key_id", "accessKeyId", "accessKey", "AK", "ak"),
    secret_access_key: pick("secret_access_key", "secretAccessKey", "secretKey", "SK", "sk"),
    security_token: pick("security_token", "securityToken", "securitytoken", "token", "security_token_value"),
    expires_at: pick("expires_at", "expiresAt", "expiration", "expireAt"),
    refresh_token: pick("refresh_token", "refreshToken", "refresh"),
    code_verifier: pick("code_verifier"),
    dpop_private_key_jwk: flat.dpop_private_key_jwk ?? flat.dpopPrivateKeyJwk ?? null,
    domain_id: pick("domain_id", "domainId"),
    user_id: pick("user_id", "userId"),
    user_name: pick("user_name", "userName"),
    station: pick("station", "stationType") || "mainland",
    session_id: pick("session_id", "sessionId") || randomBytes(16).toString("hex"),
  };
  if (!cred.access_key_id || !cred.secret_access_key || !cred.security_token) return null;
  return cred;
}

function listenLoopback() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

function waitForCode(server, { timeoutMs = 180_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("等待华为云登录回调超时")), timeoutMs);
    if (signal?.aborted) return finish(reject, new Error("登录已取消"));
    signal?.addEventListener?.("abort", () => finish(reject, new Error("登录已取消")), { once: true });
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== REDIRECT_PATH) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("CodeArts login finished. You can close this tab.");
      const code = url.searchParams.get("code");
      if (!code) return finish(reject, new Error("华为云登录页没有返回授权码"));
      finish(resolve, code);
    });
  });
}

export async function CodeartsPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("CodeartsPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  let activeLogin = null;
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf: (auth) => String(auth?.access ?? ""),
    refreshOf: (auth) => credentialOf(auth)?.refresh_token ?? String(auth?.refresh ?? ""),
  });

  async function persist(cred) {
    if (!cred) return;
    const record = signInFromCredential(cred, profileOf(cred));
    try {
      await client?.auth?.set?.({ path: { id: ID }, body: { ...record, expires: expiresFromCredential(cred), refresh: cred.refresh_token ?? "" } });
    } catch {
      /* best effort */
    }
  }

  async function refreshAuth(auth) {
    const callerToken = credentialOf(auth)?.refresh_token ?? "";
    return renewer.withLock(auth, async (lockArg) => {
      const latest = await renewer.latestOf(lockArg, auth);
      const cred = credentialOf(latest);
      if (!cred) throw Object.assign(new Error("CodeArts 未登录"), { signIn: "expired" });
      // 存储里的凭据已被别处续期：直接使用新的，不再消耗旧 refresh token。
      if (callerToken && cred.refresh_token && cred.refresh_token !== callerToken) return cred;
      const next = await refreshCredential(cred, fetchImpl);
      await persist(next);
      return next;
    });
  }

  async function ensureCred(auth) {
    const cred = credentialOf(auth);
    if (!cred) return null;
    if (cred.refresh_token && expiresFromCredential(cred) - now() < 2 * 60_000) {
      try {
        return await refreshAuth(auth);
      } catch {
        return cred;
      }
    }
    return cred;
  }

  async function validateCred(cred) {
    try {
      const res = await signedFetch(cred, "GET", CREDIT_OVERVIEW_URL, { fetchImpl, timeoutMs: 10_000 });
      if (res.status === 401) return { ok: false, error: `华为云凭据被拒绝（HTTP 401）` };
      return { ok: true };
    } catch {
      return { ok: true };
    }
  }

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: CHAT_API_BASE,
        website: WEBSITE,
        models: fallbackCatalog(),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 3,
      refreshLead: REFRESH_LEAD_MS,
      keepAlive: false,
      rotating: true,

      methods: [
        {
          type: "oauth",
          label: "华为云浏览器登录（PKCE + DPoP）",
          async authorize(_inputs, context = {}) {
            if (activeLogin) activeLogin.close();
            let server;
            try {
              server = await listenLoopback();
            } catch (error) {
              return { type: "failed", error: String(error?.message ?? error) };
            }
            const port = server.address().port;
            const pkce = makePkce();
            const keyPair = await generateDpopKey();
            const codePromise = waitForCode(server, { signal: context?.signal });
            codePromise.catch(() => {});
            activeLogin = { close: () => server.close() };
            return {
              url: buildLoginUrl(port, pkce),
              opened: true,
              method: "auto",
              instructions: "已在浏览器打开华为云登录授权页。请用华为云账号登录并同意授权；页面会自动回调到本机完成登录。",
              async callback() {
                try {
                  const code = await codePromise;
                  const tokenData = await exchangeCode({ code, verifier: pkce.verifier, port, keyPair, fetchImpl });
                  const cred = credentialFromToken(tokenData, pkce.verifier, keyPair);
                  return signInFromCredential(cred, profileOf(cred));
                } catch (error) {
                  return { type: "failed", error: sanitizeMessage(error?.message ?? error, [], MAX_SIGNIN_ERROR) };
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
        {
          type: "oauth",
          label: "粘贴华为云临时凭据 JSON（AK / SK / security token）",
          prompts: [
            {
              type: "password",
              key: "credential",
              message: "华为云临时凭据 JSON（access_key_id / secret_access_key / security_token / expires_at）",
              placeholder: "{\"access_key_id\":\"…\",\"secret_access_key\":\"…\",\"security_token\":\"…\"}",
            },
          ],
          async authorize(inputs) {
            const cred = normalizeCredentialInput(inputs?.credential ?? inputs?.token ?? "");
            if (!cred) return { type: "failed", error: "未识别到有效凭据（需要 access_key_id / secret_access_key / security_token）" };
            const check = await validateCred(cred);
            if (!check.ok) return { type: "failed", error: check.error };
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在校验华为云凭据…",
              async callback() {
                return signInFromCredential(cred, profileOf(cred));
              },
            };
          },
        },
      ],

      async refresh(auth) {
        const cred = credentialOf(auth);
        if (!cred) return undefined;
        try {
          const next = await refreshAuth(auth);
          return { access: JSON.stringify(next), refresh: next.refresh_token ?? "", expires: expiresFromCredential(next) };
        } catch (error) {
          if (error?.signIn === "expired") throw Object.assign(new Error(String(error.message).slice(0, MAX_SIGNIN_ERROR)), { signIn: "expired" });
          throw error;
        }
      },

      async loader(getAuth) {
        const initial = await getAuth();
        if (!credentialOf(initial)) return {};
        return {
          baseURL: CHAT_API_BASE,
          apiKey: "huawei-signed",
          fetch: (fetchInput, init) => gatewayFetch(fetchInput, init, { getAuth, fetchImpl, readOptions }),
        };
      },

      async usage(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { windows: [], error: `读取 CodeArts 账号失败：${error?.message ?? error}`, signIn: "kept" };
        }
        const cred = await ensureCred(auth);
        if (!cred) return { windows: [], error: "CodeArts 未登录", signIn: "expired" };
        return readUsage({ cred, signedFetch, fetchImpl, timeoutMs: readOptions().timeoutMs });
      },

      async checkin(getAuth) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { outcome: "failed", message: `读取 CodeArts 账号失败：${error?.message ?? error}` };
        }
        const cred = await ensureCred(auth);
        if (!cred) return { outcome: "failed", message: "CodeArts 未登录", signIn: "expired" };
        if (cred.station === "international") return { outcome: "inactive", message: "国际站没有每日免费额度领取" };
        return claimBenefit({ cred, signedFetch, fetchImpl, timeoutMs: readOptions().timeoutMs });
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const auth = context?.auth;
        const cred = await ensureCred(auth);
        if (!cred) return Object.keys(previous).length ? previous : fallbackCatalog();
        try {
          return await listModels({ cred, signedFetch, fetchImpl, timeoutMs: readOptions().timeoutMs, signal: context?.signal });
        } catch (error) {
          if (error?.signIn === "expired") throw Object.assign(new Error(error.message), { signIn: "expired" });
          return Object.keys(previous).length ? previous : fallbackCatalog();
        }
      },
    },
  };
}

export const _codearts = {
  ID,
  NAME,
  NPM,
  ICON,
  CHAT_API_BASE,
  normalizeOptions,
  resolveOptions,
  normalizeCredentialInput,
  credentialOf,
  generateDpopKey,
  makePkce,
  buildLoginUrl,
  exchangeCode,
  refreshCredential,
  signedFetch,
  signInFromCredential,
  profileOf,
  listModels,
  fallbackCatalog,
  readUsage,
  claimBenefit,
  classifySignIn,
  gatewayFetch,
};
