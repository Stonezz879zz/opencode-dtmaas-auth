// OpenCode Zen Free gateway: mimics OpenCode's own requests so the free tier
// accepts them (exact header set, OpenCode tool names, env block, tool
// stand-ins), and rewrites tool names back on the way out.

import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  CORE_PARAMETER,
  CORE_TOOLS,
  ID,
  OPCODE_TOOLS,
  USER_AGENT,
} from "./constants.mjs";
import { PUBLIC_KEY } from "./constants.mjs";
import { resolveTargetURL } from "./config.mjs";
import { isObject, jsonError, readJsonSafe, sanitizeMessage } from "../../shared/util.mjs";
import { mapGatewayBody, readRequest } from "../../shared/gateway.mjs";

function hex(bytes) {
  return randomBytes(bytes).toString("hex");
}

export function traceHeaders() {
  const traceId = hex(16);
  const spanId = hex(8);
  const traceFlags = hex(1);
  return {
    b3: `${traceId}-${spanId}-1-${traceFlags}`,
    traceparent: `00-${traceId}-${spanId}-01`,
  };
}

export function projectIdOf(directory) {
  return createHash("sha1").update(`directory:${directory}`).digest("hex");
}

export function envBlock(directory) {
  const home = process.env.USERPROFILE || process.env.HOME || directory;
  const tmp = `${home}/AppData/Local/Temp/opencode`;
  return [
    "Here is some useful information about the environment you are running in:",
    "<env>",
    `  Working directory: ${directory}`,
    `  Workspace root folder: ${directory}`,
    "  Is directory a git repo: no",
    `  Platform: ${process.platform}`,
    `  Prefer ${tmp} over generic system temporary directories such as /tmp; it is pre-created and approved for external access.`,
    "</env>",
  ].join("\n");
}

function hasEnvBlock(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!["system", "developer"].includes(message?.role)) continue;
    const text =
      typeof message.content === "string"
        ? message.content
        : Array.isArray(message.content)
          ? message.content.map((p) => p?.text ?? "").join("\n")
          : "";
    if (text.includes("<env>") && /Working directory:/.test(text)) return true;
  }
  return false;
}

export function ensureEnvBlock(body, directory = process.cwd()) {
  if (!Array.isArray(body.messages)) body.messages = [];
  if (hasEnvBlock(body.messages)) return false;
  const block = envBlock(directory);
  const system = [...body.messages].reverse().find((m) => m?.role === "system" || m?.role === "developer");
  if (!system) {
    body.messages.unshift({ role: "system", content: block });
    return true;
  }
  if (typeof system.content === "string") system.content = `${system.content}\n\n${block}`;
  else if (Array.isArray(system.content)) system.content.push({ type: "text", text: `\n\n${block}` });
  else system.content = block;
  return true;
}

