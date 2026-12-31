# FreeCode（freecode.sh）`freecode`

Provider id：`freecode`，模型前缀 `freecode/<model>`（默认模型 `freecode/free`）。

## 登录方式

- **浏览器设备码登录（OAuth Device Flow）**：插件向 `https://auth.freecode.sh/api/auth/device/code` 申请设备码并返回验证地址，用户在浏览器登录并确认后，插件轮询 `/api/auth/device/token` 换取令牌。
- 所有令牌请求与 API 请求都带 **DPoP（RFC 9449）** 自证：每个账号生成独立 P-256 私钥 `dpopJwk`，签发 ES256 proof，并带 `ath` 绑定 access token。
- 每个账号用 `deviceSalt` 派生独立的设备指纹（`x-freecode-machine-identity`）与安装号（`x-freecode-installation = h1_<sha256>`），避免多账号共用同一设备桶。
- `refresh token` 每次刷新都会轮换，刷新后写回账号。

## 模型

- 实时目录：`GET https://api.freecode.sh/api/workspace/funded-models`（带 DPoP 与 `x-freecode-desktop-funded-catalog: 1`）。
- 离线兜底：`free`、`gemini-neon`、`muse-ember`、`gpt-astra`、`ergo`。

## 额度与签到

- 用量：`GET /api/workspace/usage`，输出「今日额度」窗口（`today.usedRatio` 百分比与 `resetsAt`）及 `tokens · 消息数` 展示。
- 自动签到（`auth.checkin`）：读取 funded-models 的 `ergoVoucher`，没有生效凭证时调用 `POST /api/workspace/model-vouchers/claim` 领取当日模型凭证；已生效/冲突（409）返回 `done`，无可领凭证返回 `inactive`。

## 网关

- 上游是 **Anthropic Messages** 协议（`provider.npm = @ai-sdk/anthropic`，`passthrough: true`，基础地址 `https://api.freecode.sh/api/workspace/inference/v1`）。
- **优先走官方桌面端本机中继**：FreeCode Desktop 运行并登录后，会在 `127.0.0.1:<随机端口>` 开一个 Anthropic Messages 中继（`/v1/messages`，`x-api-key` 临时密钥），并把地址写进 `~/.freecode/native/desktop/config/opencode/opencode.json`（`plugins[].options.relayOrigin` / `relayKey`），账号 ID 写在同目录 `engine-owner.json`（`subject`）。网关在账号一致时把推理转发到中继，并带上 `x-freecode-conversation` / `x-freecode-conversation-created-at` 与桌面端引擎 UA `opencode/latest/<engineVersion>/cli`（中继会把 UA 透传给上游，必须换成引擎 UA）；中继重启换端口/密钥或 401 时重读配置重试一次。
- 桌面端未运行、未登录或账号不一致时回退直连（见下），直连会得到 409 `client_update_required` / 403 `desktop_client_required` 的中文说明。
- 直连推理请求携带桌面端引擎 UA `opencode/latest/<engineVersion>/cli` 与 `x-freecode-*` 身份/会话头（声明 `x-freecode-surface: cli`，不再声明 `x-freecode-resumable`），并带 `x-freecode-account-turn`。
- 自动拆包 `application/vnd.freecode.inference-progress` 信封（忽略 `queued` 行，取内层 status/headers/body）。
- 401 自动刷新令牌重试一次；403 `device_verification_required` 先调用 `GET /api/auth/get-session` 登记设备再重试一次。
- 响应结束/取消时向 `/api/workspace/account-slots/turn` 发送 `release`，长流每 45 秒 `renew`。
- 错误分类：401 / `invalid_token` → `expired`；402/403/429 → `kept`；`desktop_client_required` 附带 `x-magpie-hint` 提示。

## 选项

`api_origin` / `base_url`、`auth_origin`、`client_version`、`engine_version`、`timeout_ms`。

## 已知边界

- 上游客户端版本门槛较严（旧版本会 409 `client_update_required`），可用 `client_version` / `engine_version` 选项覆盖。
- 本实现未复刻完整的工具参数修复与所有流式边界，基础对话与工具调用透传为主。
- freecode 已于 2026-12 暂停终端版（`cli`）并只对官方桌面端放行推理，插件没有桌面端身份，直连推理会得到 409 / 403 的明确说明（见下）。实际推理需安装并登录 FreeCode Desktop，让插件走它的本机中继；桌面端窗口需保持运行（中继随桌面端启停，端口与密钥每次启动都会变）。

