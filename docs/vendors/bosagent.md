# BosAgent

BosAgent（[bosagent.cn](https://bosagent.cn/) / [bosagent.ai](https://bosagent.ai/)，
[github.com/varium-ai/bos-agent-ai](https://github.com/varium-ai/bos-agent-ai)）是一个本地
AI 智能体工作台。它的官方模型通道（`bos-official`）由 BosAgent 自己托管，按
Credits（积分）计费，**不是**普通的 OpenAI 兼容 API：每一条请求都必须带一个
`BOS-AUTH-V2` 签名信封。

## 接入状态

| 项 | 状态 |
| --- | --- |
| provider id | `bosagent` |
| 模型前缀 | `bosagent/<model>` |
| 登录 | 导入本机桌面端凭据（读 `meta.db`）；粘贴凭据 JSON |
| 模型目录 | 已接（实时 `/official/v1/models`，带签名；本地快照兜底） |
| 额度 / 积分 | 已接（`/user/growth/overview` + `/user/billing/entitlement`） |
| 每日签到 | 已接（`POST /user/growth/checkin`，`checkin` 钩子） |
| 网关推理 | 已接（`/official/v1/chat/completions`，BOS-AUTH-V2 签名 + `Idempotency-Key`） |
| 真机验证 | 2026-12-31：models 6 个、余额 10520 积分、Free 套餐、签到状态、极小推理 200 |

## 上游接口

官方 API 主机：

```
https://bos-agent-api.bosagent.cn
```

| 用途 | 端点 |
| --- | --- |
| 模型目录 | `GET  /official/v1/models` |
| 聊天推理 | `POST /official/v1/chat/completions` |
| 操作 | `POST /official/v1/operations/*` |
| 积分余额 / Token 窗口 / 签到进度 | `GET  /user/growth/overview` |
| 每日签到 | `POST /user/growth/checkin` |
| 订阅权益 | `GET  /user/billing/entitlement` |
| 公开套餐 | `GET  /public/billing/plans` |
| 公开积分包 | `GET /public/billing/credit-packs` |

> `/user/growth/usage`、`/user/growth/checkins`、`/user/growth/rewards` 等旧路由在
> 线上返回 404；实际聚合数据走 `/user/growth/overview`。

## 鉴权：BOS-AUTH-V2（已复现）

签名算法由 `bos_sdk.dll` 的 `request_auth.cpp` 逆向还原并实测通过：

1. **曲线 / 密钥**：ECC P-256（secp256r1），`auth_type = ecc_p256_v2`。私钥为
   桌面端 `meta.db` 缓存里的 `auth_private_key`（PKCS#8 PEM）。
2. **规范化消息**（UTF-8，字段以 `\n` 连接）：

   ```
   BOS-AUTH-V2
   <user_id>                          # meta.db 登录 JSON 的 id
   <device_id>                        # meta.db 的 device_id（注意不是登录 JSON keys[].device_id）
   <timestamp>                        # epoch 秒
   <METHOD>                           # 大写，如 GET / POST
   <target>                           # 请求路径，如 /official/v1/models
   <sha256(body) 小写 hex>             # 空 body 为 e3b0c442...
   ```

3. **签名**：对上述消息做 SHA-256 的 ECDSA（P-256），DER 解码为 64 字节原始
   `r||s`，再做 base64url。
4. **请求头**：

   ```
   x-auth-type: ecc_p256_v2
   x-user-id:   <user_id>
   x-device-id: <device_id>
   x-timestamp: <epoch 秒>
   x-sign:      <base64url raw r||s>
   bos-nonce:   <随机 nonce>
   ```

> **关键坑**：`X-Device-ID` 必须用 `meta.db` 的 `device_id`（桌面端设备 id），
> 用登录 JSON `keys[].device_id`（auth 密钥自身的设备 id）会得到 `401 session error`。
> 签名编码必须是 raw `r||s` base64url；用 DER 或 hex 会得到 `400 Invalid request parameters`。
> `POST /official/v1/chat/completions` 还必须带 `Idempotency-Key`（每次请求唯一 UUID），
> 否则返回 `400 {"error":{"code":"IDEMPOTENCY_KEY_REQUIRED"}}`；该头不参与 BOS-AUTH-V2 签名。

参考实现见 `src/vendors/bosagent/auth.mjs`（`signRequest` / `canonicalMessage` /
`derToRawSignature`）。

## 凭据获取

桌面端把凭据放在 `%APPDATA%\BosAgent-cn\host\bos-sdk\meta.db` 的 `cache` 表：

| key | 说明 |
| --- | --- |
| `auth_private_key` | P-256 PKCS#8 PEM 私钥 |
| `device_id` | 桌面端设备 id（用于 `X-Device-ID`） |
| `login` | JSON，含 `id`（即 `user_id`） |

插件「导入本机 BosAgent 凭据」会读该文件（Node 22+ 的 `node:sqlite`；不可用时
回退为原始字节扫描），不依赖桌面端处于运行状态。磁盘上没有桌面的环境可粘贴：

```json
{
  "userId": "7725115606663442576",
  "deviceId": "7725115606663442558",
  "privateKey": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
}
```

## 模型目录

实时 `GET /official/v1/models`（需签名）返回 6 个模型（带 `max_input_tokens` /
`max_output_tokens` / `multiplier` / `supported_reasoning_efforts`）。本地快照
（来自 `desktop.json` 的 `authCatalogs.bos-official`）：

| id | 名称 | pointsMultiplier |
| --- | --- | --- |
| `DeepSeek-V4.1-Flash` | BosAgent · DeepSeek-V4.1-Flash | 1.00 |
| `GLM-5.3-Flash` | BosAgent · GLM-5.3-Flash | 1.00 |
| `gpt-6-luna` | BosAgent · gpt-6-luna | 1.71 |
| `gpt-6.2-astra` | BosAgent · gpt-6.2-astra | 51.23 |
| `gpt-6.2-sol` | BosAgent · gpt-6.2-sol | 13.71 |
| `gpt-6.3-astra` | BosAgent · gpt-6.3-astra | 51.23 |

## 额度 / 签到

`GET /user/growth/overview` 返回：

- `balance.points`：Credits 积分余额（如 `10520.00`）；
- `balance.windows[]`：Token 限额窗口（`window_seconds` 18000 = 5 小时、604800 = 7 天）；
- `checkin_progress`：`streak_days`、`today_checked`、`next_milestone_day` /
  `next_milestone_bonus`（第 3 天 +30、第 5 天 +50、第 7 天 +80）。

`GET /user/billing/entitlement` 给出套餐（`plan_name`，如 `Free`）与设备/并发上限。

公开规则（<https://bosagent.cn/events>）：每日签到 +20（UTC 00:00 重置）、连续签到
第 3/5/7 天 +30/+50/+80、新人首绑 +500、邀请好友 200/600。

## 测试

```powershell
npm run test:bosagent   # 19 项本地模拟测试
```

覆盖：规范化消息与签名（用公钥 verify 校验）、DER→raw r||s、凭据解析与私钥校验、
`signInRecord`、loader、带签名的模型目录拉取与兜底、目录归一化、网关签名与路径固定、
401/403/429 语义、`overview`+`entitlement` 额度窗口映射、未登录/后端失败提示。

## 已知限制

- 浏览器 PC 配对（扫码）回调未接入：配对流程需要桌面端 SDK 的设备扫描与确认；
  当前用「导入本机凭据」或「粘贴凭据 JSON」代替。
- 签到会改变账号积分状态，默认只读展示，`checkin` 钩子已实现但未在测试中触发。
- 真实推理（消耗积分）未在自动化测试中执行。
