# SenseNova（商汤日日新 Token Plan）`sensenova`

Provider id：`sensenova`，模型前缀 `sensenova/<model>`，例如 `sensenova/deepseek-flash`。

## 登录方式

| 方式 | 说明 |
| --- | --- |
| SenseNova API Key（可附控制台账号密码） | 登录时用 `GET /v1/models` 校验 Key（401/403 拒绝保存，网络错误不阻塞）；账号密码为选填，用于读取账户级积分额度 |
| 浏览器登录（获取控制台 Cookie）+ 手动 API Key | 拉起系统 Chromium 打开 `https://platform.sensenova.cn/`，通过 CDP 捕获控制台会话 Cookie，换取控制台 OAuth 令牌后保存到账号 `metadata`；API Key 仍使用上一步填写的那一把 |

控制台凭据（令牌 / Cookie / 账号密码）保存在 `plugin-auth.json` 的账号 metadata 中；账号密码为**明文保存**，仅建议在可信本机使用。只填 API Key 也能正常推理，只是额度读取会提示需要控制台凭据。

## 模型

- 实时目录：`GET https://token.sensenova.cn/v1/models`，读取 `context_length`、`max_output_length`、`input_modalities`、`output_modalities`、`supported_features`。
- 只输出文本的模型才会列出（`output_modalities` 不含 `text` 的图像模型会过滤）。
- 输出上限使用实测值（例如 `deepseek-flash` 393216），其余取接口返回。
- 离线兜底目录：`sensenova-6.8-flash-lite`、`deepseek-flash`、`glm-5.2`、`kimi-k3`。

## 额度（控制台积分池）

- 额度不在 API Key 接口上，来自控制台 `GET https://platform.sensenova.cn/lite/console/v1/tokenplan/pool-usage`（Bearer 控制台令牌）。
- 令牌续期顺序：`refresh_token` → 浏览器会话 Cookie（重放 PKCE 授权码流程）→ 账号密码自动登录（`iam.sensecoreapi.cn`，`is_encrypt: false`）。
- 输出窗口：通用池/专属池的 5 小时窗口（`span: 18000`）与本周窗口（`span: 604800`），带 `amount`/`limit`/`used`/`display`/`resetsAt`；专属池带 `models`。活动积分余额写入 `balance`，套餐名取 `plan.name`。
- 额度缓存 60 秒，读取失败时保留账号不下线（`signIn: kept`）。
- 平台没有公开的每日签到接口，未实现自动签到。

## 网关

- OpenAI 兼容透传，URL 固定到 `baseURL`（默认 `https://token.sensenova.cn/v1`），剥离 `sensenova/` 前缀、`developer`→`system`、`max_completion_tokens`→`max_tokens`。
- 错误分类：401/无效 Key → `expired`；402/403/429 → `kept`；其余保留上游状态与原文。

## 已知边界

- 控制台额度接口属于站点内部接口，平台改版可能失效（推理不受影响）。
- 同一账户下所有 API Key 共享一个积分池，添加多个 Key 不会增加额度。
- 免费套餐下，除 `sensenova-6.8-flash-lite` 以外的模型经常 429（平台用量额度限制）。

## 续期并发保护（2026-12-30）

控制台令牌续期（`readQuota` → `ensureConsoleToken`）现放入共享 `client.auth.lock` 账号锁并在锁内重读最新账号凭据，避免多宿主同时消费 refresh token / Cookie 续期链。
