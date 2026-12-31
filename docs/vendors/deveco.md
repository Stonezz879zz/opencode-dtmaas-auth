# DevEco Code `deveco`

Provider id：`deveco`（华为 DevEco Code / CodeGenie 内置模型），模型 id 来自账号自己的 `/codeGenie/modelConfig`。

## 谁可以用

- 中国大陆华为账号、已完成实名认证；
- 已同意 DevEco Code 产品协议（浏览器登录时本机需有记录，或已通过官方客户端/Studio 同意）；
- 不在欧洲时区使用（网关直接返回 451）。

平台会因异常使用暂停账号（403），插件会按华为原文记录暂停到恢复时间，期间不再发送对话请求（登录后重新登录可立即再问一次）。

## 登录

1. **粘贴 JWT token**（无浏览器 / 远程）：粘贴裸 JWT 或 `JWT.json`；调用 `authrouter/auth/api/jwToken/check` 校验（非 CN 账号或未实名会被拒绝，未实名时再带 `refresh=true` 复查一次），换取 30 分钟 access token，JWT 作为长期凭据。
2. **华为账号浏览器登录**：在 `127.0.0.1` 的 DevEco Code 自有端口（10101、34567–34570）监听 `/callback`，打开 `/console/DevEcoIDE/apply?port=&appid=1008&code=<state>`；回调 `tempToken`（要求 `code` 匹配 `state`、`siteId=1`）再经 `temptoken/check` 换 JWT。

`auth.refresh` 在到期前 5 分钟用同一 JWT 调 `jwToken/check?refresh=true` 续期。

## 模型

`GET /codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.0.3.1-stable`，按 `blacklist` 过滤，`thinking_mode: on` 视为推理模型，`tool_call_mode: tool_calls` 视为支持工具，`reasoning_effort` 解析为 `variants` 与默认档位。

## 额度

`POST /codeGenie/credit/query`（`Authorization: Bearer` + `lang: cn`）：有积分则输出 `Credits` 钱包窗口（`balance`、可选 `used / total used · left`）；积分未开通（404/409 等）时回退 `POST /sse/codeGenie/queryUsageQuota`，输出 `Hourly` / `Weekly` / `Monthly` 窗口（`amount`/`limit`/`used`/`resetsAt`）。

## 网关：解决「被服务端封禁/拒绝非客户端平台访问」

DevEco Code 服务端按客户端形态识别请求：非官方客户端常收到 400/4011/「X-DevEco-Task is too long」或直接拒绝。本插件按官方 DevEco Code 0.3.1 的请求方式发送：

- 请求头：`Authorization: Bearer <access>`、`lang: en`、`Chat-Id`（32 位十六进制，每会话复用）、`Session-Id` 与 `x-deveco-session`、`x-deveco-task`、`x-deveco-client: deveco-code@0.3.1-stable`、`User-Agent: deveco/0.3.1-stable`、`X-DevEco-Improvement-Enabled: false`；
- 会话与任务 ID 严格采用官方 30 字符格式 `ses_` / `msg_`（12 位十六进制时间前缀 + 14 位 base62，≤32 字符）；调用方传入的任意会话 ID 通过 SHA-256 稳定映射，同一对话的每一步复用同一 Session-Id，同一用户消息重试复用同一 X-DevEco-Task；
- 流式走 `/sse/codeGenie/maas/v2/chat/completions`（`Accept: text/event-stream`），非流式改写为 `/sse/codeGenie/maas/v2/no-stream/chat/completions`（`Accept: application/json`），避免 406；
- 推理模型自动补 `thinking: {type: "enabled"}` 与目录默认 `reasoning_effort`；
- 响应结束或被取消时调用 `POST /sse/codeGenie/exitSessionQueue?modelId=` 释放队列，避免占满会话配额；
- 识别账号暂停文案（`temporarily suspended` / 中文封禁字样，解析北京时间恢复点，缺省 24 小时），返回 403 `account_suspended`（`x-magpie-sign-in: kept`），并在暂停期内短路不再请求上游；重新登录会清空暂停记录。

> 注意：华为官方明确会暂停「异常使用」的账号，请勿使用重要华为账号。

## 已知边界

- 浏览器登录未检查本机产品协议记录文件，仍以华为服务端校验为准。
- 暂停记录仅保存在插件进程内存中，重启后重新检测；未实现跨进程落盘。

## 真机验证记录（2026-12-30）

- 真实账号验证：`/codeGenie/credit/query` 409 后回退 `queryUsageQuota`，读出 `Hourly` 窗口（`used 0 / 500000000`）；`nextResetTime` 形如 `2026-12-31 00:00:00`（无时区），`parseResetTime()` 统一按 `+08:00` 解析为 `2026-12-30T16:00:00.000Z`。模型目录 1 个：`DeepSeek-V4.1-Flash-1214`。


## 续期并发保护（2026-12-30）

`auth.refresh`、网关 `resolveAccess` 与 usage 续期统一走共享 `client.auth.lock` 账号锁，锁内重读最新凭据后再换取 access token，设置 `keepAlive: false`、`rotating: true`。
