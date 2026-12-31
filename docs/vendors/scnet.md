# 超算互联网 SCNet `scnet`

Provider id：`scnet`，模型前缀 `scnet/<model>`，例如 `scnet/SCNet-Max`。

## 登录方式

| 方式 | 说明 | 续期 |
| --- | --- | --- |
| 手机号 + 短信验证码 | `sendDesktopClientPhoneCode.action` → `loginDesktopClientByPhoneCode.action` | 仅会话滑动，过期需重新发码 |
| 账号 + 密码 | `loginDesktopClient.action`（RSA PKCS#1 公钥加密密码，保存密文） | 可静默重登 |
| 网页 Cookie 登录 | 粘贴控制台请求头 Cookie（`Token` 或 `jsessionid`） | 会话滑动 / 桌面令牌换票 |
| 浏览器登录（自动捕获 Cookie） | 拉起系统 Chromium 打开 `https://www.scnet.cn/ui/console/index.html`，CDP 捕获 Cookie 后自动校验并换 Key | 同上 |
| 模型服务 API Key | 直接粘贴 `sk-…` | 长期 Key，不显示额度与福利 |

网页会话登录成功后会用 `/acx/llm/api-key/createActivityApiKey` 换取活动 API Key（`sk-…`），推理只使用这把 Key；新账号提示「模型服务尚未开通」时会先调用开通接口再重试。

静默续期链：`current-user-info` 滑动 → `desktopToken` 换票 → 保存的密码密文重登；续期后再换取新的活动 API Key。

## 模型

- 实时目录：`GET https://api.scnet.cn/api/llm/v1/models`，与内置 30 个模型元数据合并（未知模型只给最小条目，不编造上下文/工具能力）。
- 免费标记：内置 `SCNet-Max`，或额度统计中该模型有生效且余额 > 0 的免费额度包。
- 离线兜底：内置 30 个模型（含 SCNet-Max、GLM-5.4、DeepSeek-V4.1-Flash、Qwen4-Max、Kimi-K3.1-Pro、MiniMax-M4 等）。

## 额度

- 数据源：`/acx/charge/account/llmapi/resource/list/statistics`（需要网页会话 Cookie；accountId 依次从账号状态、用户组、集群用户读取）。
- 输出：一条 `aside` 合计窗口「免费额度合计」，以及每个模型一条「<模型> 免费额度」窗口（`amount` 剩余、`limit` 总量、`used` 百分比、`runsOutAt` 最早到期）。纯 API Key 账号只提示看不到明细。

## 自动签到（每日福利）

- 活动列表 `published/list`（`clientActivity`，按「每日」「Token」语义筛选）→ `redeem-status` 查是否已领 → `claim-and-redeem` → 再次 `redeem-status` 确认到账。
- 固定券：`2kFHnfgb`（需要 BIOS 序列号的 AES-128-ECB `couponCode`，通过 `serial` 选项提供；未配置则跳过）与 `4BORvkfC`（无需序列号）；平台返回 1001 视为已领/不可领，不算失败。
- 同一账号同一北京自然日 30 分钟内不重复请求。

## 网关

- OpenAI 兼容 Chat Completions 透传，URL 固定到 `https://api.scnet.cn/api/llm/v1`，Bearer 活动 Key 注入，`scnet/` 前缀剥离，`max_completion_tokens`→`max_tokens`，`reasoning_effort: "off"`→`"none"`。
- 任何模型的 402 / 配额类错误统一映射为 429 `insufficient_quota`（`code: SCNET_FREE_CREDIT_EMPTY`，`x-magpie-sign-in: kept`），便于多账号故障切换。
- 401 / 1015 → `x-magpie-sign-in: expired`；其余保留上游状态与原文。

## 已知边界

- 未实现「从本机 SCNet 客户端导入」第五种登录（`%APPDATA%\scnet-client\config.json`）。
- 平台接口属于站点内部接口，改版可能需要跟随调整。
- 额度是平台已发放的免费额度包统计，不是实时 token 余额。

## 真机验证记录（2026-12-30）

- 真实账号验证：模型目录 32 个；`usage` 输出 `SCNet` 与「免费额度合计 / SCNet-Max / GLM-5.3-Flash 免费额度」三个窗口（`tokens` 计数和 `runsOutAt` 正常）。

## 账号池稳定性与模型目录修复（2026-12-30）

- 模型：`/api/llm/v1/models` 会返回 `Qwen3-Embedding-8B` 等非对话模型；新增 `isChatModelId()` 过滤 embedding/image/video/audio/ocr 等条目（真机 32 → 31）。
- 过期时间：平台返回的 JWT `exp` 是毫秒时间戳，原 `expiryOf()` 按秒再乘 1000 导致 `expires` 落到公元 58965 年、Magpie 永远不会主动续期；现同时兼容毫秒与秒。
- 401 语义：上游在请求头缺失/格式错误时返回 HTTP 401 + `Authorization格式错误`；网关不再把它标成 `expired`，且带网页会话的账号单次 401 统一返回 `x-magpie-sign-in: kept`（由 usage/checkin 续期并判断是否真正过期），纯 API Key 账号仍标 `expired`，避免瞬时 401 触发整池下线。
- 续期：所有续期（`auth.refresh`、usage/checkin 的 `renewCookies`）走共享 `renewal.mjs` 的 `client.auth.lock` 账号锁，锁内重读最新凭据并只消费一次续期，避免多宿主并发创建活动 API Key 互相失效；同时设置 `keepAlive: false`、`rotating: true`。
