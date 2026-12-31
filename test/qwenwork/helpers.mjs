import { createServer } from "node:http";
import { SITES } from "../../src/vendors/qwenwork/sites.mjs";

export const CN = SITES.cn;
export const INTL = SITES.intl;

export const TEST_TOKEN_CN = "cn-device-token-" + "a".repeat(40);
export const TEST_TOKEN_INTL = "intl-device-token-" + "b".repeat(40);
export const REFRESH_CN = "cn-refresh-token";
export const REFRESH_INTL = "intl-refresh-token";

export function makeAuth(token, site, machineId = "machine-test-1", extra = {}) {
  return {
    type: "api",
    key: token,
    metadata: {
      siteId: site.id,
      machineId,
      refreshToken: extra.refreshToken ?? "",
      expiresAt: extra.expiresAt ?? new Date(Date.now() + 3_600_000).toISOString(),
      user: {
        id: "user-" + site.id,
        name: "测试用户",
        email: site.id === "intl" ? "test@example.com" : null,
        organization_id: "org-" + site.id,
        data_policy_agreed: true,
      },
      ...extra,
    },
  };
}

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** Creates a local fake QwenWork gateway serving both site hosts on one port. */
export async function startFakeGateway(handler = {}) {
  const state = {
    requests: [],
    refreshes: 0,
    polls: 0,
    logins: 0,
    inferCalls: 0,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    state.requests.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers, body: bodyText });

    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    if (url.pathname === "/api/v1/deviceToken/poll") {
      state.polls += 1;
      if (handler.poll) return handler.poll({ url, state, send });
      if (state.polls < 2) return send(404, {});
      state.logins += 1;
      const site = handler.site === "intl" ? INTL : CN;
      return send(200, {
        token: site.id === "intl" ? TEST_TOKEN_INTL : TEST_TOKEN_CN,
        refresh_token: site.id === "intl" ? REFRESH_INTL : REFRESH_CN,
        expires_at: Date.now() + 3_600_000,
        user_id: "user-" + site.id,
        user_name: "测试用户",
      });
    }

    if (url.pathname === "/api/v1/deviceToken/refresh") {
      state.refreshes += 1;
      if (handler.refresh) return handler.refresh({ url, bodyText, state, send });
      const parsed = JSON.parse(bodyText || "{}");
      if (parsed.refresh_token === REFRESH_CN) {
        return send(200, {
          device_token: "cn-refreshed-token",
          refresh_token: "cn-refreshed-v2",
          expires_at: Date.now() + 7_200_000,
        });
      }
      if (parsed.refresh_token === REFRESH_INTL) {
        return send(200, {
          device_token: "intl-refreshed-token",
          refresh_token: "intl-refreshed-v2",
          expires_at: Date.now() + 7_200_000,
        });
      }
      return send(401, { errorCode: "INVALID_REFRESH_TOKEN" });
    }

    if (url.pathname === "/api/desktop/chat-modes") {
      if (handler.chatModes) return handler.chatModes({ url, state, req, send });
      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Bearer ") || auth.includes("COSY.")) return send(401, { message: "Bearer required" });
      if (auth.includes("intl")) {
        return send(200, {
          schema_version: 2,
          catalog: [
            { key: "qwen3.8-flash", i18n: { display_name: { en: "Standard", zh: "标准" } }, is_default: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system" },
            { key: "glm-5.3", i18n: { display_name: { en: "Pro", zh: "高级" } }, is_vl: false, price_factor: 1, harness: "oc", source: "system" },
            { key: "gpt-6.1-sol", i18n: { display_name: { en: "Flagship", zh: "旗舰" } }, is_vl: true, price_factor: 1, harness: "cx", source: "system" },
            { key: "qwen4-max", i18n: { display_name: { en: "Qwen4-Max", zh: "Qwen4-Max" } }, frontier: true, is_vl: true, price_factor: 1.4, harness: "oc", source: "system", context_config: { "1M": { token_count: 1_000_000 } } },
            { key: "qwen3.8-max", i18n: { display_name: { en: "Qwen3.8-Max", zh: "Qwen3.8-Max" } }, frontier: true, is_vl: true, price_factor: 1.9, harness: "oc", source: "system" },
            { key: "qwen3.8-flash", i18n: { display_name: { en: "Qwen3.8-Flash", zh: "Qwen3.8-Flash" } }, frontier: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system" },
            { key: "minimax-m4", i18n: { display_name: { en: "MiniMax-M4", zh: "MiniMax-M4" } }, frontier: true, is_vl: false, price_factor: 0.72, harness: "oc", source: "system", max_input_tokens: 500_000 },
            { key: "deepseek-flash", i18n: { display_name: { en: "DeepSeek-V4.1-Flash", zh: "DeepSeek-V4.1-Flash" } }, frontier: true, is_vl: false, price_factor: 0.2, harness: "oc", source: "system" },
            { key: "glm-5.3", i18n: { display_name: { en: "GLM-5.3", zh: "GLM-5.3" } }, frontier: true, is_vl: false, price_factor: 1.3, harness: "oc", source: "system" },
            { key: "byok-custom", i18n: { display_name: { en: "BYOK", zh: "BYOK" } }, frontier: true, is_vl: true, harness: "oc", source: "byok" },
          ],
        });
      }
      return send(200, {
        schema_version: 2,
        catalog: [
          { key: "flash", i18n: { display_name: { en: "Standard", zh: "标准" } }, is_default: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system" },
          { key: "pro", i18n: { display_name: { en: "Pro", zh: "高级" } }, is_vl: false, price_factor: 1, harness: "oc", source: "system" },
          { key: "qwen4-max", i18n: { display_name: { en: "Qwen4-Max", zh: "Qwen4-Max" } }, frontier: true, is_vl: true, price_factor: 1.6, harness: "oc", source: "system" },
          { key: "qwen3.8-flash", i18n: { display_name: { en: "Qwen3.8-Flash", zh: "Qwen3.8-Flash" } }, frontier: true, is_vl: true, price_factor: 0.1, harness: "oc", source: "system" },
          { key: "minimax-m4", i18n: { display_name: { en: "MiniMax-M4", zh: "MiniMax-M4" } }, frontier: true, is_vl: false, price_factor: 0.64, harness: "oc", source: "system", max_input_tokens: 500_000 },
        ],
      });
    }

    if (url.pathname === "/algo/api/v2/model/list") {
      if (handler.catalog) return handler.catalog({ url, state, send });
      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Bearer COSY.")) return send(401, { message: "COSY required" });
      return send(200, {
        qwork: [
          {
            key: "pro",
            display_name: "高级",
            is_vl: true,
            is_default: true,
            price_factor: 1,
            context_config: { "1M": { token_count: 1_000_000 } },
          },
          {
            key: "flash",
            display_name: "标准｜Qwen3.8-Flash",
            is_vl: true,
            price_factor: 0.1,
            max_input_tokens: 180_000,
          },
        ],
      });
    }

    if (url.pathname === "/api/v1/adapter/user/wallets") {
      if (handler.wallets) return handler.wallets({ url, state, send });
      return send(404, { message: "not found" });
    }

    if (url.pathname === "/api/v1/adapter/user/account-context") {
      if (handler.accountContext) return handler.accountContext({ url, state, send });
      const token = req.headers.authorization ?? "";
      if (!token.startsWith("Bearer ")) return send(401, { message: "missing token" });
      return send(200, {
        data: {
          plan: { name: "Pro" },
          quota: { remaining: 800, total: 1000, used: 200 },
        },
      });
    }

    if (url.pathname === "/algo/api/v2/service/pro/sse/agent_chat_generation") {
      state.inferCalls += 1;
      if (handler.infer) return handler.infer({ url, bodyText, state, res, send });
      const frames = [
        { headers: {}, statusCodeValue: 200, body: JSON.stringify({ choices: [{ delta: { content: "你好" }, finish_reason: null }] }) },
        {
          headers: {},
          statusCodeValue: 200,
          body: JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          }),
        },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    return send(404, { message: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    baseURL: `http://127.0.0.1:${port}`,
    state,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
