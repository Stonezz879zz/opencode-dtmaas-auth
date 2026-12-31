// Trae CN agent-v5 transport (`POST /api/agent/v5/generate`).
//
// 为什么需要这一层：Trae CN 从 2026-12-26 起对旧入口 `llm_utils_chat` 稳定回
// `403 {"code":4011,"message":"access_rejected [U002]"}`（模型目录、用量、签到
// 仍正常），官方 3.4.44 客户端的主对话已迁到 v5，且请求体是 masticate 风格的
// AES-256-GCM 密封体（`x-request-pin` 派生密钥、`x-requested-at` 作 AAD）。
//
// 另一处实测结论：`run_context.agent.agent_type` 必须是账号真正有权的通道。
// 账号模板若写 `solo_agent`（企业/SOLO 席位），普通账号会被 U002 拒绝；写
// `chat_v3`（纯文本对话）或 `solo_work_lite`（允许工具）则 200，同一 token、
// 同一设备、同一 IP。所以这里按「有没有工具」在两者间选，并互相回退。
//
// 协议归因：线格式、请求模板与事件名取自 @magpie-community/opencode-trae-auth
// 的 `v5bridge.mjs` 抓包（MIT，magpie-community contributors），并参考
// dingminhua/dsh-connect-trae 的 agent-v5 实现（MIT）。

import { createCipheriv, randomBytes, randomUUID } from "node:crypto";

import { V5_TEMPLATE } from "./v5-template.mjs";
import { isObject } from "../../shared/util.mjs";

export const V5_PATH = "/api/agent/v5/generate";

/** 官方 3.4.44 客户端的版本头取值（v5 只对足够新的客户端开放）。 */
export const V5_CLIENT = Object.freeze({ version: "3.4.44", code: "20261222" });

/** 客户端内置的 masticate 基础密钥（AES-256，32 字节 hex）。 */
export const V5_BASE_KEY = "6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955";

/** 通道顺序：有工具优先 solo_work_lite，纯文本优先 chat_v3。 */
export const V5_AGENTS = Object.freeze({ chat: "chat_v3", tools: "solo_work_lite" });

const AGENT_NAMES = Object.freeze({ chat_v3: "Chat", solo_work_lite: "Work", solo_agent: "Agent" });

/** U002 通道拒绝：换通道或换入口，不要把账号标成登录失效。 */
export function isChannelRefusal(status, code, message) {
  return (
    (status === 403 && (String(code) === "4011" || /access_rejected/i.test(String(message ?? "")))) ||
    String(code) === "5900000"
  );
}

/** v5 在部分主机上没有该端点（404）：交给旧入口。 */
export function isMissingV5(status) {
  return status === 404;
}

/** 5900000 = 该模型不在这条 agent 通道的可用清单里：换通道重试。 */
export function isModelNotOnChannel(code) {
  return String(code) === "5900000";
}

export function v5Seal(plaintext, { key = V5_BASE_KEY, at } = {}) {
  const buf = Buffer.from(key, "hex");
  if (buf.length !== 32) throw new Error("v5 base key must be 32 bytes");
  const salt = randomBytes(8);
  const nonce = randomBytes(12);
  const requestedAt = String(at ?? Math.floor(Date.now() / 1000));
  for (let i = 0; i < 8; i += 1) buf[i] ^= salt[i];
  const cipher = createCipheriv("aes-256-gcm", buf, nonce);
  cipher.setAAD(Buffer.from(requestedAt, "ascii"));
  const sealed = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    body: Buffer.concat([nonce, sealed]).toString("base64"),
    pin: salt.toString("hex"),
    requestedAt,
  };
}

