# 千问办公 QwenWork（国内版 / 国际版）

本插件把千问办公（QwenWork）的桌面端模型网关接入 Magpie / OpenCode，同时提供两个独立的 provider：

| provider id | 站点 | 网关 | 登录页 | 模型前缀 |
| --- | --- | --- | --- | --- |
| `qwenwork` | 国内版 `.cn` | `https://gateway.qwenwork.cn` | `https://qwenwork.cn/app` | `qwenwork/<model>` |
| `qwenwork-intl` | 国际版 `.ai` | `https://gateway.qwenwork.ai` | `https://qwenwork.ai/signin` | `qwenwork-intl/<model>` |

两站账号不互通、积分独立、OAuth client id 与 deeplink scheme 不同、模型 key 也不同。**国内版与国际版分别登录后可以同时在线**，互不覆盖。

## 为什么是两个 provider，而不是一个账号切换器

Magpie 的登录凭据按 `auth.provider` 保存在 `plugin-auth.json`。如果国内版和国际版共用一个 provider id，后登录的账号会覆盖前一个账号，且两站的 token 打到对方网关只会得到 401。因此这里把两个站点注册为两个 provider：各自持有独立凭据、独立模型目录、独立额度与独立登录态。

```text
plugin-auth.json
├── qwenwork        -> 国内版 token + refreshToken + machineId + user
└── qwenwork-intl   -> 国际版 token + refreshToken + machineId + user
```

## 登录（Device Flow）

```powershell
# 国内版
magpie plugin login qwenwork

# 国际版
magpie plugin login qwenwork-intl
```

命令会打印一条授权链接，请在浏览器打开并完成：

1. 选择账号（国内版支持手机号/钉钉扫码，国际版支持邮箱/Google）；
2. 选择团队 —— **务必选有可用席位的团队**：企业团队消耗企业积分，个人团队消耗个人积分；
3. 授权完成后，插件内部的轮询会自动拿到 device token 并保存。

登录凭据包含 `token`、`refreshToken`、`expiresAt`、`machineId` 与用户信息；token 过期时插件自动调用 `POST /api/v1/deviceToken/refresh` 续期，并回写轮换后的 refresh token。

> 签名所需的 `machineId` 必须与登录时一致，否则网关返回 403 `User identity could not be verified`。重新登录会生成新的 `machineId` 并写入账号 metadata。

## 模型目录

插件优先读取桌面端新版目录（与客户端“指定模型 / All models”一致）：

```http
GET {gateway}/api/desktop/chat-modes
Authorization: Bearer <device token>
X-QwenWork-Version: <客户端版本>
X-QwenWork-Release-Version: <完整版本>
X-QwenWork-Build: <构建号>
X-QwenWork-Platform: win32
X-QwenWork-Arch: x64
X-QwenWork-Channel: stable
```

响应为 `{ schema_version: 2, catalog: [...] }`，每个条目包含 `key`、多语言 `i18n.display_name`、`price_factor`、`is_vl`、`is_reasoning`、`max_input_tokens` / `context_config`、`format`、`harness`、`frontier` 等字段。插件的取舍规则：

- 只保留 `enable !== false`、`source` 为空或 `system`、`harness` 为空或 `oc` 的条目；`gpt-6.1-sol`（`harness: cx`，Codex）与 BYOK 条目不会出现在 Magpie。
- 同一 `key` 同时存在“档位别名”和“物理模型”时，按 `frontier` → `is_default` → 视觉能力评分保留物理条目（例如 `qwen3.8-flash` 保留 `Qwen3.8-Flash`，而不是 `Standard`）。
- 展示顺序为 `frontier` 物理模型优先、其余保持上游顺序；随后并行请求旧的 `GET /algo/api/v2/model/list?Encode=1`（COSY 签名），把旧 key 合并进来（同名时新版优先）。两者都为空或失败时保留上次成功目录，首次使用内置目录兜底。
- 两站模型 key 不通用，目录分别缓存；`format`（`openai/chat-completions` 或 `anthropic/messages`）与上下文上限会写入推理请求的 `model_config`。

2026-12-23 用真实账号实测：

| 站点 | 数量 | 模型 key |
| --- | --- | --- |
| 国际版 | 9 | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`minimax-m4`、`deepseek-flash`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3.1-pro`、`minimax-m3.1-flash`（MiniMax-M3.1-Flash） |
| 国内版 | 16 | `qwen4-max`、`qwen3.8-max-preview`（Qwen3.8-Max）、`qwen3.8-flash`、`kimi-k3.2-flash`、`minimax-m4`、`step-5`、`glm-5.4`、`ling-3.1-flash`、`deepseek-flash`、`deepseek-v4-pro`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3.1-pro`、`minimax-m3.1-flash`、`flash`、`pro` |

旧版目录里只有 3 个国际版档位 key，新版目录把它们展开为真实模型。对应关系：

| 旧档位 key | 新版模型 |
| --- | --- |
| `qwork-auto`（Standard） | `qwen3.8-flash` |
| `qwork-advanced`（Pro） | `glm-5.3` |
| `qwork-ultimate`（Flagship） | `gpt-6.1-sol`（Codex harness，不在 Magpie 列表） |

如果之前选过旧档位，刷新模型后请改选对应的新模型。日常任务建议优先使用 `qwen3.8-flash` / `flash` / `minimax-m4` / `deepseek-flash` 等低倍率模型。

## 额度

```powershell
magpie quota qwenwork --json
magpie quota qwenwork-intl --json
```

