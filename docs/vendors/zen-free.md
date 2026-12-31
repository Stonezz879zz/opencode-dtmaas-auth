# OpenCode Zen Free `opencode-zen-free`

Provider id：`opencode-zen-free`，模型前缀 `opencode-zen-free/<model>`，例如 `opencode-zen-free/big-pickle`。

## 登录

公共凭据 `public`（免个人 API Key）。两种入口：OAuth 一键登录（直接写入 `public`）或 API Key 兼容入口（任意值按 `public` 处理）。

## 模型

- 实时目录：`GET https://opencode.ai/inference/v1/models`，仅保留免费模型（id 含 `free` 或 `cost.input/output` 为 0）。
- 离线兜底：`big-pickle`、`deepseek-v4.1-flash-free`、`flint-40b-free`、`hy4-flash-free`、`iceman-free`、`mimo-v2.6-flash-free`、`nemotron-3.5-lightning-free`、`nemotron-3.5-super-vl-free`、`seaglass-alpha-free`。

## 额度与签到

Zen 免费层不提供剩余额度接口，`usage` 返回 `{ plan: "OpenCode Zen Free", windows: [] }`；无签到。

## 网关（针对「只有 OpenCode 能用」的防拒措施）

Zen 免费层会对非 OpenCode 来源的请求返回 403 `FreeTierError` 或 429 `FreeUsageLimitError`。网关按 OpenCode 2.2.5 的请求形态发送：

- URL 固定为 `https://opencode.ai/inference/openai/v1/chat/completions`；
- 请求头精确为 `authorization: Bearer public`、`content-type`、`user-agent: opencode/latest/2.2.5/cli`、`b3` / `traceparent` 追踪头、`x-opencode-client: cli`、`x-opencode-project`（`sha1("directory:" + cwd)`）、`x-opencode-session`、`x-opencode-session-id`、`x-session-affinity`、`x-session-id`；并丢弃宿主/agent 自带头；
- 缺少 `<env> Working directory: ... </env>` 系统块时自动在系统消息后追加；
- 工具策略：Agent 的非 OpenCode 工具改名为 `fn_<sha256(name) 前 12 位>`，同时补齐 5 个 OpenCode 核心工具占位（`edit`、`glob`、`grep`、`read`、`shell`，描述为不可用），响应流中再把 `fn_*` 名称改回调用方工具名；
- 错误：401 → `expired`；402/403/429 → `kept`。

## 已知边界

- 未实现 Anthropic Messages / Responses 两个协议分支，只代理 OpenAI Chat Completions。
- 未复刻工具描述更换与响应截断处理，仅做工具改名与占位。

## 真机验证记录（2026-12-30）

- 真实 API Key 验证：`usage` 输出 `OpenCode Zen Free`（无窗口）；该平台不提供签到与额度接口。