export function v5Headers(auth, site, sealed, { url = "", now = () => Date.now() } = {}) {
  const trace = randomBytes(16).toString("hex");
  const span = randomBytes(8).toString("hex");
  const { version, code } = V5_CLIENT;
  return {
    Authorization: `Cloud-IDE-JWT ${auth.access}`,
    "x-ide-token": auth.access,
    "x-uid": String(auth.uid ?? ""),
    "x-app-id": site.appId,
    "x-device-id": auth.deviceId ?? "",
    "x-machine-id": auth.machineId ?? "",
    "Content-Type": "application/json",
    Accept: "*/*",
    "User-Agent": "TraeClient/TTNet",
    "app-version": version,
    "package-type": "stable_cn",
    "x-app-version": version,
    "x-app-version-code": code,
    "x-ide-version": version,
    "x-ide-version-code": code,
    "x-ide-version-type": "stable",
    "x-user-region": "CN",
    "x-harness": "1",
    "x-bridge-transport": "aha",
    "x-agent-host-type": "0",
    "x-lgw-req-sdk-type": "3",
    "x-trae-exec-review-capability": "exec_review_v1",
    "x-custom-trace-id": trace,
    traceparent: `00-${trace}-${span}-01`,
    "x-flow-traceparent": `04-${trace}-${span}-01`,
    "x-request-id": `req_${randomUUID()}`,
    "x-trae-request-id": `req_${randomBytes(12).toString("hex")}`,
    "x-lscbd-aid": "787976",
    "x-ss-dp": "787976",
    "x-lscbd-platform": "windows",
    "x-ahanet-timeout": "86400",
    referer: url,
    "x-request-pin": sealed.pin,
    "x-requested-at": sealed.requestedAt,
    "x-requested-at-ms": String(now()),
  };
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!isObject(part)) return "";
        if (part.type === "text" || part.text !== undefined) return String(part.text ?? "");
        return "";
      })
      .filter((text) => text !== "")
      .join("\n");
  }
  return content === undefined || content === null ? "" : String(content);
}

/**
 * 把 OpenAI 消息列表压成 v5 的单条 user_message 文本。
 *
 * v5 的 agent 循环把历史放在服务端（`history_id_list`），而插件每次拿到的是
 * 一份完整 OpenAI 消息，所以整段对话按参考客户端的做法渲染成一条文本。
 */
export function flattenMessages(messages) {
  const system = [];
  const blocks = [];
  for (const raw of Array.isArray(messages) ? messages : []) {
    if (!isObject(raw)) continue;
    const role = String(raw.role ?? "user").toLowerCase();
    const text = textOfContent(raw.content);
    if (role === "system" || role === "developer") {
      if (text.trim() !== "") system.push(text.trim());
    } else if (role === "user") {
      blocks.push(`User: ${text}`);
    } else if (role === "assistant") {
      let line = text.trim() === "" ? "Assistant:" : `Assistant: ${text}`;
      for (const call of Array.isArray(raw.tool_calls) ? raw.tool_calls : []) {
        const fn = isObject(call?.function) ? call.function : {};
        const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {});
        line += `\n[Assistant called tool ${String(fn.name ?? "")} (call_id=${String(call?.id ?? "")}) with arguments: ${args}]`;
      }
      blocks.push(line);
    } else if (role === "tool" || role === "function") {
      const id = String(raw.tool_call_id ?? raw.call_id ?? "");
      const name = String(raw.name ?? "");
      blocks.push(`Tool result (call_id=${id}${name ? `, name=${name}` : ""}):\n${text}`);
    } else {
      blocks.push(`${role}: ${text}`);
    }
  }
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  const lastRole = String(last?.role ?? "user").toLowerCase();
  let prompt = blocks.join("\n\n");
  if (lastRole !== "user" && blocks.length > 0) {
    prompt =
      "## Conversation Transcript\n\n" +
      prompt +
      "\n\nContinue directly from the latest tool outputs above. Do NOT re-read files already shown in the transcript unless they changed.";
  }
  return system.length ? `${system.join("\n\n")}\n\n${prompt}` : prompt;
}

