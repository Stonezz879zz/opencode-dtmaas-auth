// Upstream client and inference gateway for freecode.sh: DPoP-signed requests,
// client identity headers, envelope unwrapping, device registration retry,
// turn lifecycle and sign-in classification.

import { randomUUID } from "node:crypto";

import {
  ID,
  PATH_CATALOG,
  PATH_MESSAGES,
  PATH_SESSION,
  PATH_TURN,
  PATH_USAGE,
  PATH_VOUCHER_CLAIM,
} from "./constants.mjs";
import { accessOf, clientHeaders, isAuthError, isFresh, parseUpstreamError, refreshAccessToken } from "./auth.mjs";
import { validJwk, dpopProof } from "./dpop.mjs";
import { apiOriginOf, inferenceBase, resolveTargetURL } from "./config.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { readDesktopRelay, relayInference } from "./desktop.mjs";

const DEVICE_VERIFICATION = "device_verification_required";

/**
 * 推理请求声明的客户端形态。
 *
 * freecode 在 2026-12 暂停了终端版（`cli`），并且只对已安装的桌面端放行
 * `desktop`：插件没有桌面端身份，声明 `desktop` 只会拿到 403
 * `desktop_client_required`；声明断点续传（`x-freecode-resumable`）又要求桌面端
 * 签过名的 attempt payload，否则 400 `Invalid resumable attempt payload`。声明
 * `cli` 时上游会给出真实原因（409 终端暂停），界面可以直接照实提示，而不是把
 * 用户的账号误判成失效。
 */
const INFERENCE_SURFACE = "cli";

const TERMINAL_PAUSED_CODE = "client_update_required";
const TERMINAL_PAUSED_MESSAGE =
  "FreeCode 已暂停终端版（freecode terminal is paused），推理只对官方桌面端与浏览器版开放：" +
  "请在 https://freecode.sh/download 安装并登录桌面端，或使用 freecode.sh 的浏览器版继续。" +
  "插件没有桌面端身份，无法直连推理；额度与账号本身仍然有效。";
const DESKTOP_REQUIRED_MESSAGE =
  "FreeCode 要求官方桌面端的身份才接受推理请求（desktop_client_required）：" +
  "请安装并登录 https://freecode.sh/download 的桌面端；账号与额度仍然有效，不是登录失效。";
const UNSUPPORTED_ROUTE_CODE = "unsupported_model_route";
const UNSUPPORTED_ROUTE_MESSAGE =
  "FreeCode 拒绝了这次模型路由（unsupported_model_route）：账号的资助模型目录里没有这个模型名。" +
  "请改用目录中的模型 id（例如 `free`，即 DeepSeek 4.1 Flash），不要填写 `auto` 或其他别名；" +
  "这是模型名不匹配，不是登录失效，账号与额度仍然有效。";

const RESERVED_HEADERS = new Set([
  "authorization",
  "dpop",
  "host",
  "cookie",
  "origin",
  "referer",
  "content-length",
  "connection",
]);

function cleanHeaders(source) {
  const out = {};
  const headers = source instanceof Headers ? source : new Headers(source || {});
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (RESERVED_HEADERS.has(lower) || lower.startsWith("x-magpie-")) return;
    out[lower] = value;
  });
  return out;
}

export function classifyStatus(status, payload, text = "") {
  if (status === 401) return "expired";
  const code = String(payload?.code ?? payload?.error?.code ?? payload?.error?.type ?? "").toLowerCase();
  const message = `${code} ${payload?.message ?? payload?.error?.message ?? text ?? ""}`.toLowerCase();
  if (/invalid_token|invalid_grant|unauthorized|unauthori[sz]ed/.test(message)) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

/**
 * Unwraps the rc.2043 inference-progress envelope:
 *   {"queued":bool}
 *   {"status":N,"headers":[[k,v],...]}
 *   <real SSE / JSON body>
 */
export async function unwrapEnvelope(res) {
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("inference-progress") || !res.body) return res;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let inner = null;
  while (!inner) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let json;
      try {
        json = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof json?.status === "number") {
        inner = json;
        break;
      }
    }
  }
  if (!inner) return new Response(buffer, { status: 502 });
  const headers = new Headers(inner.headers || []);
  const rest = new ReadableStream({
    start(controller) {
      if (buffer) controller.enqueue(new TextEncoder().encode(buffer));
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(rest, { status: inner.status, headers });
}

function withReleaseTrailers(res, release) {
  if (!res.body) return res;
  const stream = res.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        controller.enqueue(chunk);
      },
      flush() {
        release();
      },
      cancel() {
        release();
      },
    }),
  );
  return new Response(stream, { status: res.status, statusText: res.statusText, headers: new Headers(res.headers) });
}

