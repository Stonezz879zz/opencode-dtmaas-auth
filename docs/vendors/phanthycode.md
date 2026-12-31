# PhanthyCode 一体化 `phanthycode`

Provider id：`phanthycode`，模型前缀 `phanthycode/<model>`，基址 `https://code.phanthy.com`。

## 登录

1. **浏览器授权（PKCE）**：本机随机端口监听 `/oauth/callback`，打开 `https://code.phanthy.com/oauth/authorize`（client `phanthy-code-cli`，scope 含 `user:profile user:inference` 等），回调 `code` 换票 `/oauth/token`（`authorization_code` + `code_verifier`）。
2. **粘贴令牌**：支持裸 access token、`.credentials.json` 全文或 `{access_token, refresh_token}` JSON；只有 refresh token 时先刷新出 access token。

刷新：`POST /oauth/token`（`grant_type=refresh_token`），`invalid_grant`/400/401 标记 `signIn: expired`。

## 模型

`GET /api/phanthy_code/models`（Bearer），解析上下文/输出/推理能力与免费标记；离线兜底 `Phanthy-fast`、`Phanthy-pro`、`Phanthy-ultra`。

## 额度与签到

- 额度：`GET /api/oauth/usage/summary`（失败回退 `/api/oauth/usage`），提取可用积分（兼容 `available_points` / `balance` / `records` 等多种字段）输出 `Credits` 钱包窗口；存在临期积分时追加 `临期积分`（`aside`）。
- 签到：`GET /api/oauth/rewards?type=daily_login` 检查今日是否已有 daily/login 账单 → `POST /api/oauth/activities/daily-login/claim` → 复读奖励或余额差确认到账，返回 `claimed`（带积分）/`done`。

## 网关与防封（解决「拒绝非客户端平台访问」）

PhanthyCode 官方存在两条客户端通路，插件默认采用 **B 路（phanthy-codeo 0.2.23）**——它不依赖 Ed25519 证明链，但保留官方客户端指纹：

- URL 固定为 `https://code.phanthy.com/v1/messages`（Anthropic Messages；OpenAI 协议请求走 `/v1/chat/completions`）；
- 请求头：`Authorization: Bearer <access>`、`user-agent: phanthy-codeo/0.2.23`、`anthropic-version: 2023-06-01`、`x-phanthy-product: phanthy_code`、`x-phanthy-client: cli`、`x-phanthy-client-source: cli`、`x-phanthy-session`、`x-phanthy-request`（UUID）、`x-phanthy-cli-device`（12 字段 base64url JSON 设备头，含 `cliVersion: 0.2.23`）；
- 不透传宿主/agent 的 `Authorization`/SDK 头，避免「有 API 流量但画像不像客户端」；
- 401 自动刷新 access token 重试一次；
- 封禁字眼（`disabled_account` / `account_frozen` / 账号封禁等）→ 403 `account_banned`（`kept`，不误标登录失效）；`request_not_authorized`（要求设备签名换票）→ 403 明确说明未启用证明路径。

## 已知边界

- **未实现 persona A（claude-sidecar + Ed25519 设备注册 / 12 段证明 / 403 换票 / 41 段签名）**；若服务端强制要求设备证明，会返回 `request_not_authorized` 提示。
- 额度/签到接口按 Bearer 调用；若上游要求设备签名，相应结果会返回失败说明。
- 未实现产品事件上报、活动汇总行、本机客户端导入。

## 真机验证记录（2026-12-30）

- 真实账号验证：模型目录 22 个；`usage` 输出「体验版」、脱敏手机号 `+86 136****3120`、余额 `3,000 积分` 与「5 小时额度 / 7 天额度 / 月度积分」三窗口（`amount/limit/resetsAt/span` 齐全）。
- `/api/oauth/usage/summary` 的 `plan.name` 作为套餐名；`/api/oauth/rewards` 的 `reward_type` 为 `daily_login`、`status` 为 `granted` 才计入今日签到奖励；桌面客户端之外的签到会被 401 `desktop_installation_required` 拒绝，映射为 `ineligible`。

## 模型目录解析修复（2026-12-30）

真实 `/api/phanthy_code/models` 使用 `label`、`context_window`、`limits.max_output_tokens`、`capabilities.reasoning_efforts`；旧解析读的是 `name/context_length/max_output_tokens`，导致名称回退为 id、上下文固定 200000、输出固定 32000、推理恒为 true。现已按真实字段映射并生成对应 `variants`（如 low/high/max），真机 22 个模型元数据正确。续期走共享账号锁并设置 `keepAlive: false`、`rotating: true`。
