# MiniMax Code `minimax-code` / `minimax-code-global`

| Provider id | 站点 | 登录/账号主机 | 模型网关 |
| --- | --- | --- | --- |
| `minimax-code` | 国内（minimax.cn / minimaxi.com） | `https://account.minimax.cn` / `https://agent.minimaxi.com` | `https://agent.minimax.cn/mavis/api/v1/llm/v1` |
| `minimax-code-global` | 国际（minimax.io） | `https://account.minimax.io` / `https://agent.minimax.io` | `https://agent.minimax.io/mavis/api/v1/llm/v1` |

## 登录

1. **设备码登录（浏览器授权）**：OAuth Device Flow + PKCE S256，client `mcode-public`，scope `agent.default`；轮询 `/oauth2/token` 获取令牌，再用账号信息接口读取 `realUserID`。
2. **粘贴令牌**：access token（必填）+ refresh token（选填），支持 JWT 到期时间解析。

refresh token 一次性消费，`auth.refresh` 在到期前 10 分钟续期；`invalid_grant`（HTTP 400）标记 `signIn: expired`，其他错误保持登录态。

## 模型

`GET /mavis/api/v1/models?region=cn|en&buildEnv=prod`（登录后带 Bearer，失败时匿名重试），解析 `providers[providerId=minimax].config.models`，映射上下文/输出上限、图像输入、思考模式与 `variants` 档位；离线快照 4/3 个模型。

## 额度

- 后台接口均使用 MiniMax Code 请求签名（`yy`、`x-timestamp`、`x-signature`、Bearer 与 mcode 设备参数）。
- 积分明细：`GET /minimax-cloud/api/v1/credit/details`（分页读取），汇总未过期积分为 `Credits` 窗口，含已用/总量/最早到期与免费签到积分标识（`free`）。

## 自动签到

`GET /minimax-cloud/api/v1/signin/status`（7 天面板）→ 今日可领时 `POST /minimax-cloud/api/v1/signin/claim`；已签返回 `done`，领取返回 `claimed`（带积分与连签天数）；国际站付费门槛错误码 `1406011050`、`1406010471` 映射为 `ineligible`。

## 网关

Anthropic Messages 兼容（`npm: @ai-sdk/anthropic`）发往 `<llm>/mavis/api/v1/llm/v1/messages`：`Authorization: Bearer`、`x-api-key: sk-xxx`、`User-Agent: MiniMaxAgent`、`X-Mavis-Agent-Id: main`、`X-Mavis-Timezone-Offset`、`X-Mavis-Session-Id`、`accept-encoding: identity`；401 自动刷新令牌重试一次。

## 真机验证记录（2026-12-30）

- 真实账号验证：`usage` 输出 `Credits 8000 / 8000`（已用 100%）；`checkin` 返回 `claimed`、`credit 400`、`streak 1`。

## 续期并发保护（2026-12-30）

`auth.refresh`、网关 401 重试与 usage 临期续期统一走共享 `client.auth.lock` 账号锁（锁内重读最新凭据、已被别处轮换则直接复用），并设置 `keepAlive: false`、`rotating: true`，避免一次性 refresh token 被多宿主同时消费导致账号被标记过期。
