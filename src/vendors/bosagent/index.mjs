// BosAgent provider plugin for Magpie / OpenCode.
//
// Provider id: bosagent -> model ids look like bosagent/DeepSeek-V4.1-Flash.
//
// BosAgent's official channel is served by BosAgent's own hosted API
// (https://bos-agent-api.bosagent.cn) and billed in Credits. Every request
// carries a BOS-AUTH-V2 signed envelope (P-256 ECDSA), see auth.mjs for the
// recovered algorithm. Credentials are imported from a locally installed
// desktop BosAgent (meta.db) or pasted as JSON:
//   {"userId":"...","deviceId":"...","privateKey":"-----BEGIN PRIVATE KEY-----..."}

import {
  BASE,
  CHAT_URL,
  DEFAULT_OPTIONS,
  FALLBACK_MODELS,
  ICON,
  ID,
  MODELS_URL,
  NAME,
  NPM,
  WEBSITE,
} from "./constants.mjs";
import {
  credentialOf,
  credentialProblem,
  importLocalCredential,
  isSignedIn,
  pairURLOf,
  parseCredentialInput,
  signInRecord,
  signRequest,
  regionOf,
} from "./auth.mjs";
import {
  baseURLOf,
  collectRawOptions,
  modelsURLOf,
  normalizeOptions,
  resolveOptions,
} from "./config.mjs";
import { discoverModels, fallbackCatalog } from "./models.mjs";
import { performCheckin, readUsage, usageFromOverview } from "./quota.mjs";
import { gatewayFetch, signedIn } from "./gateway.mjs";
import { sanitizeMessage } from "../../shared/util.mjs";

export async function BosagentPlugin(input = {}, explicitOptions = {}) {
  const fetchImpl =
    typeof explicitOptions?.fetchImpl === "function"
      ? explicitOptions.fetchImpl
      : typeof input?.fetchImpl === "function"
        ? input.fetchImpl
        : globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("BosagentPlugin needs a fetch implementation");
  const now = typeof explicitOptions?.now === "function" ? explicitOptions.now : () => Date.now();
  const readOptions = () => resolveOptions(input, explicitOptions);

  return {
    async config(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (!cfg.provider || typeof cfg.provider !== "object") cfg.provider = {};
      const options = readOptions();
      cfg.provider[ID] ??= {
        name: NAME,
        npm: NPM,
        api: options.baseURL,
        website: WEBSITE,
        models: fallbackCatalog(options.baseURL),
      };
    },

    auth: {
      provider: ID,
      icon: ICON,
      maxConcurrency: 4,

      methods: [
        {
          type: "oauth",
          label: "导入本机 BosAgent 凭据（读取已安装桌面端 meta.db）",
          async authorize() {
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions:
                "读取本机 BosAgent 桌面端登录态（%APPDATA%\\BosAgent-cn\\host\\bos-sdk\\meta.db）中的 userId / deviceId / auth_private_key。若未安装桌面端，请改用「粘贴凭据 JSON」。",
              async callback() {
                const credential = await importLocalCredential();
                if (!credential) {
                  throw new Error(
                    "未找到本机 BosAgent 凭据（meta.db）。请先登录 BosAgent 桌面端，或改用「粘贴凭据 JSON」。",
                  );
                }
                return signInRecord(credential, now());
              },
            };
          },
        },
        {
          type: "api",
          label: "粘贴凭据 JSON（userId + deviceId + privateKey）",
          prompts: [
            {
              type: "text",
              key: "credential",
              message: "粘贴 BosAgent 凭据 JSON（userId / deviceId / privateKey）",
              placeholder: '{"userId":"7725...","deviceId":"7725...","privateKey":"-----BEGIN PRIVATE KEY-----\\n..."}',
              validate: (value) => (credentialProblem(value) || undefined),
            },
          ],
          async authorize({ credential } = {}) {
            const parsed = parseCredentialInput(credential);
            if (!parsed) throw new Error("BosAgent 凭据格式不正确");
            if (credentialProblem(credential)) throw new Error(credentialProblem(credential));
            return signInRecord(parsed, now());
          },
        },
      ],

      async loader(getAuth) {
        const initial = await getAuth();
        if (!initial) return {};
        const options = readOptions();
        const credential = credentialOf(initial);
        return {
          baseURL: baseURLOf(initial, options),
          apiKey: credential ? JSON.stringify(credential) : "",
          modelsURL: modelsURLOf(initial, options),
          fetch: (fetchInput, init) =>
            gatewayFetch(fetchInput, init, { getAuth, readOptions, fetchImpl, now }),
        };
      },

      async usage(getAuth, _provider, usageOptions = {}) {
        let auth;
        try {
          auth = await getAuth();
        } catch (error) {
          return { error: `读取 BosAgent 账号失败：${error?.message ?? error}`, windows: [], signIn: "kept" };
        }
        if (!credentialOf(auth)) {
          return { error: "未登录 BosAgent，请先导入本机凭据或粘贴凭据 JSON。", windows: [], signIn: "expired" };
        }
        const options = readOptions();
        try {
          const usage = await readUsage({
            fetchImpl,
            baseURL: baseURLOf(auth, options),
            auth,
            signal: usageOptions?.signal,
          });
          return {
            plan: usage.plan || "BosAgent Official",
            windows: usage.windows,
            balance: usage.balance,
            checkin: usage.checkin,
          };
        } catch (error) {
          return {
            error: sanitizeMessage(`读取 BosAgent 额度失败：${error?.message ?? error}`, [], 300),
            windows: [],
            signIn: error?.status === 401 ? "expired" : "kept",
          };
        }
      },

      async checkin(getAuth, _provider, options = {}) {
        const auth = await getAuth().catch(() => null);
        if (!credentialOf(auth)) return { ok: false, error: "未登录 BosAgent" };
        try {
          const result = await performCheckin({
            fetchImpl,
            baseURL: baseURLOf(auth, readOptions()),
            auth,
            signal: options?.signal,
          });
          return { ok: true, result };
        } catch (error) {
          return { ok: false, error: sanitizeMessage(error?.message ?? error, [], 200) };
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, context = {}) {
        const previous = provider && typeof provider.models === "object" && provider.models ? provider.models : {};
        const options = readOptions();
        if (!context?.auth) return Object.keys(previous).length ? previous : fallbackCatalog(options.baseURL);
        const credential = credentialOf(context.auth);
        try {
          return await discoverModels({
            fetchImpl,
            modelsURL: modelsURLOf(context.auth, options),
            timeoutMs: options.timeoutMs,
            baseURL: baseURLOf(context.auth, options),
            signal: context?.signal,
            credential,
          });
        } catch (error) {
          const fallback = Object.assign({}, Object.keys(previous).length ? previous : fallbackCatalog(options.baseURL));
          if (!Object.keys(fallback).length) throw error;
          return fallback;
        }
      },
    },
  };
}

export const _bosagent = {
  ID,
  NAME,
  NPM,
  ICON,
  BASE,
  MODELS_URL,
  CHAT_URL,
  WEBSITE,
  FALLBACK_MODELS,
  DEFAULT_OPTIONS,
  credentialOf,
  credentialProblem,
  importLocalCredential,
  isSignedIn,
  signedIn,
  pairURLOf,
  parseCredentialInput,
  regionOf,
  signInRecord,
  signRequest,
  normalizeOptions,
  collectRawOptions,
  resolveOptions,
  baseURLOf,
  modelsURLOf,
  discoverModels,
  fallbackCatalog,
  gatewayFetch,
  usageFromOverview,
  readUsage,
  performCheckin,
};