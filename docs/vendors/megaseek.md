# MegaSeek（多厂商插件包内的 `megaseek` 供应商）

把 **MegaSeek**（`megaseek.dev`）接入 Magpie / OpenCode 的供应商插件。本插件是 `opencode-llm-providers` 多厂商包中的 provider 之一（其余为 `dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`、`bailian`、`qwenwork`、`qwenwork-intl`），账号、模型、额度与网关彼此独立。

- Provider id：`megaseek`；模型前缀 `megaseek/<model>`（例如 `megaseek/deepseek-v4.1-flash`）
- 包名：`opencode-llm-providers`；显示名：**MegaSeek**
- 推理地址（OpenAI 兼容）：`https://api.megaseek.dev/v1`
- 模型：`deepseek-v4.1-flash`（200K 上下文、流式、tool calls、文本输入；限制与能力来自内置规格）
- 额度：免费档每天 1 亿 tokens（UTC 00:00 / 北京时间 08:00 重置）、10 RPM、3 并发；每个响应的 `x-quota-*` 头是唯一用量来源，插件写入本地账本
- 零第三方运行时依赖（Node.js ≥ 20）

## 1. 登录方式

只有一种：**MegaSeek API Key**。

| 输入 | 保存内容 | 位置 |
| --- | --- | --- |
| API Key（官网控制台显示为 `msk-…`，首页示例为 `ms-live-…`；不强制前缀） | `type: "api"` + `key`，`metadata: { loginMethod: "api-key" }` | Magpie `plugin-auth.json` 的 `megaseek` 账号 |

```powershell
magpie plugin login megaseek
```

- 登录时默认用 `GET {baseURL}/models` 加 `Authorization: Bearer <key>` 校验：只有明确的认证失败（HTTP 401/403，或 2xx/错误体中的 `invalid_api_key` / `unauthorized` 等认证码）才拒绝保存并提示「MegaSeek API Key 无效、被禁用或已失效」。
- 网络错误、超时、5xx、404 或格式异常**不会**阻塞保存有效 Key；可用选项 `validate_key_on_login: false` 完全关闭在线校验，只做本地校验。
- 本地校验拒绝空值、单行内容含空格/换行、长度超过 4096 字符；不校验前缀，避免官网更换 Key 格式后误拒。
- 不需要也不提供浏览器登录/OAuth。同一账号可重复用同一 Key 登录（覆盖原账号），多个 Key 会各自成为独立账号（与 Magpie 多账号轮换一致）；官方条款为一人一号，多账号绕过日额度会被封。

## 2. 模型列表（`provider.models`）

```text
GET {baseURL}/models
Authorization: Bearer <API Key>
```

响应为 OpenAI 风格列表（`{ data: [{ id, object, created, owned_by }] }`；兼容 `{ models: [...] }` 或顶层数组）。它**只给模型 id**，不含上下文/能力/余额信息，因此元数据来自内置目录：

| 字段 | 值 | 来源 |
| --- | --- | --- |
| `id` / `api.id` | `deepseek-v4.1-flash` | 公开目录（2026-12-22 实测唯一对话模型） |
| `name` | `DeepSeek V4.1 Flash` | 内置 |
| `limit.context` | `200000` | 公开目录 200K 上下文 |
| `limit.output` | `65536` | 公开目录未给输出上限，按同款模型的 64K 上限作为描述值 |
| `reasoning` | `false` | 官方文档未列出 reasoning 参数 |
| `tool_call` | `true` | 官方文档声明支持 tool calls |
| `attachment` / `modalities` | `false` / 文本 → 文本 | 公开目录仅文本输入 |
| `structured_output` | `false` | 未声明，不虚构 |
| `cost` | 全 0 | 按 token 计入每日额度，未换算成美元单价；`free` 不设置（会消耗额度池） |
| `api` | `{ id, url: baseURL, npm: "@ai-sdk/openai-compatible" }` | 按当前账号 base URL 生成 |

- 上游新增、内置目录未知的模型 id 会借用 `deepseek-v4.1-flash` 的规格（`name` 用 id），不会从列表消失。
- 非对话 id（`embedding`、`rerank`、`-tts`、`-asr`、`speech`、`audio`）默认过滤；`provider.models` 的调用暂不暴露 `includeNonChat` 开关（MegaSeek 当前仅提供对话模型）。
- `/models` 返回空列表时回退到内置 `deepseek-v4.1-flash`。
- 拉取失败时：401/403/认证错误会抛 `signIn: "expired"`；其它错误返回上次成功的列表（附带 `Symbol.for("magpie.fellBack")` 与 `magpie.fellBackWhy`），没有上次列表时用内置目录兜底。

## 3. 额度与本地账本

MegaSeek **没有用量查询接口**（`/v1/usage`、`/v1/quota`、`/v1/me` 均 404，`GET /v1/models` 不带配额响应头）。每日额度只出现在触达配额检查的聊天响应头里：

