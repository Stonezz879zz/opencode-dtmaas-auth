// Gateway for 商汤小浣熊: OpenAI-compatible chat completions sent with the
// desktop client's own headers (AsyncOpenAI/Python 2.8.0 + Raccoon client
// identity) so requests are not refused as non-official-client access.

import { createHash, randomUUID } from "node:crypto";
import os from "node:os";

import { CLIENT_APP_VERSION, CLIENT_PACKAGE, CPYTHON, ID, OPENAI_PYTHON } from "./constants.mjs";
import { accessOf } from "./auth.mjs";
import { siteOf, resolveTargetURL } from "./config.mjs";
import { isObject, jsonError, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest, stripModelPrefix } from "../../shared/gateway.mjs";

function stainlessOS(platform = process.platform) {
  return platform === "darwin" ? "MacOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : `Other:${platform}`;
}
function stainlessArch(arch = process.arch) {
  return arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : arch === "ia32" ? "x32" : arch === "arm" ? "arm" : `other:${arch}`;
}
function clientPlatform(platform = process.platform, arch = process.arch) {
  const osName = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : platform === "linux" ? "linux" : "unknown";
  const a = arch === "ia32" ? "x86" : arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : arch === "arm" ? "arm" : "unknown";
  return `desktop-${osName}-${a}`;
}

export function clientChatHeaders({ platform = process.platform, arch = process.arch, osVersion = os.release() } = {}) {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": `AsyncOpenAI/Python ${OPENAI_PYTHON}`,
    "X-Stainless-Lang": "python",
    "X-Stainless-Package-Version": OPENAI_PYTHON,
    "X-Stainless-OS": stainlessOS(platform),
    "X-Stainless-Arch": stainlessArch(arch),
    "X-Stainless-Runtime": "CPython",
    "X-Stainless-Runtime-Version": CPYTHON,
    "X-Stainless-Async": "async:asyncio",
    "x-stainless-retry-count": "0",
    "x-stainless-read-timeout": "1200.0",
    "x-client-name": CLIENT_PACKAGE,
    "x-client-platform": clientPlatform(platform, arch),
    "x-client-version": `v${CLIENT_APP_VERSION}`,
    "x-client-channel": "official",
    ...(osVersion ? { "x-client-os-version": String(osVersion) } : {}),
  };
}

function normalizeTools(json) {
  if (!Array.isArray(json.tools)) return;
  for (const tool of json.tools) {
    const fn = tool?.function;
    if (!isObject(fn)) continue;
    const params = fn.parameters;
    if (params === undefined || params === null) fn.parameters = { type: "object", properties: {} };
    else if (isObject(params) && !params.type) fn.parameters = { type: "object", properties: {}, ...params };
  }
}

export function classifySignIn(status, payload, text = "") {
  const code = String(payload?.code ?? payload?.error?.code ?? payload?.data?.code ?? "");
  if (status === 401 || code === "200003") return "expired";
  if (code === "200109") return "kept";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取小浣熊请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const auth = await getAuth().catch(() => null);
  const token = accessOf(auth);
  if (!auth || !token) {
    return jsonError(401, "商汤小浣熊未登录，请先完成登录。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });
  }
  const options = readOptions();
  const site = siteOf(auth, options);
  const baseURL = `${site}/api/web/llm/v2`;
  const targetURL = resolveTargetURL(parsed.request.url, baseURL);
  if (!targetURL) return jsonError(400, "无法解析小浣熊请求地址", { type: "invalid_request_error", code: "invalid_url" });
  let body = parsed.body;
  if (body) body = mapGatewayBody(body, ID).body;
  let json;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "小浣熊请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  if (typeof json.model === "string") json.model = stripModelPrefix(json.model, ID);
  normalizeTools(json);
  const sessionId =
    parsed.request.headers.get("x-magpie-session") ||
    parsed.request.headers.get("x-session-affinity") ||
    parsed.request.headers.get("x-session-id") ||
    `ses_${createHash("sha256").update(`${token}:${JSON.stringify(json.messages ?? []).slice(0, 200)}`).digest("hex").slice(0, 24)}`;
  const headers = { ...clientChatHeaders(), Authorization: `Bearer ${token}`, "X-RACCOON-Session-ID": sessionId, "X-RACCOON-Turn-ID": randomUUID() };
  const signal = init?.signal ?? parsed.request.signal;
  let response;
  try {
    response = await fetchImpl(targetURL, {
      method: parsed.method,
      headers,
      ...(parsed.method === "GET" || parsed.method === "HEAD" ? {} : { body: JSON.stringify(json) }),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `无法连接小浣熊上游：${sanitizeMessage(error?.message ?? error, [token])}`, { type: "api_error", code: "upstream_unreachable" });
  }
  if (response.ok) return response;
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  const code = String(payload?.code ?? payload?.error?.code ?? "");
  if (code === "1000007") {
    const out = jsonError(400, `小浣熊：积分余额不足（1000007）${sanitizeMessage(payload?.message ?? payload?.msg ?? "", [token], 200)}`, {
      type: "insufficient_quota",
      code: "1000007",
      signIn: "kept",
    });
    return out;
  }
  if (code === "200109") {
    const out = jsonError(403, "小浣熊检测到非官方客户端访问（200109），已使用桌面客户端请求头但仍被限制；请稍后再试或更换账号。", {
      type: "permission_error",
      code: "200109",
      signIn: "kept",
    });
    return out;
  }
  const outHeaders = new Headers(response.headers);
  outHeaders.delete("content-encoding");
  outHeaders.delete("content-length");
  outHeaders.delete("transfer-encoding");
  const signIn = classifySignIn(response.status, payload, text);
  if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
}