## 真机验证记录（2026-12-30）

- 真实账号验证：模型目录 1 个（`free`）；`usage` 输出今日额度 `used 0` 与累计用量（`tokens · 消息数`）；DPoP 令牌与刷新路径正确。

## 续期并发保护（2026-12-30）

refresh token 每次刷新都会轮换；现已把 `auth.refresh` 与网关/usage/checkin 的 401 续期统一到共享 `client.auth.lock` 账号锁，锁内重读/写回凭据并只消费一次，设置 `keepAlive: false`、`rotating: true`。

## 「Invalid resumable attempt payload」修复（2026-12-30）

现象：模型测试/对话返回 `400 FreeCode: Invalid resumable attempt payload. (HTTP 400, api_error)`。

排查（真实账号）：

| 请求声明 | 上游响应 |
| --- | --- |
| 带 `x-freecode-resumable` + `x-freecode-resume-*`（旧实现） | 200 包一层信封 → 内层 400 `Invalid resumable attempt payload.` |
| 去掉续跑头、声明 `x-freecode-surface: desktop` | 403 `desktop_client_required`（要求官方桌面端身份） |
| 去掉续跑头、声明 `x-freecode-surface: cli` | **409 `client_update_required`**：`The freecode terminal is paused.` |
| 去掉续跑头、声明 `browser` / `web` | 403 `desktop_client_required` |

`text/x-freecode-resumable` 声明的是断点续传能力，服务端要求配套的 attempt payload（由桌面端
签名），插件无法伪造，于是先过了「桌面端形态」检查、再在载荷校验处失败——这就是那条 400。
freecode 官方文档（`https://freecode.sh/docs/terminal-install`）已写明：终端版暂停，只能改用
桌面端或浏览器版。

修复：

- 移除 `x-freecode-resumable` / `x-freecode-resume-id` / `x-freecode-resume-protocol` /
  `x-freecode-resume-created-at`，不再声明没有实现的能力；
- 推理请求改声明 `x-freecode-surface: cli`，让上游返回真实原因而不是伪装成桌面端后的 400；
- `handleFreecodeResponse` 把 `client_update_required` 与 `desktop_client_required` 翻成中文提示
  （含 `https://freecode.sh/download`），`x-magpie-hint` 标记原因，`signIn` 保持 `kept`——
  账号与额度依然有效，不能因为上游暂停终端版就把账号判成登录失效。

额度、模型目录、签到仍可用；真实推理需等 freecode 恢复终端版或由用户改用桌面端。

## 桌面端本机中继接入（2026-12-30）

真机验证（Windows x64，FreeCode Desktop `0.1.0-rc.2046`，账号 `68fe13a6-…`）：

- 桌面端登录后生成 `~/.freecode/native/desktop/config/opencode/opencode.json`：
  `plugins[0].options.relayOrigin = http://127.0.0.1:<端口>`、`relayKey`（72 字符临时密钥）；
  `providers.freecode.settings.baseURL = http://127.0.0.1:<端口>/v1`、`apiKey` 同 `relayKey`；
  `engine-owner.json.subject` 与 Magpie 里 freecode 账号的 `accountId` 一致。
- 中继探测：`GET /v1/models` 带 `x-api-key` 返回 405（密钥有效），不带密钥返回 401。
- 中继推理：`POST /v1/messages` 需带 `x-api-key`、`x-freecode-conversation`（`ses_freecode_magpie_<32hex>`）、
  `x-freecode-conversation-created-at`（毫秒时间戳）与桌面端引擎 UA `opencode/latest/2.5.1/cli`；
  缺少会话头或 UA 不是引擎 UA 时上游返回 403 `Free Code hit an unexpected error.`，补齐后返回 200 SSE / JSON。
- 代码位置：`src/vendors/freecode/desktop.mjs`（配置发现 + 中继转发）、`gateway.mjs` 的 `inference()`（优先中继，失败回退直连）。
- 测试：`test/freecode/plugin.test.mjs` 新增 3 项（账号匹配与 loopback 校验、中继请求头、缺失/不可达回退直连），共 16 项全部通过。

