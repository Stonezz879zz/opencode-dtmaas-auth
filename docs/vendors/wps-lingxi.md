# WPS 灵犀 `wps-lingxi`

Provider id：`wps-lingxi`，模型前缀 `wps-lingxi/<model>`，例如 `wps-lingxi/deepseek-v4.1-flash`。

## 登录方式

| 方式 | 说明 |
| --- | --- |
| 浏览器登录（打开 WPS 登录页） | 拉起系统 Chromium 打开 `https://lingxi.wps.cn/`，通过 CDP 捕获 `wps_sid` Cookie，并用 `account/profile` 校验（`lingxi.kdocs.cn` 作为备选域名） |
| 粘贴 Cookie 登录（wps_sid） | 粘贴 `wps_sid` 值或整段 Cookie；提交时先调用 `account/profile` 校验，失效会被拒绝 |

凭据只保留 `wps_sid`、`uid` 与 `copilot_server_branch`（灰度区域），账号按 `uid` 区分（无 `uid` 时取 `wps_sid` 后 8 位），显示名 `wps-<uid>`。

## 模型

- 登录后读取 `GET /api/aioffice/v1/sessions/plans` 的 `data.models`（过滤 `auto`、`plan_pro`、`plan_max`），带倍率 `rate`、上下文/输出上限和推理档位 `variants`（`low`/`medium`/`high`/`max`）。
- 未登录时使用内置 11 个模型快照（DeepSeek V4.1 Flash、DeepSeek V4 Flash/Pro、Kimi-K3、GLM-5.3/Flash、Qwen3.8 Max/Flash、MiniMax-M3、Doubao-Seed-2.1 Pro、MiMo-V2.6 Pro）。

## 额度

- `GET /api/public/v1/credits/balance`：`total_balance` 为剩余智点，`bonus_summary.total_value/total_consumed` 计算已用比例。
- 输出「智点」窗口（`used`/`remaining`/`amount`/`limit`/`display`，单位 `智点`）与「临时积分」窗口（15 天内到期的赠送批次，带到期日 `resetsAt`）；`balance` 为 `N 智点`，`until` 为最早到期时间。
- 显示名取 `account/profile` 的 `name`。

## 自动签到

- `GET /api/public/v1/tasks` → 找到 `daily_check_in`：已领返回 `done`；未领则 `POST /tasks/daily_check_in/claim?date=…`，用领取前/后余额差作为奖励（`claimed` + `credit`）。
- 上游已标记 `claimable` 的一次性任务自动领取并累加奖励。
- 仅做任务中心领取，不伪造「专家模式 / 客户端 / 群聊」等需要真实客户端行为的一次性任务。

## 网关

- OpenAI Chat Completions → 灵犀官方三步：`POST /api/aioffice/v1/cowork/sessions` 建会话 → `POST /api/public/v1/credits/runs` 领 run → `POST /api/public/v1/agent-runtime/chat/completions` 对话。
- 请求头与客户端一致：`X-Client-Type: lingxi_claw`、`X-Client-Lang: zh-CN`、`X-Cc-Agent-Type: lingxi_claw`、`X-Cc-Region`（存在灰度 Cookie 时）、`X-Cc-Session-ID`、`X-Cc-Run-ID`、`X-Request-Id`。
- 上游帧 `data:{code, usage, choices:[{text, reasoning_content, tool_calls, finish_reason}]}` 转成标准 OpenAI SSE（`delta.content` / `reasoning_content` / `tool_calls`、usage 帧、`[DONE]`）；`stream:false` 时折叠为单个 `chat.completion`。
- 会话/run 按「账号 × 模型」缓存 1 小时；上游报会话不存在时重建一次。
- 错误：审核拦截 `AuditFailed` → 400；参数/模型错误 → 404；仅明确鉴权失败 → 401。

## 已知边界

- 没有实现 `cowork_web` WebSocket 回退平面与提示词按字节裁剪（仅保留基本历史压缩占位）。
- 上游如果对部分账号的 agent-runtime 返回 403 PermissionDenied，需要后续补回退。
- Cookie 约一年有效，过期后需要重新登录。

## 真机验证记录（2026-12-30）

- 真实账号验证：模型目录 15 个；`usage` 输出用户「沉寂」、`1,004 智点` 余额、`智点` 窗口（`1,004 / 1,300`）与有效期 `2027-01-28T08:28:40.000Z`。

## 模型元数据补充（2026-12-30）

`modelOf()` 之前只在 `capabilities` 里给出 `reasoning/attachment`，缺少顶层 `reasoning/attachment/modalities/reasoning_options` 与默认思考档位；已补齐，`variants` 由 `reasoning_efforts` 推导（真机 15 个模型）。
