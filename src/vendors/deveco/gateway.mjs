// Gateway for DevEco Code: official DevEco Code headers, <=32-char session
// and task ids (ses_/msg_ 30-char shape), queue exit, stream/no-stream paths
// and suspended-account handling.

import { randomBytes } from "node:crypto";
import { CLIENT_VERSION, STUDIO } from "./constants.mjs";
import {
  europeanTimezone,
  freshId,
  localTimezone,
  openingOf,
  sessionOf,
  suspensionOf,
  suspendedReply,
  taskOf,
} from "./auth.mjs";
import { readRequest } from "../../shared/gateway.mjs";
import { jsonError } from "../../shared/util.mjs";

function headerOf(headers, name) {
  return headers.get(name) ?? headers.get(name.toLowerCase()) ?? null;
}

export function createDevecoGateway({ getAuth, resolveAccess, fetchImpl, now = () => Date.now(), timezone = localTimezone, known, suspensions }) {
  const chatIds = new Map();
  const studio = STUDIO;

  const exitQueue = (access, model, session, chatId, task) =>
    fetchImpl(`${studio}/sse/codeGenie/exitSessionQueue?modelId=${encodeURIComponent(model)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Session-Id": session,
        "x-deveco-session": session,
        "x-deveco-task": task,
        "Chat-Id": chatId,
        authorization: `Bearer ${access}`,
      },
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {});

  const endsThen = (res, done) => {
    if (!res.body) {
      done();
      return res;
    }
    const reader = res.body.getReader();
    let fired = false;
    const fire = () => {
      if (fired) return;
      fired = true;
      try {
        done();
      } catch {
        /* ignore */
      }
    };
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const { done: end, value } = await reader.read();
          if (end) {
            fire();
            controller.close();
          } else controller.enqueue(value);
        } catch (error) {
          fire();
          controller.error(error);
        }
      },
      cancel(reason) {
        fire();
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };

  return async function devecoFetch(input, init = {}) {
    if (europeanTimezone(timezone())) {
      return jsonError(451, "DevEco Code 模型仅在中国大陆时区可用。", { type: "permission_error", code: "unavailable_for_legal_reasons" });
    }
    let parsed;
    try {
      parsed = await readRequest(input, init);
    } catch (error) {
      return jsonError(400, `无法读取 DevEco Code 请求：${error?.message ?? error}`, { type: "invalid_request_error", code: "invalid_request" });
    }
    const auth = await getAuth().catch(() => null);
    if (!auth?.refresh) {
      return jsonError(401, "请先使用华为账号登录 DevEco Code。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });
    }
    const hold = suspensions.of(auth.refresh);
    if (hold) return suspendedReply(hold);
    let access;
    try {
      access = await resolveAccess(auth);
    } catch (error) {
      return jsonError(error?.signIn === "expired" ? 401 : 502, `DevEco Code: ${error?.message ?? error}`, {
        type: error?.signIn === "expired" ? "authentication_error" : "upstream_error",
        code: error?.signIn === "expired" ? "invalid_token" : "token_error",
        signIn: error?.signIn === "expired" ? "expired" : "kept",
      });
    }
    if (!access) return jsonError(401, "请先使用华为账号登录 DevEco Code。", { type: "authentication_error", code: "invalid_token", signIn: "expired" });

    const headers = new Headers(parsed.request.headers);
    headers.delete("authorization");
    for (const k of ["x-session-affinity", "x-session-id", "x-parent-session-id", "host", "content-length", "accept-encoding", "cookie"]) headers.delete(k);
    let bodyText = parsed.body;
    let json = null;
    if (typeof bodyText === "string" && /\/chat\/completions\/?$/.test(new URL(parsed.request.url, "https://placeholder.invalid").pathname)) {
      try {
        json = JSON.parse(bodyText);
      } catch {
        json = null;
      }
    }
    const named = headerOf(parsed.request.headers, "x-deveco-session") || headerOf(parsed.request.headers, "x-magpie-session") || headerOf(parsed.request.headers, "x-session-affinity") || headerOf(parsed.request.headers, "x-session-id");
    const session = sessionOf(named || openingOf(json?.messages, auth.refresh));
    let chatId = chatIds.get(session);
    if (!chatId) {
      chatId = randomBytes(16).toString("hex");
      if (chatIds.size > 500) chatIds.delete(chatIds.keys().next().value);
      chatIds.set(session, chatId);
    }
    headers.set("authorization", `Bearer ${access}`);
    headers.set("lang", "en");
    headers.set("Chat-Id", chatId);
    headers.set("Session-Id", session);
    headers.set("x-deveco-session", session);
    headers.set("x-deveco-client", `deveco-code@${CLIENT_VERSION}`);
    headers.set("User-Agent", `deveco/${CLIENT_VERSION}`);
    headers.set("X-DevEco-Improvement-Enabled", "false");

    let model = "";
    let task = "";
    let noStream = false;
    if (json && typeof json === "object") {
      if (typeof json.model === "string") {
        model = json.model.replace(/^deveco\//, "");
        json.model = model;
      }
      const row = known[model];
      if (row?.reasoning) {
        json.thinking ??= { type: "enabled" };
        if (json.reasoning_effort === undefined && row.options?.reasoningEffort) json.reasoning_effort = row.options.reasoningEffort;
      }
      task = taskOf(session, json.messages);
      noStream = json.stream !== true;
      headers.set("accept", noStream ? "application/json" : "text/event-stream");
      bodyText = JSON.stringify(json);
    }
    headers.set("x-deveco-task", task || freshId("msg"));
    const targetPath = noStream ? "/sse/codeGenie/maas/v2/no-stream/chat/completions" : "/sse/codeGenie/maas/v2/chat/completions";
    const targetURL = `${studio}${targetPath}`;
    let res;
    try {
      res = await fetchImpl(targetURL, {
        method: "POST",
        headers,
        body: bodyText,
        signal: init?.signal ?? parsed.request.signal,
        redirect: "error",
      });
    } catch (error) {
      return jsonError(502, `无法连接 DevEco Code 上游：${error?.message ?? error}`, { type: "api_error", code: "upstream_unreachable" });
    }
    const refused = async () => {
      const text = await res.text().catch(() => "");
      const found = suspensionOf(text, now());
      if (found) {
        suspensions.add(auth.refresh, found);
        if (model) exitQueue(access, model, session, chatId, task);
        return suspendedReply(found);
      }
      if (res.status === 401 || res.status === 403) {
        return jsonError(401, `DevEco Code 拒绝了这次登录（HTTP ${res.status}），请重新登录华为账号。`, {
          type: "authentication_error",
          code: "invalid_token",
          signIn: "expired",
        });
      }
      const outHeaders = new Headers(res.headers);
      outHeaders.delete("content-encoding");
      outHeaders.delete("content-length");
      outHeaders.delete("transfer-encoding");
      return new Response(text, { status: res.status, statusText: res.statusText, headers: outHeaders });
    };
    if (!res.ok) return refused();
    if (noStream) {
      const text = await res.clone().text().catch(() => "");
      const found = suspensionOf(text, now());
      if (found) {
        suspensions.add(auth.refresh, found);
        if (model) exitQueue(access, model, session, chatId, task);
        return suspendedReply(found);
      }
    }
    if (!model) return res;
    return endsThen(res, () => exitQueue(access, model, session, chatId, task));
  };
}