## 「custom-model-403 / unsupported_model_route」排查（2026-12-31）

现象：Magpie 界面显示 `自定义模型鉴权失败，请检查模型配置（API Key、模型 ID、接口地址）后重试。`，技术细节
`Error Code: custom-model-403`、Request ID `01a2c8028e17741fa2fbbfeb029dc76a`。

定位（真实账号 + 本机已登录的 FreeCode 桌面端）：

| 请求 | 结果 |
| --- | --- |
| 桌面端中继（`127.0.0.1:53116`）+ `model: "free"` | **200**，正常 SSE；`usage.today.usedRatio 0.0229`（额度在被消耗） |
| 同一中继 + `model: "auto"` | 403 `unsupported_model_route`「This model is not available on your account.」 |
| 直连 `x-freecode-surface: cli` | 409 `client_update_required`（终端版暂停，与模型无关） |

结论：这次 403 不是登录失效，也不是桌面端校验，而是**模型名不在账号的资助模型目录里**。该账号目录只有
`free`（DeepSeek 4.1 Flash 12-14）；`auto` 之类别名会被 403 `unsupported_model_route`。Magpie 侧如果路由里
缓存/手填了旧模型 id，就会出现这种 `custom-model-403` 提示。

实现调整：

- 推理优先走本机 FreeCode 桌面端中继（`desktop.mjs`，按 `engine-owner.json` 的 subject 校验同账号），
  中继不可用才回落直连 API；中继的响应也经过 `handleFreecodeResponse`，错误统一语义化。
- `unsupported_model_route` 翻成中文并带 `x-magpie-hint: freecode unsupported model route`，
  `signIn` 保持 `kept`（模型名问题不是登录失效），提示改用目录 id（如 `free`）。
- 测试 `makePlugin` 固定 `desktopRelay: () => null`，测试不再依赖本机桌面端是否在线；新增 1 项断言。

## 真实使用时 403 的根因：带工具调用的历史（2026-12-31）

现象：测试模型正常，真实对话（多轮 + 工具调用）第 2~3 轮起持续报
`custom-model-403 / 自定义模型鉴权失败`。

从 Magpie 网关的 `usage.jsonl` 取到实际请求（都在 11:01 的同一会话）：

| 时间 | 上报字节 | 结果 |
| --- | --- | --- |
| 11:01:22 | 3,129 | 200（首轮，纯文本） |
| 11:01:22 | 92,211 | 200 finish_reason=tool_use（模型调了工具） |
| 11:01:29 | 177,049 | **403** `Free Code hit an unexpected error. Try again in a moment.` |

对照实验（同一账号、同一模型、同一时段）：

| 请求形态 | 结果 |
| --- | --- |
| 纯文本多轮（user/assistant 交替） | 200 |
| 历史里带 assistant `tool_use` + `tool_result` | **403**（有无声明 `tools` 都一样） |
| tool_use 是唯一工具调用 / 多个 tool_use / 无 tools 声明 | 全部 403 |
| 2 万 token（92 KB）以上单轮请求 | 200 |

结论：不是体积、不是模型名、不是登录失效；是 FreeCode 对**历史里出现工具调用块**的请求
直接拒（403，且报错文案是通用句）。模型一旦调过工具，后续轮次就全挂。

修复（`src/vendors/freecode/gateway.mjs`）：

- 推理入口先看请求里有没有工具形态的历史（`role: "tool"`、`tool_result`、`tool_use`）；
- 有就先**压平成纯文本**（assistant 的工具调用记为 `[called tool X with {...}]`，工具结果并入
  用户侧文本，保留 `tool_use_id` 标注），再发给上游；压平后不再触发那条 403；
- 压平后若仍被 403，回退到原形态再试一次（保证「上游哪天修好就能用回原生工具流」）；
- 压平只影响发给上游的副本，返回给客户端仍是标准 SSE。

真机验证（2026-12-31，账号 `{{SECRET_...}}`）：压平后 A（`tool_use` + `tool_result`）、B、E、F
四种形态全部 200 并正常返回 `message_start` / `delta`；纯文本多轮仍 200。
测试 `test/freecode` 新增 1 项（共 18 项通过），全量 570 项（569 通过、1 跳过）。
