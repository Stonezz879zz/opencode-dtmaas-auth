# Sybil（多厂商插件包内的 `sybil` 供应商）

把 **Sybil**（[sybil.com](https://sybil.com/)）接入 Magpie / OpenCode 的供应商插件。本插件是 `opencode-llm-providers` 多厂商包中的 provider 之一（其余为 `dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`、`bailian`、`megaseek`、`qwenwork`、`qwenwork-intl`），账号、模型、额度与网关彼此独立。

- Provider id：`sybil`；模型前缀 `sybil/<model>`（例如 `sybil/zai-org/GLM-5.3-Flash`、`sybil/Qwen/Qwen3-8B`）
- 包名：`opencode-llm-providers`；显示名：**Sybil**
- 推理地址（OpenAI 兼容）：`https://api.hub.sybil.com/v1`
- 控制台 / 账号接口：`https://sybil.com`（`/api/account/me`、`/api/account/subscription`、`/api/platform/account/usage`、`/api/keys`）
- 模型：公开 `GET /v1/models`（2026-12-27 实测 110 个条目，其中 107 个对话模型、3 个即将上线的图像/视频模型）；插件内置 8 个热门模型作为配置期目录
- 额度：通过浏览器登录捕获的 Sybil Hub 会话 Cookie 读取套餐月/周额度、Credits 余额与近 30 天用量；**推理预览期免费至 2027-01-01**，无 Cookie 时只显示预览提示
- 零第三方运行时依赖（Node.js ≥ 20；浏览器登录需要 Node.js ≥ 22 或 Bun 的 `WebSocket`）

## 1. 登录方式

| 方式 | 输入 | 保存内容 |
| --- | --- | --- |
| 方式 1：**Sybil API Key** | 在 https://sybil.com/keys 创建并复制的 API Key（只在创建时完整显示一次） | `type: "api"` + `key`，`metadata: { loginMethod: "api-key" }` |
| 方式 2：**浏览器登录（自动获取 Cookie）+ 手动 API Key** | 先填写已有 API Key，再在系统浏览器完成 sybil.com 登录（邮箱/Google） | `type: "api"` + `key`，`metadata: { loginMethod: "browser", consoleCookie, browserCookieDomain, consoleOrigin, accountId?, accountEmail? }` |

```powershell
magpie plugin login sybil
magpie quota sybil --json
magpie provider models sybil
magpie provider test sybil zai-org/GLM-5.3-Flash
```

### API Key 校验（零 token 消耗）

Sybil 的 `GET /v1/models` 是公开接口，无法用来校验 Key。插件改为发送一次空请求体的：

```http
POST https://api.hub.sybil.com/v1/chat/completions
Authorization: Bearer <key>
Content-Type: application/json

{}
```

Sybil 先做鉴权、再做请求体校验，因此：

- 无效 / 被吊销 / 缺失 Key → `401`（`metadata.reason: invalid_api_key`）→ 拒绝保存并提示「Sybil API Key 无效、被禁用或已失效」；
- 有效 Key → `400 invalid_request`（或 `402`/`429` 等非认证错误）→ 视为 Key 有效并保存；
- 网络错误、超时、5xx、响应体不是 JSON → 不阻塞保存有效 Key。

可用 `validate_key_on_login: false` 关闭在线校验，仅做本地校验（非空、单行无空白、≤4096 字符；不强制前缀）。Key 与 Cookie 均不会出现在错误信息中（错误信息经过脱敏）。

### 浏览器登录与 Cookie 捕获

方式 2 复用共享模块 `src/shared/browser.mjs`：

- 打开 `https://sybil.com/keys`（未登录时页面会引导到 `/sign-in?next=/keys`），使用一次性临时 profile 与系统 Chromium（Chrome / Edge / Chromium / Brave）；
- 轮询 CDP `Storage.getCookies`，把适用于 `sybil.com` 的 Cookie 拼成 `Cookie` 头后调用 `GET {consoleOrigin}/api/account/me`（附带 `Origin: https://sybil.com` 与 `Referer: https://sybil.com/keys`，Hub 会校验来源）；返回 `id`/`email` 即视为登录成功；
- 成功后保存 `metadata.consoleCookie`、`metadata.browserCookieDomain`（`sybil.com`）、`metadata.consoleOrigin`（`https://sybil.com`）、`metadata.accountId` 与 `metadata.accountEmail`，并关闭浏览器、删除临时 profile；
- 超时、取消、窗口关闭或新登录替换旧登录时同样关闭浏览器并清理 profile；
- 因为 Sybil 新版 API Key 只在创建时完整显示一次，Hub 页面只能列出 Key 前缀（`prefix`），无法回读完整 Key，所以浏览器登录仍要求先填写已有 API Key（可在浏览器中创建或确认）。

Cookie 只发往 `consoleOrigin`（默认 `https://sybil.com`）的 `/api/*` 账号接口，**不会**发往推理地址 `api.hub.sybil.com`；网关会清洗请求头中的 `cookie` / `origin` / `referer`。

## 2. 模型列表（`provider.models`）

```text
GET https://api.hub.sybil.com/v1/models
```

该接口是公开的（无需 Key），响应为 OpenAI 风格列表：

```json
{
  "object": "list",
  "data": [
    {
      "id": "zai-org/GLM-5.3-Flash",
      "object": "model",
      "created": 0,
      "owned_by": "Z.ai",
      "context_length": 262144,
      "native_preview": true,
      "unbilled": true
    }
  ]
}
```

- `context_length` 直接映射为 `limit.context`；Sybil 未公布输出上限，`limit.output` 取 `min(context, 32768)`；
- `unbilled: true` 表示预览期不扣费，插件设置 `free: true` 与 `tag: "免费"`；
- 图像 / 视频 / 即将上线的模型（`modality` 非 `text`、`endpoints` 不含对话端点、或 `availability: "coming_soon"`）默认过滤，`include_non_chat: true` 可列出；
- 名称与能力：内置目录覆盖 8 个热门模型（`Qwen/Qwen3-8B`、`zai-org/GLM-5.3-Flash`、`deepseek-ai/DeepSeek-V4.1-Flash-1214`、`MiniMaxAI/MiniMax-M3.1-Flash`、`deepseek-ai/DeepSeek-V4-Flash`、`nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16`、`Qwen/Qwen3.5-35B-A3B-FP8`、`openai/gpt-oss-120b`），其余 id 按名称规则推断视觉/推理/工具能力；未知 id 不会被丢弃；
- `config()` 阶段先写入内置的 8 个热门模型，`provider.models` 拿到账号后刷新为实时完整目录（2026-12-27 实测 107 个对话模型）；
- `/models` 为空时回退内置目录；拉取失败时保留上次成功的列表（或内置目录），并附带 `Symbol.for("magpie.fellBack")` 与 `magpie.fellBackWhy`；401/认证错误抛出 `signIn: "expired"`。

## 3. 额度与用量（`auth.usage`）

账号数据来自 sybil.com Hub 接口，需要 `metadata.consoleCookie`：

| 接口 | 用途 | 关键字段 |
| --- | --- | --- |
| `GET /api/account/me` | 账号与 Credits 余额 | `id`、`email`、`credits`、`unbilled`、`canInfer` |
| `GET /api/account/subscription` | 套餐与额度 | `status`、`plan`（`starter`/`pro`/`max`）、`allowance.{totalCredits, remainingCredits, resetsAt, weekCapCredits, weekRemainingCredits, weekResetsAt}`、`paygOverflow` |
| `GET /api/platform/account/usage?days=30&tz=UTC` | 近 30 天用量 | `totals.{requests, succeeded, failed, canceled, inputTokens, outputTokens, credits, ...}`、`accountingMode` |

- **Credits 换算**：`1 credit = $0.00000001`（`CREDIT_USD = 1e-8`，即 100,000,000 credits = $1.00）；月/周额度窗口以美元为 `limit` / `amount`，同时输出 `balance` / `balanceText`；
- **套餐映射**：`starter` → `Starter`、`pro` → `Pro`、`max` → `Max`；无套餐为 `Free`；
- **窗口**：`本月套餐额度`、`本周套餐额度`（可参与路由，带 `limit`/`amount`/`used`/`resetsAt`/`balance`）、`Credits 余额`（`aside`）、`近 30 天用量`（`aside`）、`免费预览期`（`aside`，`unbilled` 为真或 `accountingMode: "unbilled"` 时显示，说明推理免费至 2027-01-01）；
- **无 Cookie**（仅方式 1 登录）：不发网络请求，返回 `plan: "Free"` 与一条 `Sybil 额度` 提示窗口，说明当前推理免费至 2027-01-01，并建议重新选择方式 2 登录以显示额度；
- **会话过期**（`/api/account/me` 或 subscription 返回 401）：返回 `error` 提示「Sybil 控制台登录会话已过期，请重新使用浏览器登录」与 `signIn: "kept"`（API Key 仍可用于推理，不会误清账号）；
- **部分失败**：`/api/account/me` 与 subscription 并行请求，其中一个成功就保留对应窗口并附带脱敏后的 `error`；usage 失败不影响额度展示；
- 请求均带 `Cookie`、`Origin`、`Referer`、`Accept: application/json` 与 `User-Agent`；错误信息对 API Key 与 Cookie 做脱敏。

## 4. 网关与错误矩阵

- 推理请求固定映射到配置的 `baseURL`（默认 `https://api.hub.sybil.com/v1`），支持 `metadata.baseURL` 与 `base_url` 选项覆盖（仅 https 或本机回环 http）；
- 复用 `src/shared/gateway.mjs`：清洗调用方 `authorization` / `cookie` / `origin` / `referer` / `x-forwarded-*` 等头，注入 `Authorization: Bearer <当前账号 Key>`；请求体剥离 `sybil/` 前缀（保留模型 id 内部的 `vendor/model` 斜杠）、`developer` → `system`、`max_completion_tokens` → `max_tokens`；成功响应（含 SSE 流）原样透传；
- 错误体沿用 OpenRouter 形状：`{"error":{"code":401,"message":"...","type":"...","param":null,"metadata":{"error_type":"authentication","reason":"invalid_api_key"}}}`；保留上游状态码与原文，追加 `x-magpie-sign-in`。

| 状态 / reason | `X-Magpie-Sign-In` | 说明 |
| --- | --- | --- |
| `401` / `invalid_api_key` / `authentication` | `expired` | Key 缺失、无效或被吊销 |
| `402`（`insufficient_balance`、`allowance_exhausted`） | `kept` | 套餐额度或 Credits 用尽 |
| `403`（`billing_hold`） | `kept` | 账号账单冻结 |
| `429`（`free_tier_rate_limit`、`plan_rate_limit`、`plan_concurrency`、`plan_weekly_limit` 等） | `kept` | 限流 / 并发 / 周额度；保留上游 `Retry-After` 与 `X-RateLimit-*` |
| `400`、`404`、`405`、`413`、`5xx` | 不标记 | 参数、模型不存在、请求体过大、上游不可用 / 超时 |

网关自身错误：缺少 Key → `401` + `x-magpie-sign-in: expired`；`baseURL` 配置错误 → `500 invalid_base_url`；无法连接上游 → `502 upstream_unreachable`（错误信息脱敏）。

## 5. 选项

通过 `magpie plugin options sybil '<json>'`、插件工厂第二参数或 `magpie.options` 传入：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `base_url` / `baseURL` | `https://api.hub.sybil.com/v1` | 推理 API 地址（仅 https 或本机回环 http）；账号 `metadata.baseURL` 优先 |
| `console_origin` / `consoleOrigin` | `https://sybil.com` | Hub 账号接口来源；账号 `metadata.consoleOrigin` 优先 |
| `browser_login_url` / `browserLoginUrl` | `{console_origin}/keys` | 浏览器登录页；必须是 https 或本机回环 http |
| `browser_path` / `browserPath` | 自动查找 | 指定 Chrome / Edge / Chromium / Brave 可执行文件 |
| `browser_poll_ms` / `browserPollMs` | `1000` | Cookie 轮询间隔（50–10000ms） |
| `browser_login_timeout_ms` / `browserLoginTimeoutMs` | `300000` | 浏览器登录等待超时（100–900000ms） |
| `timeout_ms` / `timeoutMs` | `20000` | 模型列表、Key 校验、额度请求超时（1000–120000ms） |
| `include_non_chat` / `includeNonChat` | `false` | 同时列出图像/视频/即将上线的模型 |
| `validate_key_on_login` / `validateKeyOnLogin` | `true` | 登录时用空请求体 `POST /v1/chat/completions` 零 token 校验 Key |

浏览器登录还可通过环境变量 `SYBIL_BROWSER_PATH`、`SYBIL_BROWSER`、`MAGPIE_BROWSER_PATH` 指定浏览器路径。

## 6. 测试与验证

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm run test:sybil
npm run check
```

`test/sybil/` 共 41 项：

- `plugin.test.mjs`（8 项）：9 个插件导出与 9 个 provider、包元数据、配置与内置目录、登录方式声明、API Key 本地校验与零 token 在线校验、选项归一化、loader 账号切换、无 Cookie 用量提示；
- `browser.test.mjs`（5 项）：浏览器登录前置 Key 校验、捕获 Cookie 并校验 `/api/account/me`、匿名 Cookie 超时清理、`browser_login_url`/`browser_path` 覆盖与取消、新登录取消旧登录；
- `models.test.mjs`（5 项）：热门模型归一化与免费标记、未知模型启发式能力与上下文、非对话过滤与去重、内置目录、`/models` 请求与认证/格式错误；
- `quota.test.mjs`（11 项）：Credits 换算与美元格式化、`/api/account/me` 与 subscription 解析、usage 解析（totals 与 rankings/series 回退）、窗口映射、套餐/免费/空数据、`fetchHubJson` 请求头与错误分类（含超时）、三个 Hub 接口包装、带 Cookie 的 usage、会话过期/部分失败/脱敏、未登录、自定义 consoleOrigin；
- `gateway.test.mjs`（8 项）：请求头清洗、`sybil/` 前缀剥离（含嵌套模型 id）、请求体映射、错误分类矩阵、响应透传与错误标记、URL 固定/鉴权/流式透传、401/402/缺失 Key/网络/配置错误、`metadata.baseURL` 切换；
- `integration.test.mjs`（3 项）：本地 HTTP 同时模拟推理 API 与 Hub 账号接口，端到端验证 API Key 登录、模型目录、普通/流式对话与 402/429/404/401 映射；浏览器登录捕获 Cookie 后读取套餐与用量；模型列表故障回退内置目录与 `fellBack` 标记。

真实接口只读探测（2026-12-27，无真实账号）：

- `GET https://api.hub.sybil.com/v1/models` 返回 110 个模型，插件归一化后保留 107 个对话模型，自动过滤 3 个图像/视频（`coming_soon`）模型；
- 用无效 Key 调用方式 1 登录，零 token 校验返回 `401`，插件拒绝保存并提示「Sybil API Key 无效、被禁用或已失效 [401]」。

## 7. 已知限制

- Sybil 的账号接口（`/api/account/me`、`/api/account/subscription`、`/api/platform/account/usage`）是 sybil.com Hub 的前端内部接口，不是公开承诺的 API，字段或路径可能随站点更新而变化；失败时会保留可用的窗口并显示脱敏错误。
- 新版 API Key 只在创建时完整显示一次，Hub 无法回读完整 Key，因此浏览器登录仍需先填写已有 API Key。
- 控制台会话 Cookie 过期后需重新执行方式 2 浏览器登录以刷新 `metadata.consoleCookie`；过期不会影响 API Key 继续推理。
- 模型列表只提供上下文长度、`unbilled` 等基础字段，名称与视觉/推理/工具能力部分来自内置目录与启发式推断，可能与 sybil.com 模型页的标签略有差异。
- Sybil 当前处于预览期：官方说明推理免费至 2027-01-01，2027-01-01 起按模型单价计费；插件尚未把各模型单价写入 `cost`（全 0），`unbilled` 模型标记为免费。
- 免费账号存在速率、并发与网络级限制（`free_tier_*`），429 保留上游 `Retry-After` 交由 Magpie 处理。
- 第三方非官方实现，与 Sybil 官方无关。

## 真机验证记录（2026-12-30）

- 本机仅有 API Key 账号（无浏览器 Cookie）：`usage` 返回提示「未保存 Sybil 控制台会话 Cookie…请重新登录并选择浏览器登录」；如需套餐额度与 Credits，请用浏览器登录重新捕获 `sybil.com` Cookie。