/**
 * Creates a per-plugin client bound to the current account.
 * `persist(nextAuth)` writes refreshed tokens back to magpie.
 */
export function createFreecodeClient({ getAuth, persist, fetchImpl, readOptions, now = () => Date.now(), renewer = null, desktopRelay = readDesktopRelay }) {
  let refreshing = null;

  async function currentAuth() {
    const auth = await getAuth();
    if (!auth) throw Object.assign(new Error("FreeCode 未登录"), { status: 401 });
    return auth;
  }

  async function freshAuth() {
    const auth = await currentAuth();
    if (isFresh(auth, 30_000, now())) return auth;
    if (!auth.refresh || !validJwk(auth.dpopJwk)) return auth;
    return refreshAuth(auth);
  }

  async function refreshAuth(stale) {
    if (renewer) {
      const out = await renewer.renew(
        stale,
        async (latest, refreshToken) => {
          if (isFresh(latest, 30_000, now())) {
            return { access: latest.access, refresh: latest.refresh, expires: latest.expires };
          }
          const options = readOptions();
          const token = await refreshAccessToken(refreshToken, latest.dpopJwk, {
            fetchImpl,
            authOrigin: options.authOrigin,
            timeoutMs: options.timeoutMs,
          });
          return { access: token.accessToken, refresh: token.refreshToken, expires: token.expiresAt };
        },
        (latest, next) => ({ ...latest, ...next }),
      );
      return out.auth;
    }
    if (!refreshing) {
      refreshing = (async () => {
        const latest = await currentAuth();
        if (isFresh(latest, 30_000, now())) return latest;
        const options = readOptions();
        const token = await refreshAccessToken(latest.refresh, latest.dpopJwk, {
          fetchImpl,
          authOrigin: options.authOrigin,
          timeoutMs: options.timeoutMs,
        });
        const next = { ...latest, access: token.accessToken, refresh: token.refreshToken, expires: token.expiresAt };
        await persist(next);
        return next;
      })().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  async function rawSend(method, url, auth, { body = null, headers = {}, engineSurface = false, turnId = "", conversationId = "", conversationCreatedAt = 0, surface } = {}) {
    const options = readOptions();
    const proof = await dpopProof(auth.dpopJwk, method, url, accessOf(auth));
    const merged = {
      ...clientHeaders(auth, {
        engineSurface,
        turnId,
        conversationId,
        conversationCreatedAt,
        version: options.clientVersion,
        engineVersion: options.engineVersion,
        surface: surface ?? "desktop",
        timezone: auth.timezone,
      }),
      ...headers,
      authorization: `DPoP ${accessOf(auth)}`,
      dpop: proof,
    };
    if (body !== null && body !== undefined && !merged["content-type"]) {
      merged["content-type"] = "application/json";
    }
    return fetchImpl(url, {
      method,
      headers: merged,
      body: body === null || body === undefined ? undefined : body,
      signal: AbortSignal.timeout(options.timeoutMs),
      redirect: "error",
    });
  }

  async function send(method, path, { url: fullUrl = "", body = null, headers = {}, engineSurface = false, turnId = "", conversationId = "", conversationCreatedAt = 0, surface } = {}) {
    let auth = await freshAuth();
    const options = readOptions();
    const url = fullUrl || `${apiOriginOf(auth, options)}${path}`;
    let res = await rawSend(method, url, auth, { body, headers, engineSurface, turnId, conversationId, conversationCreatedAt, surface });
    if (res.status === 401 && auth.refresh && validJwk(auth.dpopJwk)) {
      auth = await refreshAuth(auth);
      res = await rawSend(method, url, auth, { body, headers, engineSurface, turnId, conversationId, conversationCreatedAt, surface });
    }
    if (res.status === 403) {
      const clone = res.clone();
      let payload = null;
      try {
        payload = await clone.json();
      } catch {
        payload = null;
      }
      if (String(payload?.code ?? payload?.error?.code ?? "") === DEVICE_VERIFICATION) {
        const reg = await rawSend("GET", `${apiOriginOf(auth, options)}${PATH_SESSION}`, auth, { headers: { accept: "application/json" } });
        await reg.text().catch(() => "");
        if (reg.ok) {
          res = await rawSend(method, url, auth, { body, headers, engineSurface, turnId, conversationId, conversationCreatedAt, surface });
        }
      }
    }
    return res;
  }

  async function jsonOrThrow(op, res) {
    if (!res.ok) throw await parseUpstreamError(op, res);
    return res.json();
  }

  async function notifyTurn(turn, action) {
    try {
      const auth = await getAuth();
      if (!auth?.access || !validJwk(auth.dpopJwk)) return;
      const options = readOptions();
      const url = `${apiOriginOf(auth, options)}${PATH_TURN}`;
      const res = await send("POST", "", { url, body: JSON.stringify({ turn, action }), headers: { accept: "application/json" } });
      await res.body?.cancel?.().catch(() => {});
    } catch {
      /* best effort */
    }
  }

  async function session(auth) {
    const target = auth || (await freshAuth());
    const options = readOptions();
    const res = await rawSend("GET", `${apiOriginOf(target, options)}${PATH_SESSION}`, target, {
      headers: { accept: "application/json" },
    });
    const data = await jsonOrThrow("读取会话", res);
    const user = data?.user || {};
    if (!user.id) throw new Error("会话无效：上游未返回用户");
    return { userId: String(user.id), name: user.name || "", email: user.email || "" };
  }

  async function fundedModels() {
    const res = await send("GET", PATH_CATALOG, { headers: { accept: "application/json", "x-freecode-desktop-funded-catalog": "1" } });
    const data = await jsonOrThrow("模型目录", res);
    const models = Array.isArray(data?.models) ? data.models : [];
    if (!models.length) throw new Error("上游模型目录为空");
    return { models, defaultModel: data.defaultModel || models[0].id, ergoVoucher: data.ergoVoucher || null };
  }

  async function usage() {
    const res = await send("GET", PATH_USAGE, { headers: { accept: "application/json" } });
    const data = await jsonOrThrow("用量", res);
    return data?.usage || data || {};
  }

  async function claimVoucher(voucherId) {
    const res = await send("POST", PATH_VOUCHER_CLAIM, {
      body: JSON.stringify({ voucherId }),
      headers: { accept: "application/json" },
    });
    if (res.status === 400 || res.status === 409) return { ok: false, status: res.status };
    const data = await jsonOrThrow("领取凭证", res);
    return { ok: true, ...data };
  }

  /**
   * FreeCode 带工具结果的历史轮次会被上游整段拒掉（403 `invalid_request_error`
   * "Free Code hit an unexpected error."），实测只要历史里出现 assistant 的
   * tool_use 块（不论有没有声明 tools）就必现，而纯文本多轮正常。这里在收到这类
   * 错误时把历史压平成纯文本重试一次，保住连续对话。
   */
function toContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content);
  const parts = [];
  for (const part of content) {
    if (typeof part === "string") parts.push(part);
    else if (isObject(part)) {
      if (part.type === "text" || part.text !== undefined) parts.push(String(part.text ?? ""));
      else if (part.type === "tool_result") {
        const inner = toContentText(part.content);
        if (inner) parts.push(inner);
      }
    }
  }
  return parts.filter((x) => x !== "").join("\n");
}

function hasToolHistory(messages) {
  return (Array.isArray(messages) ? messages : []).some(
    (m) => m && typeof m === "object" && (m.role === "tool" || (Array.isArray(m.content) && m.content.some((p) => p?.type === "tool_result"))),
  );
}

/** 把带 tool_use 的 assistant 消息还原成文本，tool_result 并入用户侧文本。 */
function flattenToolHistory(init) {
  const raw = init?.body;
  if (typeof raw !== "string" || !raw.trim()) return null;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(body.messages) || !hasToolHistory(body.messages)) return null;
  const out = [];
  for (const m of body.messages) {
    if (!isObject(m)) continue;
    if (m.role === "tool") {
      const text = `[tool_result ${String(m.tool_call_id ?? m.name ?? "")}]\n${toContentText(m.content)}`;
      if (text.trim()) out.push({ role: "user", content: [{ type: "text", text }] });
      continue;
    }
    if (m.role === "assistant") {
      const text = toContentText(m.content);
      const lines = [];
      if (text.trim()) lines.push(text);
      for (const p of Array.isArray(m.content) ? m.content : []) {
        if (p?.type === "tool_use") {
          lines.push(`[called tool ${String(p.name ?? "")} with ${JSON.stringify(p.input ?? {})}]`);
        }
      }
      if (lines.length) out.push({ role: "assistant", content: [{ type: "text", text: lines.join("\n") }] });
      continue;
    }
    if (Array.isArray(m.content) && m.content.some((p) => p?.type === "tool_result")) {
      const text = toContentText(m.content);
      if (text.trim()) out.push({ role: "user", content: [{ type: "text", text }] });
      continue;
    }
    out.push(m);
  }
  return { init: { ...init, body: JSON.stringify({ ...body, messages: out }) } };
}

  async function inference(input, init = {}) {
    const plain = flattenToolHistory(init);
    if (!plain) return inferenceAttempt(input, init);
    const flatRes = await inferenceAttempt(input, plain.init);
    if (flatRes.status !== 403) return flatRes;
    // 压平后仍被 403 时保留最后一次响应；若压平前能过（真正的 tool_use 轮次）则优先返回原响应
    await flatRes.body?.cancel?.().catch(() => {});
    return inferenceAttempt(input, init);
  }

  async function inferenceAttempt(input, init = {}) {
    const options = readOptions();
    let auth = null;
    try {
      auth = await freshAuth();
    } catch (error) {
      if (error?.status !== 401) throw error;
    }
    const accountId = typeof auth?.accountId === "string" ? auth.accountId : "";
    const relay = desktopRelay({ accountId });
    if (relay) {
      try {
        let res = await relayInference(relay, input, init, { fetchImpl, now });
        if (res.status === 401) {
          const latest = desktopRelay({ accountId });
          if (latest && (latest.origin !== relay.origin || latest.key !== relay.key)) {
            res = await relayInference(latest, input, init, { fetchImpl, now });
          }
        }
        return handleFreecodeResponse(res);
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        /* desktop app closed or relay unreachable: fall back to the direct API */
      }
    }
    if (!auth) throw Object.assign(new Error("FreeCode 未登录"), { status: 401 });
    const baseURL = inferenceBase(auth, options);
    const url = resolveTargetURL(typeof input === "string" ? input : input?.url ?? String(input), baseURL) || `${baseURL}${PATH_MESSAGES}`;
    const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers = cleanHeaders(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    let body;
    if (init?.body !== undefined && init?.body !== null) body = init.body;
    else if (input instanceof Request && method !== "GET" && method !== "HEAD") body = await input.clone().text();

    const sesId = `ses_freecode_chat_${randomUUID().replace(/-/g, "")}`;
    const turn = randomUUID();
    const createdAt = Date.now();
    let released = false;
    let timer = null;
    const release = () => {
      if (released) return;
      released = true;
      if (timer) clearInterval(timer);
      void notifyTurn(turn, "release");
    };
    try {
      const res = await send(method, "", {
        url,
        body,
        headers: {
          ...headers,
          accept: "application/json",
          "x-freecode-desktop-funded-catalog": "1",
          "x-freecode-conversation": sesId,
          "x-freecode-conversation-created-at": String(createdAt),
          "x-freecode-ember-fallback-v1": "1",
          "x-freecode-ember-turn-id": `msg_${randomUUID()}`,
          "x-freecode-inference-progress": "1",
          "accept-encoding": "identity",
        },
        engineSurface: true,
        surface: INFERENCE_SURFACE,
        turnId: turn,
        conversationId: sesId,
        conversationCreatedAt: createdAt,
      });
      const inner = await unwrapEnvelope(res);
      if (!inner.ok) {
        release();
        return handleFreecodeResponse(inner);
      }
      timer = setInterval(() => void notifyTurn(turn, "renew"), 45_000);
      timer.unref?.();
      return withReleaseTrailers(inner, release);
    } catch (error) {
      release();
      throw error;
    }
  }

  return { freshAuth, refreshAuth, send, session, fundedModels, usage, claimVoucher, inference };
}

