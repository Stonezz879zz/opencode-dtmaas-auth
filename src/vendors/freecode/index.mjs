// FreeCode (freecode.sh) provider plugin for Magpie / OpenCode.
//
// Provider id: freecode -> model ids look like freecode/free.
//   - Sign-in: OAuth device flow with DPoP (RFC 9449) sender-constrained tokens
//     and a per-account derived device identity.
//   - Models:  GET /api/workspace/funded-models (authenticated) with built-in
//     known-model fallback.
//   - Usage:   GET /api/workspace/usage (today's used ratio + totals).
//   - Checkin: claims the day's model voucher (/model-vouchers/claim).
//   - Gateway: Anthropic Messages-compatible upstream (provider npm
//     @ai-sdk/anthropic, passthrough) with DPoP headers, engine identity
//     headers, inference-progress envelope unwrapping and turn lifecycle.

import {
  API_ORIGIN,
  AUTH_ORIGIN,
  CLIENT_VERSION,
  DEFAULT_MODEL,
  ENGINE_VERSION,
  ICON,
  ID,
  KNOWN_MODELS,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import {
  accessOf,
  clientHeaders,
  errorText,
  isObject,
  pollDeviceToken,
  refreshAccessToken,
  startDeviceFlow,
} from "./auth.mjs";
import {
  apiOriginOf,
  collectRawOptions,
  inferenceBase,
  normalizeBaseURL,
  normalizeOptions,
  resolveOptions,
  resolveTargetURL,
} from "./config.mjs";
import { dpopProof, generateJwk, validJwk } from "./dpop.mjs";
import { newSalt } from "./identity.mjs";
import { knownModelCatalog, modelsFromCatalog } from "./models.mjs";
import { claimDailyVoucher, readUsage, usageWindows } from "./quota.mjs";
import {
  classifyStatus,
  createFreecodeClient,
  handleFreecodeResponse,
  unwrapEnvelope,
} from "./gateway.mjs";
import { detectIdentity, deviceLabel, hostTimezone, installIdForSalt, nodeArch, nodePlatform } from "./identity.mjs";
import { createAccountRenewer } from "../../shared/renewal.mjs";

const MAX_SIGNIN_ERROR = 500;

function signInError(error) {
  return Object.assign(new Error(String(error?.message ?? error).slice(0, MAX_SIGNIN_ERROR)), {
    signIn: "expired",
  });
}

export async function FreecodePlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("FreecodePlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const sleep = typeof explicitOptions?.sleep === "function"
    ? explicitOptions.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const readOptions = () => resolveOptions(input, explicitOptions);
  const client = input?.client;
  const renewer = createAccountRenewer({
    client,
    providerId: ID,
    accessOf,
    refreshOf: (auth) => String(auth?.refresh ?? ""),
  });

  async function persist(next) {
    try {
      await client?.auth?.set?.({ path: { id: ID }, body: next });
    } catch {
      /* write-back is best effort; auth.refresh retries later */
    }
  }

  function clientFor(getAuth) {
    return createFreecodeClient({ getAuth, persist, fetchImpl, readOptions, now, renewer });
  }

  async function authorizeDevice(context = {}) {
    const options = readOptions();
    const jwk = await generateJwk();
    const baseHeaders = clientHeaders(
      {
        deviceSalt: "",
        timezone: hostTimezone(),
        platform: nodePlatform(),
        arch: nodeArch(),
        deviceLabel: deviceLabel(nodePlatform()),
        version: options.clientVersion,
      },
      { version: options.clientVersion, engineVersion: options.engineVersion, surface: "desktop" },
    );
    delete baseHeaders.authorization;
    delete baseHeaders.dpop;
    delete baseHeaders["x-freecode-machine-identity"];
    let flow;
    try {
      flow = await startDeviceFlow({
        fetchImpl,
        authOrigin: options.authOrigin,
        apiOrigin: options.apiOrigin,
        headers: baseHeaders,
        timeoutMs: options.timeoutMs,
      });
    } catch (error) {
      return { type: "failed", error: `拿不到 FreeCode 设备码：${errorText(error)}` };
    }
    return {
      url: flow.verificationUriComplete || flow.verificationUri,
      instructions: `已在浏览器打开 FreeCode 设备授权页：请先登录 freecode.sh，再确认设备码 ${flow.userCode}。确认后自动完成登录。`,
      method: "auto",
      async callback(_code, { signal } = {}) {
        const deadline = Date.now() + flow.expiresIn * 1000;
        const scale = Number.isFinite(options.pollScale) ? Math.max(0, options.pollScale) : 1;
        while (Date.now() < deadline) {
          if (signal?.aborted) return { type: "failed", error: "登录已取消" };
          let token = null;
          try {
            token = await pollDeviceToken(flow.deviceCode, jwk, {
              fetchImpl,
              authOrigin: options.authOrigin,
              headers: baseHeaders,
              timeoutMs: options.timeoutMs,
            });
          } catch (error) {
            return { type: "failed", error: `FreeCode 设备码兑换失败：${errorText(error)}` };
          }
          if (token) {
            const salt = newSalt();
            const id = detectIdentity(salt);
            const auth = {
              access: token.accessToken,
              refresh: token.refreshToken,
              expires: token.expiresAt,
              dpopJwk: jwk,
              deviceSalt: salt,
              installId: installIdForSalt(salt),
              timezone: hostTimezone(),
              platform: nodePlatform(),
              arch: nodeArch(),
              deviceLabel: deviceLabel(nodePlatform()),
              fingerprint: id.fingerprint,
              quality: id.quality,
            };
            let session = null;
            try {
              session = await clientFor(async () => auth).session(auth);
            } catch {
              /* session info is optional */
            }
            return {
              type: "success",
              access: auth.access,
              refresh: auth.refresh,
              expires: auth.expires,
              dpopJwk: auth.dpopJwk,
              deviceSalt: auth.deviceSalt,
              installId: auth.installId,
              timezone: auth.timezone,
              platform: auth.platform,
              arch: auth.arch,
              deviceLabel: auth.deviceLabel,
              fingerprint: auth.fingerprint,
              quality: auth.quality,
              accountId: session?.userId || session?.email || undefined,
              email: session?.email || undefined,
              name: session?.name || undefined,
            };
          }
          await sleep(Math.max(2, flow.interval) * 1000 * scale);
        }
        return { type: "failed", error: "FreeCode 设备码已过期，请重新登录" };
      },
    };
  }

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      const api = inferenceBase(null, options);
      cfg.provider[ID] ??= {
        name: "FreeCode",
        npm: NPM,
        api,
        passthrough: true,
        website: WEBSITE,
        models: knownModelCatalog(api),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,
      refreshLead: 5 * 60 * 1000,
      keepAlive: false,
      rotating: true,

      methods: [
        {
          type: "oauth",
          label: "浏览器设备码登录（freecode.sh）",
          authorize: (_inputs, context = {}) => authorizeDevice(context),
        },
      ],

      async refresh(auth) {
        if (!auth?.refresh || !validJwk(auth.dpopJwk)) return undefined;
        const options = readOptions();
        try {
          const out = await renewer.renew(
            auth,
            async (latest, refreshToken) => {
              const token = await refreshAccessToken(refreshToken, latest.dpopJwk, {
                fetchImpl,
                authOrigin: options.authOrigin,
                timeoutMs: options.timeoutMs,
              });
              return { access: token.accessToken, refresh: token.refreshToken, expires: token.expiresAt };
            },
            (latest, next) => ({ ...latest, ...next }),
          );
          return { access: out.auth.access, refresh: out.auth.refresh, expires: out.auth.expires };
        } catch (error) {
          if (error?.code === "invalid_grant" || error?.status === 401) {
            throw signInError("FreeCode 拒绝了这次登录（refresh token 失效）");
          }
          throw error;
        }
      },

      async loader(getAuth) {
        const initial = await getAuth();
        if (!accessOf(initial) && !initial?.refresh) return {};
        const options = readOptions();
        const api = clientFor(getAuth);
        return {
          baseURL: inferenceBase(initial, options),
          apiKey: accessOf(initial),
          fetch: (fetchInput, init) => api.inference(fetchInput, init),
        };
      },

      async usage(getAuth) {
        const api = clientFor(getAuth);
        return readUsage(api);
      },

      async checkin(getAuth) {
        const api = clientFor(getAuth);
        return claimDailyVoucher(api);
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = isObject(provider?.models) ? provider.models : {};
        const auth = context?.auth;
        if (!auth?.refresh || !validJwk(auth.dpopJwk)) return previous;
        const options = readOptions();
        const api = clientFor(async () => auth);
        try {
          const catalog = await api.fundedModels();
          const baseURL = inferenceBase(auth, options);
          const models = modelsFromCatalog(catalog, { baseURL });
          return Object.keys(models).length ? models : previous;
        } catch (error) {
          if (error?.status === 401) throw signInError(`FreeCode 登录已失效：${errorText(error)}`);
          return previous;
        }
      },
    },
  };
}

export const _freecode = {
  ID,
  NPM,
  API_ORIGIN,
  AUTH_ORIGIN,
  DEFAULT_MODEL,
  KNOWN_MODELS,
  CLIENT_VERSION,
  ENGINE_VERSION,
  WEBSITE,
  ICON,
  validJwk,
  generateJwk,
  dpopProof,
  normalizeBaseURL,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  apiOriginOf,
  inferenceBase,
  resolveTargetURL,
  knownModelCatalog,
  modelsFromCatalog,
  usageWindows,
  readUsage,
  claimDailyVoucher,
  classifyStatus,
  createFreecodeClient,
  handleFreecodeResponse,
  unwrapEnvelope,
  clientHeaders,
  detectIdentity,
  installIdForSalt,
  newSalt,
  refreshAccessToken,
  pollDeviceToken,
  startDeviceFlow,
  accessOf,
  errorText,
};
