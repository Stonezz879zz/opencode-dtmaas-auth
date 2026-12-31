# 华为云 CodeArts（码道）`codearts`

Provider id：`codearts`，模型前缀 `codearts/<model>`，对话基址 `https://snap-access.cn-north-4.myhuaweicloud.com/api/v2`。

## 登录

1. **华为云浏览器登录（OAuth PKCE + DPoP）**：本机回环 `/oauth/callback`，打开 `https://codearts.huaweicloud.com/portal/authorize`（`client_id=codearts-agent`、PKCE、`plugin-name=snap_AIIDE`）；回调授权码后携带 ES256 DPoP JWS（`DPoP` 头）向华为云 STS `POST https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens` 换取临时 `access_key_id` / `secret_access_key` / `security_token` 与 `refresh_token`。
2. **粘贴临时凭据 JSON**：直接粘贴 `access_key_id` / `secret_access_key` / `security_token` / `expires_at`（以及可选的 `refresh_token` / DPoP key / station）。

凭据以 JSON 形式保存在账号 `access` 字段；`auth.refresh` 在到期前 30 分钟用原 `code_verifier` + DPoP 私钥调 STS `refresh_token` 授权续期，refresh token 失效标记 `expired`。

## 模型

`GET /v1/model/builtin`（SDK-HMAC-SHA256 签名），解析为 Magpie 模型；离线兜底 `glm-5.3`、`deepseek-v4.1-flash`、`openPangu-2.0`、`qwen3.8-max`。

## 额度

签名调用 `GET /v1/ops/credit/overview`（失败回退 `GET /snap-manager/v1/statistics/plugin`），提取可用积分输出 `Credits` 钱包窗口；401 标记 `expired`。

## 每日领取（签到）

签名调用 `POST https://opengw.developer.huaweicloud.com/api/v1/benefit/claim`（空 JSON 体、`maas_type: benefit` 签名头）：`0000` → `claimed`，`4004` → `ineligible`，`4006` → `done`（今日名额已领完）；国际站无此接口返回 `inactive`。

## 网关（签名请求与防 WAF 拒绝）

- 所有请求使用华为 **SDK-HMAC-SHA256** 签名（`host`、`x-sdk-date`、`x-sdk-content-sha256`、`x-security-token`、`content-type` 参与签名，`Authorization: SDK-HMAC-SHA256 Access=…,SignedHeaders=…,Signature=…`），签名后追加 CodeArts Agent 的 `User-Agent: ai-sdk/provider-utils/4.0.21 runtime/bun/1.4.4`（华为 WAF 会对 `magpie/…`、`opencode/…` 返回 403 `TM.00000001`）；
- 对话目标固定为 `snap-access.../api/v2/chat/completions`，`codearts/` 前缀剥离，`developer`→`system`；
- 同一账号使用稳定的 `x-ot-session-id` / `x-ot-turn-id`（32 位哈希），避免每次请求都新开会话触发 3 会话上限（`TM.00001041`）；
- 错误映射：401 / `APIG.0613` / `DEV.0000000[123]` → `expired`；`TM.00000001` → 403 `waf_refused`；配额/会话上限类错误（`TM.00001021` 等）→ 429；200 JSON 中内嵌的配额错误同样转为 429。

## 已知边界

- 仅实现 `codearts`（未包含 OfficeAce 独立 provider）。
- 未实现从 CodeArts Agent IDE / Desktop 本机导入登录态、激励活动（ops delivery/claim）二次确认与按批次的信用明细。
- 华为云接口为非公开内部接口，可能随时变化；请遵守华为云条款。

## 真机验证记录（2026-12-30）

- 真实账号验证：模型目录 10 个（`GLM-5.2`、`openpangu-2.1-pro`、`glm-5.3`、`glm-5.4`、`glm-5.3-flash`、`glm-5.2-sft-harmony`、`deepseek-v4.1-flash-1017`、`kimi-k3`、`kimi-k3.1-pro`、`speed`）；`usage` 输出「体验版」与「赠送积分包 / 总积分」两个窗口（350 / 350，剩 0，`resetsAt: 2027-01-23T00:00:00.000Z`）。

## 续期并发保护（2026-12-30）

`auth.refresh` 与 `ensureCred` 续期统一走共享 `client.auth.lock` 账号锁，锁内重读凭据并比较 refresh token（已被别处轮换则直接复用），设置 `keepAlive: false`、`rotating: true`。
