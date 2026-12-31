# 七牛云 `qiniu`

Provider id：`qiniu`，模型前缀 `qiniu/<model-id>`。

## 登录

七牛云 API Key（`sk-…`，控制台 `https://portal.qiniu.com/ai-inference/api-key` 创建）。登录时调用月度账单接口校验：401 = Key 无效（拒绝保存），403 = 无权查账单，网络错误不阻塞保存。

## 模型

- 实时目录：模型市场 `GET https://api.modelink.ai/v1/market/models`（公开）与网关 `GET https://api.qnaigc.com/v1/models`（Bearer Key）合并。
- 仅保留 `output_modalities` 为文本且支持 `openai` 协议的模型，过滤 `service_status: unavailable` 与已退役模型。
- 映射上下文、最大输出、推理/工具调用/图像输入能力；离线兜底 6 个模型（DeepSeek、Kimi、GLM、MiniMax、Qwen）。

## 额度

- `GET https://api.qnaigc.com/v4/stat/usage/apikey/cost?type=month`：按 Key 展示本月预估费用（`¥`，`aside`）与按计费单位汇总的本月用量。
- 可选：设置 `MAGPIE_QINIU_AK` / `MAGPIE_QINIU_SK` 后，用 HMAC-SHA1 签名查询 `https://api.qiniu.com/billing-api/v1/account/balance-overview` 显示账户余额。
- 纯 Key 无签到（平台不提供）。

## 网关

OpenAI 兼容透传，URL 固定至 `https://api.qnaigc.com/v1`，`qiniu/` 前缀剥离，`developer`→`system`，`max_completion_tokens`→`max_tokens`；401 失效、402/403/429 → `kept`。

## 真机验证记录（2026-12-30）

- 真实 Key（`qiniu-conatus`）验证：模型目录 111 个；`usage` 返回「七牛云（本月暂无用量）」，此前报 HTTP 400 的原因是 `normalizeBaseURL` 会清空查询串，请求 URL 丢了 `?type=month`，现由 `billURL()` 在每次请求时补回。


## 能力字段兜底（2026-12-30）

七牛云市场模型的 `architecture.function_calling/reasoning` 偶尔标为 `supported: false`，但 `features` 写着「工具调用」「深度思考」（例如 `openai/gpt-5-pro`）。现以 `features` 作为兜底：明确标 `false` 且无对应特性才关闭，避免可用模型被错误隐藏工具/推理能力。
