# WorkBuddy `workbuddy` / `workbuddy-ai`

| Provider id | 站点 | API |
| --- | --- | --- |
| `workbuddy` | 国内版（CodeBuddy 套餐） | `https://copilot.tencent.com/v2` |
| `workbuddy-ai` | 国际版 | `https://www.workbuddy.ai/v2` |

## 登录

1. **API Key**：在各自 `profile/keys` 创建；请求带 `X-API-Key` 与 `Authorization: Bearer`，uid 为 `anonymous_<Key 后 8 位>`。API Key 账号无积分接口。
2. **粘贴令牌**：`access token`（可带 refresh token 与 UID），用 `/v2/billing/meter/get-user-resource-summary` 校验；refresh 走 `/v2/plugin/auth/token/refresh`（`X-Refresh-Token`、`X-Auth-Refresh-Source: plugin`、`X-Domain`）。

## 模型

`GET /v3/config`（登录后，按 API Key / 令牌请求头），解析模型列表，离线兜底 5/3 个模型（DeepSeek V4.1 Flash、GLM-5.3、Kimi K2.5、MiniMax M3、Hunyuan T1）。非 `ck_`/`pt_` 前缀的 Key 只保留内置列表。

## 额度

`POST /v2/billing/meter/get-user-resource-summary`（官方 CLI 头 `WorkBuddy/<ver> WorkBuddy/<ver> CLI/<ver>`）：解析 `CreditGroups` 的 `plan_base`（Credits）与其他（Extra credits），合并为 Total credits 并可分设 `aside`；无总量但有 `CycleRemainCapacity` 的包汇总为 `Prepaid credits` 钱包行。

## 自动签到

`POST /v2/billing/meter/checkin-activity-status` 判断活动状态与今日是否已签；未签则 `POST /v2/billing/meter/daily-checkin`，返回 `claimed`（带积分/连签）或 `done`；1001→done、1002→ineligible、1003→inactive；API Key 账号返回 `ineligible`。

## 网关

`POST <endpoint>/v2/chat/completions`，带 CLI 头（`X-Domain`、`X-Product: SaaS`、`X-Agent-Intent: craft`、`X-Agent-Purpose: conversation`、`X-Agent-Type: main`、`X-Agent-Runtime: local-agent`、`X-Private-Data: true`、`X-Stainless-*`、`WorkBuddy/... CLI/...` UA），`system/user` 字符串内容转为 `[{type:"text",text}]` 内容块；401 `expired`、403/429 `kept`。

## 已知边界

- 未实现浏览器登录（`/v2/plugin/auth/state` 轮询）、桌面客户端 `auth.json` 导入、企业/SSO 账号与语音接口。
- 仅支持流式/非流式基础 Chat Completions，工具调用与内容投递未完整复刻。

## 真机验证记录（2026-12-30）

- 以真实账号（`workbuddy#vq88lt`）验证：`usage` 读出「体验版」与 `Credits / Extra credits / Total credits` 三窗口；`checkin` 返回 `done`（今日已签，100 积分）。其余 5 个本机账号的 refresh token 已被服务端吊销（`code 12153 refresh token revoked`），`usage` 返回 `WorkBuddy 积分读取失败` 且 `signIn` 保持 `kept`（解码后的 JSON 401 与 HTML 网关 401 都不再把账号直接标成过期）；重新粘贴令牌即可恢复。
- 修复三个真机问题：① `refreshToken` 响应只有 `expiresIn / refreshExpiresIn` 秒数，原来解析不出有效期导致每次请求前都触发刷新（现同时支持秒数与毫秒时间戳，返回值写入 `refreshExpiresAt`）；② 粘贴令牌登录的 `metadata` 不写 `domain`，刷新请求的 `X-Domain` 会退回 `site.domain`，现在按令牌 `iss` 推导并持久化；③ `daily-checkin` 已签到返回 `code 10001`（不是 1001），统一按 `done` 处理。
- 登录校验路径从 `/v2/billing/meter/...`（404）改为 `/billing/meter/get-user-resource-summary`。


## 账号池全部下线问题复盘（2026-12-30）

现象：界面中 Stone（体验版，仍显示额度）之外的 5 个 WorkBuddy 账号全部显示「已退出登录 — 请在供应商中此账号上选择重新登录」。