export async function handleFreecodeResponse(response) {
  if (response.ok) return response;
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  const signIn = classifyStatus(response.status, payload, text);
  if (signIn) headers.set("x-magpie-sign-in", signIn);
  const code = String(payload?.code ?? payload?.error?.code ?? "");
  if (code === TERMINAL_PAUSED_CODE) {
    headers.set("x-magpie-hint", "freecode terminal paused");
    return new Response(JSON.stringify({ type: "error", error: { type: "api_error", code, message: TERMINAL_PAUSED_MESSAGE } }), {
      status: response.status,
      headers,
    });
  }
  if (code === "desktop_client_required") {
    headers.set("x-magpie-hint", "freecode requires desktop client");
    return new Response(JSON.stringify({ type: "error", error: { type: "api_error", code, message: DESKTOP_REQUIRED_MESSAGE } }), {
      status: response.status,
      headers,
    });
  }
  if (code === UNSUPPORTED_ROUTE_CODE) {
    headers.set("x-magpie-hint", "freecode unsupported model route");
    return new Response(JSON.stringify({ type: "error", error: { type: "api_error", code, message: UNSUPPORTED_ROUTE_MESSAGE } }), {
      status: response.status,
      headers,
    });
  }
  return new Response(text, { status: response.status, statusText: response.statusText, headers });
}

export { PATH_MESSAGES, isAuthError, isObject, jsonError, sanitizeMessage, ID };