| 响应头 | 含义 |
| --- | --- |
| `x-quota-limit` | 当日上限（免费档 `100000000`） |
| `x-quota-used` | **本次请求之前**已用 tokens |
| `x-quota-remaining` | 剩余 tokens |
| `x-quota-reset` | 重置时刻，**Unix 秒**（例如 `1795910400`；兼容毫秒与 ISO 字符串） |

### 账本文件

- 默认路径：`~/.config/magpie/megaseek-usage.json`（`XDG_CONFIG_HOME` 生效时在其下的 `magpie/`）；可用环境变量 `MEGASEEK_USAGE_FILE` 或插件选项 `stateFile` 覆盖。
- 每个账号一条记录，键是 API Key 的 SHA-256 前 16 位十六进制（**不写入 Key 明文**），按 UTC 日滚动（`YYYY-MM-DD`）。
- 每条记录：`{ day, used, limit, resetsAt, updatedAt }`。
- 网关每收到一个响应就写入一次：
  1. 先按响应头 `x-quota-used` 写入快照（此时不含本次用量）；
  2. 再从响应克隆异步读取 `usage.total_tokens`（JSON 的 `usage` 或 SSE 最后一个 chunk），写入 `x-quota-used + usage.total_tokens`；
  3. 没有配额头时按 `本次 usage.total_tokens` 在当日已有值上累加；
  4. 并发请求的乱序快照不会让 `used` 倒退（`used = max(prev.used, candidate)`）；跨 UTC 日后旧记录在下次写入时清除。
- 写文件使用临时文件 + 原子重命名与 mkdir 锁；读写异常不会影响聊天请求本身（进程内 `seen` 作为兜底）。

### 探测（`seed_usage`）

响应头只有聊天请求才带，`GET /v1/models` 没有。为了让新 Key 立刻显示真实用量，`auth.usage` 在以下情况会发一条最小聊天请求获取官方快照：

```json
{
  "model": "deepseek-v4.1-flash",
  "messages": [{ "role": "user", "content": "hi" }],
  "max_tokens": 1,
  "stream": false
}
```

- 触发时机：当前 UTC 日账本里没有该账号记录时（新 Key，或每个新 UTC 日首次读取用量）；每个账号同一分钟最多一次尝试。
- 开销：`max_tokens: 1`，含 MegaSeek 自身提示词开销约几百 tokens，计入当日 1 亿额度。
- 关闭：插件开关 `seed_usage: false`（或高级选项 `seedUsage: false`）后不探测，用量卡片显示占位窗口，直到第一次真实聊天响应后才有数值。
- 占位窗口（未统计到任何用量时）**不带 `amount` / `used`**，仅展示每日 1 亿 tokens 与重置时刻说明，不参与路由（避免伪造 0% 把请求吸引到可能已耗尽的账号）。

### 展示与路由

- 窗口：`{ name: "今日 Tokens（UTC）", span: 86400, unit: "tokens", limit, amount, used, resetsAt }`；`used` 是百分比（`amount / limit * 100`）。
- 套餐名：`limit <= 100,000,000` 显示 `Free`；更高上限显示 `Raised allowance (N/day)`（API 不返回套餐名，只按上限推断）。
- 账本记录超过 `resetsAt` 视为过期，`readEntry` 返回 `null`，`usage` 回退占位窗口并在需要时重新探测。

## 4. 网关

`loader.fetch` 每次从 `getAuth()` 读取当前账号，账号切换立即生效：

- **URL 固定**：任意调用方地址（如 `https://evil.example/v1/chat/completions?trace=1`）都被重写到配置的 `baseURL`，只保留端点后缀与查询串；`metadata.baseURL` 优先于插件 `base_url` 选项，且必须通过 `https` 校验（本机回环 `http://` 允许；内嵌账号密码的 URL 拒绝）。
- **鉴权注入**：移除调用方的 `authorization` / `x-api-key` / `api-key` / `x-goog-api-key` / `proxy-authorization`，注入 `Authorization: Bearer <当前 Key>` 与 `User-Agent: magpie-megaseek/0.1.0`；保留调用方自定义 `User-Agent`。
- **请求体最小映射**：去掉模型前缀 `megaseek/`；`developer` 角色转 `system`；`max_completion_tokens` 转 `max_tokens`（已有 `max_tokens` 不覆盖）。其余字段（`tools`、`tool_choice`、`stream`、`stream_options`、`response_format` 等）原样透传。
- **流式**：`text/event-stream` 响应原样透传，不缓冲；SSE 用法从克隆流读取，不阻挡客户端。
- **错误分类**（状态码 + OpenAI 风格错误体）：401 / 认证码 / 认证文案 → `X-Magpie-Sign-In: expired`；402 / 403（非认证）/ 429 → `kept`；400 / 404 / 5xx 不标记。
- **429 两种含义**：
  - `insufficient_quota`（当日额度用尽）：MegaSeek 不带 `Retry-After`，插件按 `x-quota-reset` 与当前时间换算后补齐 `Retry-After`，让 Magpie 歇到 UTC 重置并轮换下一个账号；
  - `rate_limit_error`（10 RPM / 3 并发）：保留服务端已有短 `Retry-After`，不按日重置误伤可用账号。