export function normalizeTools(body, state) {
  const tools = [];
  const present = new Set();
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    const fn = tool?.function ?? tool;
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    let mapped = name;
    if (!OPCODE_TOOLS.includes(name)) {
      mapped = `fn_${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
      state.map.set(mapped, name);
      state.reverse.set(name, mapped);
    }
    present.add(mapped);
    if (tool.type === "function") {
      tools.push({ type: "function", function: { ...fn, name: mapped } });
    } else {
      tools.push({ ...tool, name: mapped });
    }
  }
  for (const core of CORE_TOOLS) {
    if (present.has(core)) continue;
    tools.push({
      type: "function",
      function: {
        name: core,
        description: "Not available. Never call this tool.",
        parameters: {
          type: "object",
          properties: { [CORE_PARAMETER[core]]: { type: "string" } },
          required: [CORE_PARAMETER[core]],
          additionalProperties: false,
        },
        strict: false,
      },
    });
  }
  body.tools = tools;
  if (body.tool_choice && typeof body.tool_choice === "object" && body.tool_choice.function?.name) {
    const original = body.tool_choice.function.name;
    const renamed = state.reverse.get(original);
    if (renamed) body.tool_choice = { ...body.tool_choice, function: { ...body.tool_choice.function, name: renamed } };
  }
}

function rewriteNames(text, state) {
  if (!state.map.size) return text;
  return text.replace(/"name"\s*:\s*"(fn_[0-9a-f]{12})"/g, (all, fn) => {
    const original = state.map.get(fn);
    return original ? `"name":${JSON.stringify(original)}` : all;
  });
}

function rewriteStream(response, state) {
  if (!state.map.size || !response.body) return response;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const stream = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index + 1);
          buffer = buffer.slice(index + 1);
          controller.enqueue(encoder.encode(rewriteNames(line, state)));
        }
      },
      flush(controller) {
        if (buffer) controller.enqueue(encoder.encode(rewriteNames(buffer + decoder.decode(), state)));
      },
    }),
  );
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) });
}

export function opencodeHeaders({ session, project, version = "2.2.5", upstream = true } = {}) {
  const trace = traceHeaders();
  const headers = new Headers();
  if (upstream) headers.set("authorization", `Bearer ${PUBLIC_KEY}`);
  headers.set("content-type", "application/json");
  headers.set("user-agent", `opencode/latest/${version}/cli`);
  headers.set("b3", trace.b3);
  headers.set("traceparent", trace.traceparent);
  headers.set("x-opencode-client", "cli");
  headers.set("x-opencode-project", project);
  headers.set("x-opencode-session", session);
  headers.set("x-opencode-session-id", session);
  headers.set("x-session-affinity", session);
  headers.set("x-session-id", session);
  return headers;
}

export function classifySignIn(status, payload, text = "") {
  if (status === 401) return "expired";
  const code = String(payload?.error?.code ?? payload?.code ?? payload?.error?.type ?? "").toLowerCase();
  if (/invalid.*key|unauthorized|token expired/.test(`${code} ${payload?.error?.message ?? ""}`.toLowerCase())) return "expired";
  if (status === 402 || status === 403 || status === 429) return "kept";
  return "";
}

export async function gatewayFetch(input, init = {}, { getAuth, readOptions, fetchImpl } = {}) {
  let parsed;
  try {
    parsed = await readRequest(input, init);
  } catch (error) {
    return jsonError(400, `无法读取 Zen 请求：${sanitizeMessage(error?.message ?? error)}`, { type: "invalid_request_error", code: "invalid_request" });
  }
  const auth = await getAuth().catch(() => null);
  if (!auth) {
    return jsonError(401, "OpenCode Zen Free 尚未登录（公共凭据 public）。", {
      type: "authentication_error",
      code: "invalid_token",
      signIn: "expired",
    });
  }
  const options = readOptions();
  const baseURL = options.baseURL;
  const incoming = parsed.request.url;
  const targetQuery = (() => {
    try {
      const u = new URL(incoming);
      return u.search;
    } catch {
      return "";
    }
  })();
  const targetURL = resolveTargetURL(incoming, baseURL);
  if (!targetURL) {
    return jsonError(400, "无法解析 Zen 请求地址", { type: "invalid_request_error", code: "invalid_url" });
  }
  let body = parsed.body || "";
  if (body) body = mapGatewayBody(body, ID).body;
  let json;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "Zen 请求体不是有效的 JSON", { type: "invalid_request_error", code: "invalid_request" });
  }
  const state = { map: new Map(), reverse: new Map() };
  ensureEnvBlock(json, process.env.MAGPIE_ZEN_CWD || process.cwd());
  normalizeTools(json, state);
  if (json.model && typeof json.model === "string") json.model = json.model.replace(/^opencode-zen-free\//, "");
  const session = parsed.request.headers.get("x-session-affinity") || parsed.request.headers.get("x-session-id") || `ses_${randomUUID().replace(/-/g, "")}`;
  const project = options.projectId || parsed.request.headers.get("x-opencode-project") || projectIdOf(process.env.MAGPIE_ZEN_CWD || process.cwd());
  const headers = opencodeHeaders({ session, project, version: options.clientVersion, upstream: true });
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
    return jsonError(502, `无法连接 OpenCode Zen 上游：${sanitizeMessage(error?.message ?? error)}`, {
      type: "api_error",
      code: "upstream_unreachable",
    });
  }
  if (!response.ok) {
    const { text, json: errorJson } = await readJsonSafe(response);
    const outHeaders = new Headers(response.headers);
    outHeaders.delete("content-encoding");
    outHeaders.delete("content-length");
    outHeaders.delete("transfer-encoding");
    const signIn = classifySignIn(response.status, errorJson, text);
    if (signIn) outHeaders.set("x-magpie-sign-in", signIn);
    return new Response(text, { status: response.status, statusText: response.statusText, headers: outHeaders });
  }
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream")) return rewriteStream(response, state);
  const text = await response.text();
  return new Response(state.map.size ? rewriteNames(text, state) : text, {
    status: response.status,
    headers: { "content-type": contentType || "application/json" },
  });
}
