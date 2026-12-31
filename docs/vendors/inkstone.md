# 书生·端砚 `inkstone`

Provider id：`inkstone`，模型前缀 `inkstone/<model>`。

## 登录

1. **仅 API Key**：`sk-…`，只服务模型（`GET /v1/models` 探活，401/403 拒绝）。
2. **API Key + 控制台 token**：粘贴 `uaa-token`（整段 Cookie 亦可）读取墨点额度与签到。
3. **浏览器登录**：拉起系统 Chromium 打开 `https://discovery.intern-ai.org.cn/token-plan/home`，CDP 捕获 `uaa-token` Cookie 并用 `users/validate` 校验。

## 模型

`GET https://discovery-api.intern-ai.org.cn/v1/models`（Key 真实可用清单）与公开控制台模型目录 `GET /api/tokenplan/v1/public/models`（上下文、能力、价格）取交集；过滤决策模型 `intern-decision-4b`；按输入价推导倍率 `rate`（1000 墨点/1M = x1），价为零标 `free`。

## 额度

控制台接口（Bearer `uaa-token`，带 Origin/Referer/浏览器风格头）：`/credits/balance`（5 小时 / 7 天墨点窗口、可用余额、可用包数）与 `/credits/packages`（按包展示剩余/总量/到期，`aside`），以及限速信息。控制台 401/403 标记 `signIn: expired`。

## 自动签到

`POST /api/tokenplan/v1/users/free-grant` 领取每月/每日免费墨点；`has_received: false` 返回 `ineligible`（附带原因），错误码 `-15900`（未绑定手机号）同样 `ineligible`。

## 网关

OpenAI 兼容透传，剥离 `inkstone/` 前缀，并移除平台忽略的 `reasoning_effort` / `reasoning` / `thinking` 字段；401/429 映射 `expired` / `kept`。

## 真机验证记录（2026-12-30）

- 真实 Key（`intern-inkstone`）验证：`/v1/models` 返回 12 个模型，其中 4 个 `deprecated`（`Agents-A1`、`Atria-Dawn`、`deepseek-v4.1-flash-1017`、`intern-s2`，`shutdown_date: 2026-12-29`）不在公共目录；修复后只保留公共目录内的 8 个可用模型（`Sage-A1.5`、`Sage-A1.5-1124`、`Sage-A1.5-Taiyi`、`Sage-S2.1-Flash`、`deepseek-v4.1-flash-1214`、`glm-5.3`、`kimi-k3.1-pro`、`qwen3.8-27b`），名称 / 上下文 / 价格（`rate`）/ 深度思考与工具能力正确；`Sage-Decision-1.5-4B`（`model_type: decision`）按聊天模型过滤。
- 纯 API Key 账号无 `uaa-token`：`usage` 返回「未配置端砚控制台 token（uaa-token）…」提示、`checkin` 返回 `ineligible`，需浏览器登录或粘贴 token 才能查看墨点与签到。

