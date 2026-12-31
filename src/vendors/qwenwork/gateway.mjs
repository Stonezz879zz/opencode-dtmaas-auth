// OpenAI-compatible gateway for QwenWork's COSY-signed infer endpoint.

import { isObject, sanitizeMessage } from "../../shared/util.mjs";
import { readRequest } from "../../shared/gateway.mjs";
import { buildInferBody, normalizeModelKey } from "./body.mjs";
import { buildCosyHeaders, encodeBody } from "./cosy.mjs";
import { aggregateStream, transformStream } from "./stream.mjs";
import { builtinModelCatalog } from "./catalog.mjs";

export const INFER_PATH =
  "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1";

export function jsonError(status, message, { signIn } = {}) {
  const headers = { "content-type": "application/json; charset=utf-8" };
  if (signIn) headers["x-magpie-sign-in"] = signIn;
  return new Response(
    JSON.stringify({
      error: {
        message: String(message ?? "").slice(0, 500),
        type: status === 401 || status === 403 ? "authentication_error" : "upstream_error",
      },
    }),
    { status, headers },
  );
}

export function classifySignIn(status, text = "") {
  if (status === 401 || status === 403) return "expired";
  if (/login expired|invalid_token|INVALID_TOKEN|unauthorized/i.test(text)) return "expired";
  return undefined;
}

export async function gatewayFetch(
  input,
  init = {},
  { getAuth, resolveCredential, readOptions, fetchImpl = globalThis.fetch, site, lookupModel, now } = {},
) {
  const { request, method, body } = await readRequest(input, init);
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return jsonError(400, "QwenWork 网关收到无效的请求地址");
  }
  const pathname = url.pathname.replace(/\/+$/, "");

  if (pathname.endsWith("/models") && (method === "GET" || method === "POST")) {
    const models = (await lookupModel?.()) ?? builtinModelCatalog(site, site.gateway);
    return new Response(
      JSON.stringify({
        object: "list",
        data: Object.values(models).map((model) => ({
          id: model.id,
          object: "model",
          created: 0,
          owned_by: site.provider,
        })),
      }),
      { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
    );
  }

  if (method !== "POST" || !pathname.endsWith("/chat/completions")) {
    return jsonError(404, `QwenWork 不支持该端点：${pathname}`);
  }

  let json;
  try {
    json = body && body.trim() ? JSON.parse(body) : {};
  } catch {
    return jsonError(400, "QwenWork 网关请求体不是合法 JSON");
  }
  if (!isObject(json)) return jsonError(400, "QwenWork 网关请求体必须是 JSON 对象");

  const options = readOptions();
  let credential;
  try {
    credential = await resolveCredential(getAuth, options);
  } catch (error) {
    return jsonError(401, `QwenWork 登录态无效：${sanitizeMessage(error?.message ?? error, [], 300)}`, {
      signIn: "expired",
    });
  }
  if (!credential) {
    return jsonError(401, "未登录 QwenWork，请先执行 magpie plugin login " + site.provider, {
      signIn: "expired",
    });
  }

  const modelKey = normalizeModelKey(json.model, site.provider, site.id);
  const models = (await lookupModel?.()) ?? builtinModelCatalog(site, site.gateway);
  const spec = models[modelKey] ?? {};
  const inferBody = buildInferBody({ body: json, modelKey, siteId: site.id, spec });
  const wire = encodeBody(inferBody);
  const inferUrl = `${credential.gateway.replace(/\/+$/, "")}${INFER_PATH}`;
  const { headers } = buildCosyHeaders({
    url: inferUrl,
    credential,
    machineId: credential.machineId,
    cosyVersion: credential.cosyVersion,
    body: wire,
    mode: "chat",
    modelKey,
  });

  const id = `chatcmpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const created = Math.floor((now ? now() : Date.now()) / 1000);
  const stream = json.stream !== false;
  const secrets = [credential.token, credential.refreshToken].filter(Boolean);

  let upstream;
  try {
    upstream = await fetchImpl(inferUrl, {
      method: "POST",
      headers,
      body: wire,
      signal: request.signal,
      redirect: "error",
    });
  } catch (error) {
    if (request.signal?.aborted || error?.name === "AbortError") throw error;
    return jsonError(502, `QwenWork 上游连接失败：${sanitizeMessage(error?.message ?? error, secrets, 300)}`);
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "");
    const signIn = classifySignIn(upstream.status, text);
    return jsonError(
      upstream.status,
      `QwenWork 上游错误（HTTP ${upstream.status}）：${sanitizeMessage(text, secrets, 400)}`,
      { signIn },
    );
  }

  if (!stream) {
    try {
      const completion = await aggregateStream(upstream, {
        model: modelKey,
        id,
        created,
      });
      return new Response(JSON.stringify(completion), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      if (request.signal?.aborted || error?.name === "AbortError") throw error;
      return jsonError(
        error?.status || 502,
        `QwenWork 上游响应错误：${sanitizeMessage(error?.message ?? error, secrets, 400)}`,
        { signIn: classifySignIn(error?.status) },
      );
    }
  }

  return transformStream(upstream, {
    model: modelKey,
    id,
    created,
    signal: request.signal,
  });
}
