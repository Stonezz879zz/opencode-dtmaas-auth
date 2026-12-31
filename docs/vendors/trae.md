# Trae（trace）`trae-cn` / `trae-global`

用户提到的 **trace** 即字节跳动 Trae（`trae.cn` / `trae.ai`），本项目提供两个独立 provider：

| Provider id | 站点 | 授权页 | 模型接口 |
| --- | --- | --- | --- |
| `trae-cn` | Trae CN（trae.cn） | `https://www.trae.cn/authorization` | `https://trae-api-cn.mchost.guru` |
| `trae-global` | Trae Global（trae.ai） | `https://www.trae.ai/authorization` | `https://coresg-normal.trae.ai`（US 区域 `coreva-normal.trae.ai`） |

模型前缀分别为 `trae-cn/<model>`、`trae-global/<model>`。

> **v0.10.0 已解决「Trae 拒绝非客户端登录 / 非客户端平台访问」**：Trae CN 主对话迁移到官方 3.4.44 使用的加密通道 `POST /api/agent/v5/generate`，`4011 access_rejected [U002]` 不再被当成账号不可用。原因、实现与真机验证见文末「Trae CN v5 主对话迁移（2026-12-30）」。

## 登录方式

1. **浏览器登录（官方授权页）**：插件在本机 `127.0.0.1` 启动一次性回调服务，返回官方授权页地址（带 `client_id`、`device_id`/`machine_id`、`auth_callback_url` 等参数）。浏览器登录授权后回调带回 `userJwt`（Cloud-IDE-JWT + refresh token）与 `userInfo`；插件在 Trae CN 上会立即用设备绑定的 `/trae/api/v3/oauth/ExchangeToken` 换取绑定该设备的 JWT。
2. **粘贴令牌**：直接粘贴 Cloud-IDE-JWT 与 refresh token（可填 uid），按同样的换取流程建立账号记录。

续期：Trae CN 优先走设备绑定续期（P-256 设备密钥 + DeviceProof 签名，依次尝试 SOLO_PC / IDE_PC），失败再回落通用 `/cloudide/api/v3/trae/oauth/ExchangeToken`；Trae Global 直接走通用接口。refresh token 失效会标记 `signIn: expired`。

## 解决「被服务端拒绝非客户端平台访问」（4011 `access_rejected`）

Trae 服务端会按客户端形态识别官方桌面客户端，非官方客户端请求普遍被回 `4011 access_rejected`（被当作非客户端平台访问）。本插件做了以下处理：

- **模拟官方客户端请求头**：`Authorization: Cloud-IDE-JWT …`、`X-Cloudide-Token`、`x-ide-token`、`x-uid`、`x-app-id`、`x-app-version`/`x-app-version-code`、`x-ide-version`/`x-ide-version-code`、`x-device-*` 等，与 Trae 客户端一致。
- **设备形态匹配**：Trae CN 使用 15 位数字设备号 + 64 位十六进制机器码；Trae Global 使用 19 位数字设备号 + 32 位十六进制机器码。旧账号的 16/32 形态会派生为 15/64 后再发请求（保持稳定、可复现）；登录时保存的稳定设备会一直复用。
- **会话字段**：请求体带 `function`、`model`/`config_name`、`messages`、`session_id`、`conversation_id`、`request_id`，`tools` 按上游要求以 JSON 字符串形式发送 `parameters`。
- **失败语义**：`4011 access_rejected` 立即映射为 HTTP 429（`Retry-After: 1800`），错误信息明确说明「Trae 拒绝了非官方客户端请求，已模拟官方客户端请求头与设备指纹；如仍被拒通常是上游对账号/IP 的风控，重登或换账号通常无效」，让 Magpie 暂停该账号并切换其他 provider，而不是当作普通限流反复重试。
- 说明：上游从 2026-12 起对部分账号即使模拟官方客户端也返回 4011（`access_rejected [U002]`），社区方案是在 4011 时改用 v5 加密封装接口或 agent 任务接口；本实现未复刻 v5 加密封装，遇到该风控时按上述 429 语义降级处理。