两站都并行读取：

- `GET /api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing`：套餐名、账户上下文，以及 `quota` 的 `remaining/total/used`；
- `GET /api/v1/adapter/user/wallets`：`daily_credits` / `monthly_credits` / `longterm_credits` 三个积分桶的 `total_balance`。

**国际版不能只用 account-context 的 `quota.remaining`**：个人免费账号在积分耗尽或余额为小数时，服务端会把 `remaining` 钳到 0，甚至返回 `total: null, used: null`；旧实现因此错误显示 0。现在以 `wallets` 的分桶余额为准，展示：

```text
积分余额 700.1234 积分（每日 200 · 每月 0 · 长期 500.1234）
```

- 余额支持最多 4 位小数；积分桶的 `total_balance` 在透支后可能出现 `-0.0021` 这类微小负残留，卡片按产品习惯以 0 展示，避免出现「负积分」。
- `wallets` 返回 404 或失败（旧部署）时回退 `account-context`，仍读取 `quota.remaining/total/used`，不影响登录和推理。
- `account-context` 的 `quota.total/used` 若存在，仍会映射为窗口的 `amount/limit/used` 百分比；国际版个人免费账号通常为 `null`，此时「积分余额」窗口以文本显示分桶余额，不参与 Magpie 路由。

## 网关能力

插件提供 OpenAI 兼容的 `/v1/chat/completions` 与 `/v1/models`，内部转换为千问办公的 COSY 签名请求：

- `Authorization: Bearer COSY.<payload>.<sig>`，请求体使用 `Encode=1` 私有字母表编码，签名覆盖编码后的 wire body 与去掉 `/algo` 前缀的路径；
- 上游双层 SSE 信封（`data: {"headers":..., "body": "..."}`）转换为标准 OpenAI `chat.completion.chunk`；
- 原生透传 `tools` 与图片 `image_url`（工具调用 index 做归一化，避免并行调用共用 `index=0`）；
- 支持 `stream: false`，在本地聚合后返回单个 `chat.completion`；
- 401 / 403 / `Login expired` 标记 `x-magpie-sign-in: expired`，其它错误保留上游原文并脱敏。

## 选项

通过 `magpie plugin options dtmaas '<json>'` 或插件工厂第二参数传入：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `base_url` / `baseURL` | 站点默认网关 | 覆盖网关地址（仅 https 或本机回环 http），也支持账号 `metadata.baseURL` |
| `timeout_ms` / `timeoutMs` | `30000` | 目录、额度、续期请求超时（1000–120000ms） |
| `login_timeout_ms` / `loginTimeoutMs` | `300000` | Device Flow 等待浏览器授权的超时（30000–900000ms） |
| `poll_ms` / `pollMs` | `2000` | 授权轮询间隔（500–10000ms） |
| `machine_id` / `machineId` | 登录时生成 | 覆盖 COSY 签名用的设备标识；一般不需要设置 |

## 测试与验证

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm run test:qwenwork
npm run check
```

共 22 项测试。本地 HTTP 模拟网关覆盖：双站点独立登录、token 刷新与轮换回写、新版 `chat-modes` 目录解析（去重、过滤、排序）与旧目录合并、`account-context` + `wallets` 分桶积分读取（含国际版 0/小数/负残留与 wallets 404 回退）、流式/非流式对话、工具调用与 `index` 归一化、401 登录态过期标记。

## 已知限制

- 千问办公桌面端网关是非公开协议，客户端版本、COSY 算法、字段与风控策略可能变化；本协议对应社区实测的 `.cn` 1.5.0 / `.ai` 1.4.1 客户端。
- 新版 `chat-modes` 目录只暴露 `harness: oc` 的系统模型；Flagship 档位对应的 `gpt-6.1-sol` 使用 Codex harness，当前无法通过本插件的 QwenWork Agent 网关调用，因此不在 Magpie 列表中。
- 新版目录中的真实模型仍受账号/团队的积分、套餐与模型权限限制；积分耗尽时上游返回 402 `User quota exhausted`，无权限时返回 403 `Model is not available for this user`。
- 企业 VPC 租户（`*.vpc.qwenwork.cn`）的专属网关尚未实现自动发现，当前只支持公有云 `.cn` / `.ai` 网关。
- 国际版 `account-context.quota.remaining` 会被服务端钳到 0 或缺失，不能作为余额依据；插件改用 `wallets` 分桶。若 `wallets` 不可用（404/失败），会回退 account-context，此时可能只能显示 0 或已用量。积分桶的微小负残留按 0 展示。
- 登录需要浏览器交互；无浏览器环境可先获取 device token 再写入账号 metadata，但不在本插件自动化范围内。

## 协议来源与许可

本协议实现移植自社区 MIT 项目 `lightrabbit/dsh-qwenwork-connect`（其上游包括 `@magpie-community/opencode-qoder-auth` 等），完整上游版权与 MIT 许可声明见 [qwenwork-LICENSE](./qwenwork-LICENSE)。本项目为第三方非官方实现，与千问办公官方无关。

## 续期并发保护（2026-12-30）

QwenWork 不声明 `auth.refresh`（凭据类型为 `api`，Magpie 的续期回写会把类型改成 `oauth`），由钩子内 `resolveCredential()` 自动续期；现已把刷新放入共享 `client.auth.lock` 账号锁并重读存储里的最新 `metadata.refreshToken`，避免多宿主同时用同一个旋转 refresh token 续期导致账号被登出；进程内保留 60 秒刷新缓存以复用结果。