根因：
1. WorkBuddy 的 refresh token 为一次性轮换（OIDC），同一账号只允许一个持有者使用。Magpie 对声明 `auth.refresh` 的插件默认开启后台保活（`keepAlive` 缺省为真），到期前由网关逐账号自动续期；多个 Magpie 宿主同时续期，或第三方工具（官方客户端）同时持有同一 refresh token 时，先到的使旧令牌失效，后到的收到 `12153 refresh token revoked`。`signIn: "expired"` 的错误会让 Magpie 把账号标记为需重新登录，脚本清理后即表现为「账号池全部下线」。
2. 旧实现的 `auth.refresh` / `usage` / `checkin` 各自直接调用 `/v2/plugin/auth/token/refresh`，没有在 `auth.lock` 的账号级锁内进行，也没有在锁内重读最新凭据，两个并发调用会拿同一个 refresh token 各消费一次。
3. 旧实现在线 `expires` / `refreshExpiresAt` 解析错误时（早期版本 `expiresIn` 秒数未转换），会反复触发续期，放大了上述问题。

修复：
- `auth.keepAlive: false`：关闭 Magpie 后台保活，只在令牌真正过期或收到 401 时续期；`auth.rotating: true`：告知 Magpie 该 provider 的 refresh token 一次性，避免同步到其他设备重复消费。
- 所有续期（`auth.refresh`、`usage`/`checkin` 的 401 兜底）统一走 `withAccountLock`：优先使用 Magpie 的 `client.auth.lock`（跨进程账号级锁，回调收到最新存储凭据），老版本无 `lock` 时退化为进程内按 refresh token 单飞；锁内比较存储与调用方的 refresh token，若已被别处轮换则直接返回新凭据、不再消费旧令牌。
- 刷新成功后在锁内通过 `client.auth.set` 持久化（写入 `access/refresh/expires/refreshExpiresAt/domain`），并发续期只会消耗一次 refresh token（新增并发测试覆盖）。
- `models` 失败保持 `signIn: "expired"` 让 Magpie 的 `refusedLists` 退避，不再每 4~6 秒重复刷 401，避免与刷新互相放大。
- 测试：`test/workbuddy` 从 8 项增至 10 项（新增「并发续期只消费一次 refresh token」、「keepAlive false / rotating true」断言）。

## 已下线账号的恢复

被 WorkBuddy 吊销 refresh token 的账号无法在插件内“复活”（服务端已 `invalid_grant: refresh token revoked`），需要在 Magpie 该账号行点「重新登录」重新走一次登录（浏览器登录拿到新令牌，或粘贴新的 access token + refresh token）。修复后同一批账号被同时注销的概率大幅降低：后台保活关闭、续期走 `auth.lock` 账号锁并只消费一次 refresh token、`models` 失败采用 `refusedLists` 退避，不再让 5 个账号在 4~6 秒内连环刷新。

## 模型目录修复（2026-12-30）

现象：模型列表显示 67 个模型，混入 `codewise-completions`、`codewise-rewrite`、`codewise-jump`、`completion-gf`、`hunyuan-image-alpha`、`kling-video-v3`、`minimax-video-h3`、`wb-lite`、`hy4dev*` 等大量非对话/内部实验模型，且上下文、输出上限、图像/推理/工具能力全部用了兜底值。

根因：`/v3/config` 的 `data.models` 是全量模型元数据（含代码补全、图像、视频、实验变体），真正供 `/v2/chat/completions` 聊天的模型列表在 `data.agents` 里 `name: "cli"` 的 `models` 数组中；旧实现直接遍历 `data.models`，忽略了 `agents` 过滤与每一项的 `maxInputTokens / maxOutputTokens / supportsImages / supportsToolCall / supportsReasoning`。

修复（`src/vendors/workbuddy/models.mjs`）：
- 新增 `parseConfigModels()`：优先按 `cli` agent 的 `models` 列表（本机真实配置为 23 个）构建目录，补上企业 `custom:*` 自定义模型；没有 cli 列表时回退全部模型，但用 `isChatModelRow()` 过滤 `codewise-*` / `completion-*` / 图像 / 视频 / `wb-lite` 等非对话模型。
- 按配置元数据写入真实上下文（`maxInputTokens`）、输出上限（`maxOutputTokens`）、视觉（`supportsImages`）、工具调用（`supportsToolCall`）、推理（`supportsReasoning` / `onlyReasoning`）。
- 同名模型自动消歧：`hy4.1-flash` 与 `hy4.1-flash-paid` 同为「Hy4.1 flash」，后者显示为 `Hy4.1 flash (PAID)`。
- 测试新增 2 项（共 12 项）：cli 列表 + 同名消歧 + 能力映射；无 cli 列表时过滤非对话模型。真机 `/v3/config` 验证输出 23 个模型。