## 模型

- 实时目录：`POST /api/ide/v1/batch_get_detail_param`（一次获取全部 chat 函数的模型列表），过滤隐藏项、自定义模型和非 `chat_completion` 用途条目。
- 离线兜底：Trae CN 含 `deepseek-v4.1-flash`、`glm-5.2`、`kimi-k2.6`、`qwen-3.7-plus`、`DeepSeek-V4-Pro/Flash`、`glm-5`；Trae Global 含 `gemini-3-flash`、`kimi-k2.5`、`deepseek-v4.1-flash`、`glm-5.2`。

## 额度

- Trae CN：`POST /trae/api/v2/pay/ide_user_ent_usage`，汇总各权益包 `credits_limit` 与 `credits_amount`，输出 `Credits` 窗口（`amount`/`limit`/`used`/`resetsAt`，免费额度包带 `free: true`，`-1` 表示不限量）。
- Trae Global：`POST /trae/api/v1/pay/user_current_entitlement_list`，输出 `Dollar Usage` 窗口（美元额度）。

## 自动签到

- Trae CN 支持每日签到：`POST /trae/api/v2/ug/checkin_credits/status`（`{req_source:1}`）→ 未签时 `POST /trae/api/v2/ug/checkin_credits/claim` → 再查状态确认到账。
- 使用 15 位设备号与 Electron 客户端 UA；`9095`（今日已签到/该设备已签）与 `9074`（设备未被接受）返回 `ineligible`；已签返回 `done`，到账返回 `claimed`（带 `credit`）。
- Trae Global 没有签到页面，返回 `inactive`。

## 网关

- OpenAI 兼容请求转 `POST {apiHost}/api/agent/v3/llm_utils_chat`：角色 `developer`→`system`，内容转为 `[{type:"text",text}]`，工具调用/文本流按 Trae 事件（`output` / `token_usage` / `done` / `error` 等）解析后输出 OpenAI SSE 或折叠为 `chat.completion`。
- 函数选择：默认 `chat_v3`，遇到 `4001/4023/1005` 自动尝试其它 chat 函数并记住成功项。
- 错误映射：`401`/`1001`（及 Global 的 `20101`）→ 401 `expired`；`4008/1005/4011` → 429（`kept`，`Retry-After: 1800`）；其它保留上游状态与消息。

## 已知边界

- Trae CN 已改为 v5 加密封装（`/api/agent/v5/generate`），旧入口 `llm_utils_chat` 只作为 v5 缺失（404）时的回落；agent 任务接口、企业席位控制台与从客户端导入账号仍未实现。
- 工具调用的正文解析与修复未完整复刻；Trae 的流式事件以文本/推理/用量为主。
- 设备续期原型为参考社区协议精简实现，真实账号全流程需在真机进一步验证。

## 真机验证记录（2026-12-30）

- 真实账号（`trae-cn#hux8a1`）验证：模型目录 37 个（原始目录 52 个，个人/中转模型已过滤）；`usage` 输出 `Free` 与 `Credits` 窗口（`2937.82 / 3150`，`resetsAt: 2027-01-25T16:00:02.000Z`）。

## 模型目录与续期修复（2026-12-30）

- 实时模型配置里的 `context_window_tokens.max/dev`、`display_config.model_capability`（reasoning_model/chat_model）、`display_config.multimodal`、`model_detail_list[0].max_tokens` 之前未被解析，所有 Trae 模型都落到 128000/32000 默认值；现已映射真实上下文、输出上限、视觉与推理能力（`chat_model` 不再强制带 low/high/max 思考档位）。
- 网关此前调用 `freshAuth` 续期后不持久化新令牌，每次请求都重复消耗旧 refresh token；现统一走带账号锁的 `refreshAuth`，在锁内重读/写回凭据，usage/checkin/models 同样走该路径，并设置 `keepAlive: false`、`rotating: true`。

## Trae CN v5 主对话迁移（2026-12-30）

现象：模型目录、`usage`（余额 `212.18 / 3150`）、签到全部正常，但对话稳定失败：
`403 {"code":4011,"message":"access_rejected [U002]"}`，界面显示为 429「拒绝了非官方客户端的请求」。

