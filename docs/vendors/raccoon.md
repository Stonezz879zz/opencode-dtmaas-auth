# 商汤小浣熊 `raccoon`

Provider id：`raccoon`，模型前缀 `raccoon/<model>`。

## 登录

1. **粘贴令牌**：小浣熊 `access_token`（或含 `access_token`/`refresh_token` 的 JSON token 对）；通过 `GET /api/web/auth/v1/user_info` 校验，失败拒绝。
2. **手机号 + 密码**：`POST /api/iam/v1/auth/login/password/phone`，按登录页同款 AES-CFB（key `senseraccoon2023`、随机 IV、base64(IV+cipher)）加密手机号与密码；**只保存 access token，不保存密码**。

令牌刷新：`POST /api/web/auth/v1/refresh`，失败标记 `expired`。

## 模型

实时目录 `GET /api/web/llm/v2/model_catalog`，过滤非对话类型，映射上下文/输出、视觉/推理/工具能力、积分倍率 `rate` 与限免标记（`billing_effective_multiplier: 0` → `free`）；离线兜底 5 个模型。

## 额度

`GET /api/web/points/v1/balance` 读取可用积分 `available_points` 与每日池 `daily_points`；接口 403 时回退 `GET /api/web/office/v3/setting_info` 读 `available_points`。输出 `Credits` 钱包窗口与 `Daily pool`（`aside`）窗口；401/`200003` → `expired`。

## 签到

平台自 2026-12-09 起每日积分改为带阿里验证码的手动领取，插件不绕过验证码：读取 `setting_info` 的 `daily_point_claim`，`claimed` → `done`，`claimable` → `ineligible` 并提示到客户端或 `https://xiaohuanxiong.com/work`「每日积分领取」完成验证；无该字段时返回 `inactive`。

## 网关（防「非官方客户端」限制）

使用小浣熊桌面客户端 1.3.0 的聊天请求头（`User-Agent: AsyncOpenAI/Python 2.8.0`、`X-Stainless-*`、`x-client-name: @raccoon/office-desktop`、`x-client-platform`、`x-client-version: v1.3.0`、`x-client-channel: official`、`x-client-os-version`）以及 `X-RACCOON-Session-ID` / `X-RACCOON-Turn-ID`；空 `parameters` 的工具补 `type: "object"`。错误映射：`200003`/401 → `expired`；`200109` 非官方客户端限制 → 403 明确说明并 `kept`；`200114` 封禁说明保留；`1000007` 积分不足 → 400 `insufficient_quota`。

## 已知边界

- 未实现浏览器 OAuth 回环登录、手动回调链接换取 token、本机客户端 `auth.json` 导入。
- 模型目录的付费 `-p` id 合并逻辑未完整复刻。

## 真机验证记录（2026-12-30）

- 真实账号（`raccoon#jdtcvw`）验证：模型目录 10 个（`sn-sensenova-6-9-flash` 等）；`usage` 输出「商汤小浣熊」、脱敏手机号 `136****3120`、`Credits` 余额与 `Daily pool` 每日池。

## 续期并发保护（2026-12-30）

`auth.refresh` 改走共享 `client.auth.lock` 账号锁并设置 `keepAlive: false`、`rotating: true`，避免多宿主并发刷新同一 refresh token。
