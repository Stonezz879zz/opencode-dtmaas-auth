# AutoClaw `autoclaw` / `autoclaw-cn`

| Provider id | 站点 | 对话主机 | 积分/签到网关 |
| --- | --- | --- | --- |
| `autoclaw` | 国际版（autoglm-api.autoglm.ai） | `https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions` | `autoglm-api.autoglm.ai` |
| `autoclaw-cn` | 国内版（智谱澳龙） | `https://autoglm-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions` | `autoglm-acceleration-api.zhipuai.cn`（备用 `autoglm-api.zhipuai.cn`） |

## 登录

粘贴 `accessToken`（可带 refresh token 与 uid）：校验时以 2.6 客户端头访问 `GET /agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw`，401/403/410000 拒绝保存。令牌刷新走 `/userapi/v1/refresh`（`400002` 时回落 `/userapi/v1/agent-refresh`），带 `X-Auth-Appid`/`X-Auth-Sign` 业务签名头。

## 模型

`GET <catalogHost>/autoclaw-proxy/proxy/autoclaw-model-config`（2.6 客户端头），解析 `routeModelId`、上下文/输出、推理能力与 `creditCostFactor`（写入 `rate`）；离线兜底 4 个模型：`zai_auto`、`zai_auto-fast`、`zai_glm-5.3-flash`、`zaicoding_glm-5.3`。

## 额度

`GET <identity gateway>/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw`，缺少 `total_balance` 时回退 `/api/v1/wallet-instances`；输出「积分余额」钱包窗口（`balance` 数值，支持路由）并在 `balance` 字符串附带细分钱包（如「赠送积分 500 · 会员积分 734」）。

## 自动签到

连续签到卡片：`GET /asset-operation/api/v1/checkin/card` → 未领时 `POST /asset-operation/api/v1/checkin/claim`（`{client_request_id}` 幂等），映射 `claimed` / `done` / `inactive` / `ineligible`（650301）/ `failed`；使用 2.6 客户端头（`X-Channel: official`、`X-Version` 2.6.0/2.6.1、`X-Request-ID`、Electron UA）。

## 网关（官方客户端头 + 内容清理）

- 对话请求使用官方桌面端头：`OpenAI/JS 6.26.0`、`X-Stainless-*`、`X-Version: 2.0.3`、`X-Channel: official`、`X-Auth-*` 签名头、`X-Client-Type: pc`、`X-Session-Id`（按对话首条消息派生的稳定 UUID）、`X-Authorization: Bearer`。
- 系统提示词中会被网关 406 拒绝的框架名（Claude Code / Claude Agent SDK / DeepSeek Harness / Codex / GLM 措辞等）自动改写为中性表述。
- 401 自动刷新重试一次；406 WAF 拒绝 → 502 并给出说明。

## 已知边界

- 未实现浏览器 OAuth（含阿里滑块验证）与 OTP 手机验证码登录。
- 「本轮消耗」/活动积分的本地状态账本、按模型免费额度窗口未实现。

## 真机验证记录（2026-12-30）

- 真实账号（`autoclaw-cn`）验证：模型目录 7 个（`zai_auto`、`zai_auto-fast` 等）；`usage` 输出「AutoClaw 国内版」与 `600 积分` 余额。

## 模型目录与续期修复（2026-12-30）

- 模型配置真实字段是 `contextWindow`、`maxTokens`、`input: ["image","text"]`、`reasoningLevel`；旧解析只认 `contextLength/maxOutputTokens/vision`，导致全部模型上下文固定 128000、输出 32000、无多模态。现已按真实字段映射（真机 7 个模型，如 `zai_auto` 1M 上下文 / 131072 输出 / 多模态 / low-max-high 思考档位）。
- `auth.refresh` 与网关 401 重试统一走共享 `client.auth.lock` 账号锁、锁内重读最新凭据并只消费一次 refresh token；设置 `keepAlive: false`、`rotating: true`。