排查（六个真实账号、同一出口 IP）：

| 试探 | 结果 |
| --- | --- |
| 六套请求头（含官方 harness/aha 全套、`X-Helios`/`X-Medusa`、masticate 密封体） | 全部 403 `[U002]` |
| 换六个账号（uid 各不相同） | 全部 403 `[U002]` |
| 换登记过的本机客户端设备号 / 新设备号 | 仍 403 `[U002]` |
| 无效令牌 | 401 `code 1001`（说明令牌本身有效） |
| `/api/ide/v1/batch_get_detail_param`（同一 token/头） | 200（说明身份头没问题） |
| `POST /api/agent/v5/generate`，`agent_type` 沿用模板的 `solo_agent` | 403 `[U002]` |
| 同上，`agent_type` 改成 `chat_v3` 或 `solo_work_lite` | **200 + SSE**，正文/推理/工具调用全部正常 |
| 明文 JSON 打 v5 | 400 `{"code":4001,"message":"invalid request"}`（v5 只收密封体） |
| 伪造密封体 | 400 `{"error":"crypto decrypt failed"}`（内置 BASE_KEY 正确） |

结论：`[U002]` 不是账号风控，也不是令牌失效，而是 **agent 通道权限**。官方模板里的
`solo_agent` 属于 SOLO/Agent 席位，普通账号无权使用；同一账号在 `chat_v3`（纯文本）
与 `solo_work_lite`（允许工具）上完全正常。同时 Trae CN 3.4.44 起主对话已迁到
`POST /api/agent/v5/generate`，请求体为 masticate 风格 AES-256-GCM 密封体。

实现（`src/vendors/trae/v5.mjs` + `v5-template.mjs`）：

- 密封：`key = BASE_KEY`（前 8 字节与随机 salt 异或）、`aad = unix 秒`，输出
  `base64(nonce ‖ ct ‖ tag)`；`x-request-pin` = salt hex，`x-requested-at` = 秒。
- 请求头：`x-harness: 1`、`x-bridge-transport: aha`、`package-type: stable_cn`、
  `app-version/x-ide-version` 3.4.44、`x-ide-version-code` 20261222、`User-Agent: TraeClient/TTNet`、
  动态 trace（`x-custom-trace-id` / `traceparent` / `x-flow-traceparent` / `x-request-id`）。
- 通道选择：有工具 → `solo_work_lite`，纯文本 → `chat_v3`；`4011/4023/1005/5900000`
  换另一个通道重试；两个通道都拒、或 v5 端点不存在（404）才回落 `llm_utils_chat`。
- 事件：`reasoning_delta` / `output_text_delta` / `tool_call_delta(+tool_call_done)` /
  `token_usage` / `request_completion`，沿用旧入口的部件格式，流式与折叠响应共用同一套输出。
- 选项：`v5: false` 可强制回旧入口（测试与兼容开关）。
- 错误语义：真被拒时报 429（`4011`、`kept`）并说明「v5 chat_v3 与 solo_work_lite、旧入口
  均被拒，模型目录/用量/签到仍正常，是对话通道授权而非登录失效」。

真机验证（2026-12-30，账号 `trae-cn#8ygzfg`、`trae-cn#mxk6ok`）：

- 文本：`200 text/event-stream`，推理 + 正文完整；`stream=false` 折叠为 `chat.completion` 并带 `usage`。
- 工具：`read` 工具被正确调用（`finish_reason: tool_calls`），把 `tool` 结果回填后第二轮给出基于结果的回答。
- 模型抽查：`deepseek-v4.1-flash`、`glm-5.2`、`kimi-k3`、`qwen3.8-flash`、
  `doubao-seed-2.2-turbo`、`minimax-m3` 均 200；模型名大小写必须与目录一致（`config_name` 敏感）。

测试：`test/trae/trae.test.mjs` 新增 6 项（密封体往返、请求体通道/工具、事件解析、
v5 优先与请求头、U002 换通道、404 回落），共 22 项通过。