function effortLevel(effort) {
  const value = String(effort ?? "").toLowerCase();
  if (value === "max" || value === "xhigh" || value === "extra_high") return "extra_high";
  if (value === "low" || value === "light" || value === "minimal" || value === "none" || value === "off") return "light";
  return "high";
}

function beijingClock(now = new Date()) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(format.formatToParts(now).map((part) => [part.type, part.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    stamp: `${parts.year}${parts.month}${parts.day} ${hour}:${parts.minute}:${parts.second}, ${parts.weekday}`,
  };
}

function toolSpecs(tools) {
  const list = [];
  const seen = new Set();
  for (const tool of Array.isArray(tools) ? tools : []) {
    const fn = isObject(tool?.function) ? tool.function : tool;
    const name = String(fn?.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const parameters = typeof fn.parameters === "string" ? fn.parameters : JSON.stringify(fn.parameters ?? { type: "object", properties: {} });
    list.push({
      name,
      description: typeof fn.description === "string" ? fn.description : "",
      parameters: parameters || JSON.stringify({ type: "object", properties: {} }),
    });
  }
  return list;
}

/** 构造 v5 未密封的请求体。 */
export function v5Body({ messages, model, tools = [], agentType = V5_AGENTS.chat, deviceId = "", effort = "" } = {}) {
  const template = JSON.parse(JSON.stringify(V5_TEMPLATE));
  const prompt = flattenMessages(messages);
  const userMessageId = randomBytes(12).toString("hex");
  template.turn = {
    user_message_id: userMessageId,
    conversation_id: randomUUID().replaceAll("-", ""),
    agent_run_id: `arun_${randomBytes(10).toString("hex")}`,
  };
  const agent = template.run_context.agent;
  agent.agent_type = agentType;
  agent.agent_id = agentType;
  agent.function = agentType;
  agent.agent_name = AGENT_NAMES[agentType] ?? "Chat";
  agent.model_name = model;
  agent.config_name = model;
  template.input.user_message.messages = [{ type: "text", text_content: prompt }];
  template.history_id_list = [];
  template.options.reasoning_effort_level = effortLevel(effort);

  const render = template.run_context.base_render_context.render_context;
  let variables = {};
  try {
    variables = JSON.parse(String(render.variables ?? "{}"));
  } catch {
    variables = {};
  }
  const clock = beijingClock();
  Object.assign(variables, {
    input: prompt,
    raw_input: prompt,
    date: clock.date,
    current_time: clock.stamp,
    unique_user_id: String(deviceId || ""),
    external_memory_context: JSON.stringify({
      schemaVersion: 1,
      requestId: userMessageId,
      settingsRevision: 0,
      enabled: false,
      status: "disabled",
      text: "",
    }),
  });
  render.variables = JSON.stringify(variables);

  const capabilities = template.run_context.capabilities;
  const specs = toolSpecs(tools);
  if (specs.length) {
    capabilities.available_tool_list = specs.map((spec) => spec.name);
    capabilities.mcp_tool_names = { client: specs.map((spec) => spec.name) };
    capabilities.mcp_tools = [
      {
        server_name: "client",
        server_label: null,
        description: null,
        defer_loading_server_name: "client",
        tools: specs.map((spec) => ({
          name: spec.name,
          label: null,
          full_label: spec.name,
          description: spec.description,
          input_schema: spec.parameters,
        })),
      },
    ];
  } else {
    capabilities.available_tool_list = [];
    capabilities.mcp_tool_names = {};
    capabilities.mcp_tools = [];
  }
  return template;
}

function mergeToolArguments(pieces) {
  const text = pieces.join("");
  if (!text.trim()) return "{}";
  try {
    const value = JSON.parse(text);
    return JSON.stringify(value ?? {});
  } catch {
    return text;
  }
}

function usageOf(raw) {
  if (!isObject(raw)) return null;
  const prompt = Number(raw.prompt_tokens ?? raw.input_tokens ?? 0) || 0;
  const completion = Number(raw.completion_tokens ?? raw.output_tokens ?? 0) || 0;
  if (!prompt && !completion) return null;
  const usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  const cached = Number(raw.cache_read_input_tokens ?? raw.cached_tokens ?? 0) || 0;
  if (cached > 0) usage.prompt_tokens_details = { cached_tokens: cached };
  const reasoning = Number(raw.reasoning_tokens ?? 0) || 0;
  if (reasoning > 0) usage.completion_tokens_details = { reasoning_tokens: reasoning };
  return usage;
}

const EVENT_ALIASES = Object.freeze({
  outputtextdelta: "output_text_delta",
  reasoningdelta: "reasoning_delta",
  toolcalldelta: "tool_call_delta",
  toolcalldone: "tool_call_done",
  tokenusage: "token_usage",
  requestcompletion: "request_completion",
  contextconfig: "context_config",
});

function v5EventName(raw) {
  const key = String(raw ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase()
    .replace(/^_|_$/g, "");
  return EVENT_ALIASES[key.replace(/_/g, "")] ?? key;
}

/**
 * 解析 v5 SSE 流，产出与旧入口一致的事件部件：
 *   {text} | {reasoning} | {toolCall} | {usage} | {finish} | {error, code}
 */
export async function* v5Parts(events) {
  const slots = new Map();
  let usage = null;
  let finish = "";
  let contextId = "";
  const flushCalls = function* () {
    for (const slot of slots.values()) {
      if (!slot.name) continue;
      yield {
        toolCall: {
          id: slot.id || `call_${randomBytes(8).toString("hex")}`,
          name: slot.name,
          arguments: mergeToolArguments(slot.pieces),
        },
      };
    }
    slots.clear();
  };
  for await (const item of events) {
    if (item?.data === "[DONE]") break;
    const name = v5EventName(item?.event);
    const data = isObject(item?.data) ? item.data : {};
    if (data.parent_agent_run_id) continue;
    if (name === "context_config") {
      if (!contextId && data.context_id) contextId = String(data.context_id);
      continue;
    }
    if (name === "error") {
      const error = isObject(data.error) ? data.error : data;
      yield { error: String(error.message ?? error.msg ?? "Trae v5 返回错误"), code: error.code ?? data.code ?? "" };
      return;
    }
    if (name === "reasoning_delta") {
      const delta = String(data.delta ?? "");
      if (delta) yield { reasoning: delta };
      continue;
    }
    if (name === "output_text_delta") {
      const delta = String(data.delta ?? "");
      if (delta) yield { text: delta };
      continue;
    }
    if (name === "tool_call_delta") {
      const id = String(data.tool_call_id ?? data.id ?? "");
      const index = data.index !== undefined ? `index:${String(data.index)}` : id || `anonymous:${slots.size}`;
      const slot = slots.get(index) ?? { id, name: "", pieces: [] };
      slots.set(index, slot);
      if (data.tool_name) slot.name = String(data.tool_name);
      if (typeof data.arguments_delta === "string" && data.arguments_delta) slot.pieces.push(data.arguments_delta);
      continue;
    }
    if (name === "token_usage") {
      const parsed = usageOf(data);
      if (parsed) usage = parsed;
      continue;
    }
    if (name === "request_completion") {
      const status = String(data.status ?? "completed");
      finish = String(data.finish_reason ?? data.stop_reason ?? (status === "completed" ? "stop" : ""));
      yield* flushCalls();
      continue;
    }
    if (name === "output_text_done") {
      yield* flushCalls();
      continue;
    }
  }
  yield* flushCalls();
  if (usage) yield { usage };
  if (finish) yield { finish: finish === "stop" || finish === "eos" ? "stop" : finish };
}

export const _v5 = { V5_TEMPLATE, V5_BASE_KEY, V5_CLIENT, V5_AGENTS, V5_PATH, textOfContent, flattenMessages, v5Seal, v5Headers, v5Body, v5Parts };