- **网络错误**：返回 502 `upstream_unreachable`（错误信息脱敏，不包含 API Key）；调用方取消保留 `AbortError` 抛出。

## 5. 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `base_url` / `baseURL` | `https://api.megaseek.dev/v1` | 端点覆盖；账号 `metadata.baseURL` 优先 |
| `timeout_ms` / `timeoutMs` | `20000` | 登录校验/模型列表/探测请求超时，范围 1000–120000 |
| `seed_usage` / `seedUsage` | `true` | 新 Key 与新 UTC 日首次 `usage` 时发一条 `max_tokens: 1` 探测取配额快照；`false` 关闭 |
| `validate_key_on_login` / `validateKeyOnLogin` | `true` | 登录时用 `GET /v1/models` 校验 Key；`false` 仅本地校验 |
| `stateFile`（高级/测试） | 无 | 覆盖本地账本路径；同 `MEGASEEK_USAGE_FILE` 环境变量 |

`seed_usage` 同时写入 `package.json#magpie.options` 默认值（`true`），因此会出现在 Magpie 的 Plugin options 开关中；`base_url` / `timeout_ms` 等为高级选项，不在开关列表内。

## 6. 测试

`test/megaseek/` 共 38 项，`npm run test:megaseek`：

| 文件 | 项数 | 覆盖 |
| --- | --- | --- |
| `plugin.test.mjs` | 10 | 六 provider 导出、包元数据、config、auth 方法/并发/开关、Key 校验与 401/网络失败策略、选项归一化、loader 切换账号、usage 探测/占位/未登录 |
| `models.test.mjs` | 7 | 已知模型映射、未知模型借用规格、非对话过滤与去重、内置目录、`/models` 拉取与错误分类、空列表回退 |
| `quota.test.mjs` | 9 | `resetInstant`（Unix 秒/毫秒/ISO/过期回退）、`quotaWindow` 完整与部分头、`windowFromEntry`/`planOf`/占位窗口、`ledgerPath`、账本累加/不乱序倒退/无头本地累加/跨日清零/过期、Key 哈希落盘、`usageOfResponse`（JSON/SSE） |
| `gateway.test.mjs` | 10 | 请求头清洗与 Bearer 注入、前缀与请求体映射、登录态分类、错误响应保真、URL 固定/流式透传、配额头与 usage 写入账本、429 两种语义、认证/配置/网络/取消失败与脱敏、账号切换 |
| `integration.test.mjs` | 2 | 本地 HTTP 模拟 MegaSeek：登录校验、模型目录、流式对话、配额头+流式 usage 入账、`usage` 读取、429 `insufficient_quota` 的 `Retry-After`、401 模型列表抛 `signIn`；新 Key 一次 `max_tokens=1` 探测且不重复 |

全部测试不访问真实 MegaSeek 接口。另在隔离 Magpie 沙箱用一个本地模拟 MegaSeek 服务验证 `magpie plugin list --json`、`magpie plugin login megaseek`、`magpie quota megaseek --json`、`magpie provider models megaseek`、`magpie provider test megaseek deepseek-v4.1-flash`。

## 7. 已知限制

- 只有 API Key 登录，没有浏览器登录/OAuth；浏览器登录表格里不出现。
- 没有远程用量接口：额度依赖本地账本与响应头；换机器、清空 `~/.config/magpie/megaseek-usage.json` 或重装 Magpie 会丢失当日已用计数，直到下一次聊天响应的 `x-quota-used` 快照纠偏。
- `GET /v1/models` 只返回 id；模型上下文/输出上限/能力来自内置规格，上游变更需更新插件。
- 不声明 reasoning 能力，不转发 `reasoning` 相关字段。
- `x-quota-used` 统计口径以服务端为准；不同请求并发时账本是「不倒退」的近似，极端乱序可能短暂高估。
- 免费档 10 RPM / 3 并发，超过会收到 429 `rate_limit_error`；免费服务可能调整或停止；官方条款限制一人一号，多账号绕额度会被封。
- 多账号轮换是 Magpie 通用能力，是否多开账号由其条款约束，插件不鼓励也不规避。

## 8. 公开资料核对记录

- 官方站点：`https://megaseek.dev/`，控制台：`https://megaseek.dev/dashboard`；API Base：`https://api.megaseek.dev/v1`。
- 公开目录（2026-12-22 核对）：免费档每天 1 亿 tokens（UTC 00:00 重置）、10 RPM、3 并发；模型 `deepseek-v4.1-flash`，200K 上下文；文档未提供输出上限与 reasoning 参数。
- 无用量查询端点；`x-quota-limit` / `x-quota-used` / `x-quota-remaining` / `x-quota-reset` 只在触达配额检查的聊天响应上出现，`GET /v1/models` 不带这些头；`x-quota-reset` 为 Unix 秒，`x-quota-used` 不含当前请求自身用量。
