# 腾讯云 TokenHub（多厂商插件包内的 `tokenhub` 供应商）

把腾讯云 **大模型服务平台 TokenHub** 接入 Magpie / OpenCode 的供应商插件。本插件是 `opencode-llm-providers` 多厂商包中的五个 provider 之一（其余为 `dtmaas`、`zhipuai`、`zhipu-qingyan`、`bailian`），与其它厂商共享网关、URL 校验与脱敏等基础设施，但账号、模型、额度与登录态完全独立。

- Provider id：`tokenhub`；模型前缀 `tokenhub/<model>`（例如 `tokenhub/glm-5.3`、`tokenhub/hy4-flash`）
- 包名：`opencode-llm-providers`；显示名：**腾讯云TokenHub**
- 推理基础地址：
  - 标准按量 API Key：`https://tokenhub.tencentmaas.com/v1`（中国站广州；国际站为 `https://tokenhub-intl.tencentcloudmaas.com/v1` 等）
  - 个人版 Token Plan 共享 Key（`sk-tp-...`）：`https://tokenhub.tencentmaas.com/plan/v3`
- 管控面：`https://tokenhub.tencentcloudapi.com`，`Version: 2026-03-22`，TC3-HMAC-SHA256 签名，使用 OAuth 换取的临时 CAM 凭证
- 零第三方运行时依赖；TC3 签名使用 Node 内置 `crypto` 实现

## 1. 登录方式

| # | 方式 | 输入 | 是否需要浏览器 | 保存内容 | 适用场景 |
| --- | --- | --- | --- | --- | --- |
| 1 | **浏览器登录（自动发现 API Key）** | 无 | 是（宿主打开 HTTPS 登录页） | 自动发现并验证的 `key` + OAuth 登录态 + 临时凭证 + 账号/Key 元数据 | 默认；一次登录同时完成推理 Key 与额度读取 |
| 2 | **浏览器登录 + 手动 API Key** | API Key | 是 | 输入的 `key` + OAuth 登录态 + 临时凭证 + 账号元数据 | 自动发现不可用、希望显式指定 Key，或使用控制台 Key 列表之外的 Key |
| 3 | **TokenHub API Key（仅模型与推理）** | API Key | 否 | 仅 `key` | 无浏览器环境或只使用推理；额度卡片只显示配置指引 |

命令行：

```powershell
magpie plugin login tokenhub            # 交互选择 1 / 2 / 3
magpie plugin login tokenhub --no-open  # 只打印登录链接
```

### 方式一：浏览器 OAuth 登录（自动发现 API Key）

1. 插件调用 `beginOAuthLogin` 在 `127.0.0.1` 上启动一次性回环回调服务（端口在 `9000–9099` 内寻找可用端口），随后使用共享的 `src/shared/browser.mjs` **拉起系统 Chromium**（一次性临时 profile + 回环 DevTools 端口）打开腾讯云 OAuth 授权 URL。授权页可见 `browser_path` / `TOKENHUB_BROWSER_PATH` 指定的浏览器。
2. 授权 URL 结构沿用 TokenHub 官方开源 CLI `TencentCloud/THCLI`：

```text
https://cloud.tencent.com/open/authorize
  ?scope=login
  &app_id=100052648675
  &redirect_url=https://thcli-cn.tencentmaas.com/cli/auth
      ?redirect_url=http://localhost:9000&lang=zh-CN&site=cn
  &state=<32 位随机 hex>
```

3. 用户在浏览器完成腾讯云登录后，OAuth 后端把 `open_id`、`access_token`、`refresh_token`、`expires_at`、`state`、`site`、`redirect_url` 回调到本机回环地址。
4. 插件**先校验 `state`，再调用** `POST {oauth_backend}/cli/get_temp_cred` 换取临时密钥（`SecretId` / `SecretKey` / `Token` / `ExpiresAt`）。`state` 不匹配的请求返回 400 且不兑换任何令牌；浏览器随后被 302 跳转到落地页，回环服务立即关闭。
5. OAuth 令牌到手后，插件通过 CDP `Storage.getCookies` 读取一次性浏览器中适用于授权页域名的腾讯云登录 Cookie，保存到 `metadata.consoleCookie`，然后关闭浏览器并删除临时 profile（失败、超时、取消同样清理）。
5. 换取临时凭证后：
   - 先尽力调用 `cam:GetUserAppId` 获取账号 `Uin` / `OwnerUin` / `AppId`（失败不阻断登录）；
   - **优先尝试个人版 Token Plan 共享 Key**：依次查询 `DescribeTokenPlanPersonalPackage`（`ProductType=personal`、`personal-hunyuan`），若存在 `PackageStatus=active` 的套餐，则读取 `DescribeTokenPlanPersonalApiKey`、`DescribeTokenPlanPersonalApiKeySecret` 得到 `sk-tp-...`，并用 `GET {planBaseURL}/models` 验证；
   - **否则读取标准 API Key 列表**：`DescribeApiKeyList`（`Platform=maas`，分页 100/页）→ 过滤 `Status=enable` 且 `QuotaStatus!=inactive` → 排序（名称含 `magpie`/`opencode` 优先，其次 `thcli`、`default`，再按 `BindType=all`、创建时间倒序）→ 对每个候选调用 `DescribeApiKey` 取明文 → 用 `GET {baseURL}/models` 验证，最多尝试 12 个候选；
   - 全部候选都失败时登录按失败处理，**不保存半套凭据**，错误信息经过脱敏并截断到 500 字符。
6. 插件**不会创建、修改、删除** TokenHub 控制台 API Key；账号没有可用 Key 时请先在 [API Key 管理](https://console.cloud.tencent.com/tokenhub/apikey) 创建/启用，或改用方式 2。

### 方式二：浏览器登录 + 手动 API Key

输入 Key（本地只做单行/非空/长度校验）。浏览器 OAuth 流程同方式一，但跳过 Key 发现；`apiKeyType` 按前缀判断：`sk-tp-...` 记为 `personal_plan`，其余记为 `api_key`。后续额度读取时：

- 标准 Key 没有 `apiKeyId`，会用明文 `ApiKey` 调 `DescribeApiKey` 查询 Key 级 Token 限额；
- 个人版 Key 不查 Key 详情，只展示个人版套餐额度与近 30 天用量。

### 方式三：仅 API Key

只做本地校验（单行、非空、≤4096 字符），不发起网络请求。`apiKeyType` 由 Key 前缀推断：`sk-tp-...` 走 `/plan/v3`，其余走 `/v1`。没有 OAuth 登录态，因此：

- `auth.usage` 不发网络请求，直接返回：

```json
{
  "windows": [],
  "error": "当前账号只保存了 TokenHub API Key（仅模型与推理），没有浏览器登录态，无法读取 Token Plan 积分、API Key 限额与 Token 用量。请重新登录并选择“浏览器登录（自动发现 API Key）”或“浏览器登录 + 手动 API Key”。",
  "signIn": "kept"
}
```

- `provider.models` 只调用数据面 `/models`，使用内置静态目录补全上下文/输出/推理/视觉能力，不调用 `DescribeModelList`。

## 2. OAuth 门户与自定义应用

默认 OAuth 门户来自 THCLI 开源仓库的内置配置（公开 OAuth 应用）：

| 站点 | `site` | 默认地域 | 授权页 `oauth_auth_url` | 授权后端 `oauth_backend` | `app_id` | 回调路径 / 换取前缀 | 落地页 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 中国站 | `cn` | `gz` | `https://cloud.tencent.com/open/authorize` | `https://thcli-cn.tencentmaas.com` | `100052648675` | `/cli/auth`、`/cli` | `https://cloud.tencent.com` |
| 国际站 | `intl` | `sg` | `https://www.tencentcloud.com/account/open/authorize` | `https://thcli-intl.tencentmaas.com` | `200052672966` | `/cli/auth`、`/cli` | `https://www.tencentcloud.com` |

如需使用自己的 OAuth 应用，可用高级选项覆盖：

```json
{
  "oauth_app_id": 123456,
  "oauth_auth_url": "https://auth.example.com/authorize",
  "oauth_backend": "https://oauth.example.com",
  "oauth_callback_path": "/cli/auth",
  "oauth_token_prefix": "/cli",
  "oauth_lang": "zh-CN",
  "oauth_landing_url": "https://cloud.tencent.com"
}
```

要求：

- `oauth_auth_url` / `oauth_backend` / `oauth_landing_url` 必须为 `https://`（本机回环测试地址允许 `http://`），不能带账号密码、查询串或片段；
- `oauth_backend + oauth_callback_path` 必须是 OAuth 应用登记的回调地址；OAuth 后端需要支持：
  - `POST {token_base}/get_temp_cred`，请求体 `{ TraceId, AccessToken, Site }`，返回 `{ SecretId, SecretKey, Token, ExpiresAt }`；
  - `POST {token_base}/refresh_user_token`，请求体 `{ TraceId, RefreshToken, OpenId, Site }`，返回 `{ AccessToken, ExpiresAt }`；
  - `token_base = oauth_backend + oauth_token_prefix`（`oauth_token_prefix` 可为空串）。

## 3. 站点、地域与接口地址

数据面按「站点 + 地域」确定 host（与 THCLI 一致）：

| 站点 | 地域 | 数据面 host | 标准 Base URL | Token Plan Base URL | 云 API 地域 |
| --- | --- | --- | --- | --- | --- |
| `cn` | `gz`（默认） | `tokenhub.tencentmaas.com` | `https://tokenhub.tencentmaas.com/v1` | `https://tokenhub.tencentmaas.com/plan/v3` | `ap-guangzhou` |
| `cn` | `sg` | `tokenhub-intl.tencentmaas.com` | `https://tokenhub-intl.tencentmaas.com/v1` | `https://tokenhub-intl.tencentmaas.com/plan/v3` | `ap-singapore` |
| `intl` | `sg`（默认） | `tokenhub-intl.tencentcloudmaas.com` | `https://tokenhub-intl.tencentcloudmaas.com/v1` | `https://tokenhub-intl.tencentcloudmaas.com/plan/v3` | `ap-singapore` |
| `intl` | `gz` | `tokenhub.tencentcloudmaas.com` | `https://tokenhub.tencentcloudmaas.com/v1` | `https://tokenhub.tencentcloudmaas.com/plan/v3` | `ap-guangzhou` |
| `intl` | `us` | `tokenhub-us.tencentcloudmaas.com` | `https://tokenhub-us.tencentcloudmaas.com/v1` | `https://tokenhub-us.tencentcloudmaas.com/plan/v3` | `na-siliconvalley` |

- 推理 Key 与站点/地域绑定（`ap-guangzhou` 与 `ap-singapore` 的 Key 不互通）；国际站个人版 Token Plan 只在 `sg` 提供，中国站只在 `gz` 提供。
- 官方文档中同时出现过 `tencentmaas.com` 与 `tencentcloudmaas.com` 两种转写；本插件按上表与 THCLI 实现取值，并支持用 `base_url` / `plan_base_url` 覆盖。
- 账号登录时会把 `site`、`region` 写入 metadata；在未显式配置 `base_url` / `plan_base_url` 时，模型与推理地址按账号 metadata 中的站点/地域推导，因此同一插件可以同时保有中国站与新加坡账号。显式 `base_url` / `plan_base_url` 会覆盖所有账号（本地代理或测试场景）。

## 4. 凭证分工与登录态续期

| 能力 | 凭证 | 接口 | 说明 |
| --- | --- | --- | --- |
| 模型列表 | TokenHub API Key | `GET {baseURL}/models` | 标准 Key 走 `/v1/models`；个人版 Key 走 `/plan/v3/models` |
| 模型推理 | TokenHub API Key | `POST {baseURL}/chat/completions` 等 | `Authorization: Bearer` |
| 模型目录补全 | 腾讯云临时凭证（TC3） | `DescribeModelList` | 仅浏览器登录方式启用，5 分钟进程内缓存 |
| 个人版套餐额度 | 腾讯云临时凭证（TC3） | `DescribeTokenPlanPersonalPackage` | `ProductType=personal` / `personal-hunyuan` |
| API Key Token 限额 | 腾讯云临时凭证（TC3） | `DescribeApiKey` | `QuotaSet`（日 / 月 / 总额度，单位 tokens） |
| 近 30 天 Token 用量 | 腾讯云临时凭证（TC3） | `DescribeUsageRankList` | `Dimension=model`、`MetricType=tokens`、`Period=86400` |
| 个人版共享 Key 发现 | 腾讯云临时凭证（TC3） | `DescribeTokenPlanPersonalApiKey` + `DescribeTokenPlanPersonalApiKeySecret` | 仅登录时使用 |
| 标准 Key 发现 | 腾讯云临时凭证（TC3） | `DescribeApiKeyList` + `DescribeApiKey` | 列表脱敏，详情接口返回明文 |
| 账号身份 | 腾讯云临时凭证（TC3） | `cam:GetUserAppId` | 尽力而为，失败时回退 Key 详情中的 `Uin` 或 OAuth `open_id` |

### 续期规则（`ensureTencentCloudCredential`）

- 临时 CAM 凭证 `expiresAt - now > 20 分钟` 且非强制刷新：直接复用，不发请求。
- 否则：
  1. 若 access token 缺失或剩余不足 5 分钟：`POST /refresh_user_token` 换新 access token；刷新令牌被拒（`FailedOperation.RefreshTokenError` 等）归类为 `oauth_expired`；
  2. `POST /get_temp_cred` 换新临时凭证；
  3. 若 `get_temp_cred` 报 access token 失效（`user access token error or expire`），自动刷新一次 access token 后重试一次；仍失败则抛出。
- 刷新结果：更新账号 metadata 的 `oauth.accessToken` / `oauth.expiresAt` 与 `cloud.*`，通过 `client.auth.set({ path: { id: "tokenhub" }, body: { ...auth, metadata } })` 持久化（保留 `type`、`key`、`accountId` 等原有字段），并写入插件进程内缓存；同一插件的下一次调用直接命中缓存，不再重复换凭证。
- 首次 `auth.usage` / `provider.models` 调用若腾讯云 API 返回 `AuthFailure.*`（如 `TokenFailure`），会强制刷新一次临时凭证后重试；仍为认证失败则 `auth.usage` 返回 `signIn: "expired"`，`provider.models` 忽略补全失败（不影响推理 Key 模型列表）。
- **OAuth 刷新失败时不会清除已保存的 API Key**；推理仍由 API Key 独立认证。

## 5. 额度 / 用量映射（`auth.usage`）

`auth.usage` 使用 OAuth 临时凭证并行查询（全部 TC3 签名，带 `X-TC-Token`）：

```text
POST https://tokenhub.tencentcloudapi.com/   X-TC-Action: DescribeTokenPlanPersonalPackage
  { "ProductType": "personal" } 与 { "ProductType": "personal-hunyuan" }
POST https://tokenhub.tencentcloudapi.com/   X-TC-Action: DescribeApiKey
  { "Platform": "maas", "ApiKeyId": "..." }（无 apiKeyId 时用 "ApiKey": "<明文>"）
POST https://tokenhub.tencentcloudapi.com/   X-TC-Action: DescribeUsageRankList
  { "Dimension": "model", "MetricType": "tokens", "StartTime": "<now-30d RFC3339>", "EndTime": "<now RFC3339>", "Period": 86400 }
```

窗口映射：

| 窗口 | 来源 | 路由语义 |
| --- | --- | --- |
| `通用 Token Plan[ · 档位]` / `Hy Token Plan[ · 档位]` | `DescribeTokenPlanPersonalPackage`：`PackageStatus=active/used_up`；`TotalCredits`、`TotalUsed`、`CycleCredits`、`CurrentCycle/TotalCycles`、`PrepayInquiryKey` 末段档位（`lite`/`standard`/`pro`/`max`） | **预付余额**：`balance = max(0, TotalCredits - TotalUsed)`、`balanceText`、`unit: "credits"`；`display` 如 `剩余 1,799.5 / 1,980 积分 · 第 1/1 期`；`resetsAt = PeriodEndDate` 或 `ExpireTime`；参与路由 |
| `每日 Token 限额` / `每月 Token 限额` / `总额度 Token 限额` | `DescribeApiKey.QuotaSet[]`：`CycleUnit=d/m/lifetime`、`CycleCredits`、`CycleUsed`、`Status`、`ExpireTime` | `used` 百分比 + `amount`/`limit`/`unit: "tokens"`，日/月限额带 `resetsAt`；`Status=3` 视为已耗尽；参与路由 |
| `近 30 天 Token 用量` | `DescribeUsageRankList.TotalStats`：`TotalToken`、`InputTotalToken`、`OutputTotalToken`、`CacheTotalToken` | `aside: true`，只展示 `输入 X（含缓存 Z） · 输出 Y · 合计 T tokens`，不参与路由 |
| `API Key 限额` | 无 `QuotaSet` 时 | `aside: true`，显示 `未配置 Token 限额（按量付费）`；`QuotaStatus=inactive` 且无配置时显示已耗尽/停用 |
| `Token Plan` 提示 | 个人版 Key 但未检测到生效套餐 | `aside: true`，显示 `未检测到生效中的个人版 Token Plan 套餐` |

其他字段：

- `plan`：生效的个人版套餐名（双套餐用 ` + ` 连接），否则 `按量付费`；
- `user`：优先 `metadata.uin`（或 `ownerUin`），回退 OAuth `openId`；
- `until`：生效套餐最早的 `ExpireTime`（ISO），`renew`: `AutoRenewFlag === 1 ? "auto" : "off"`；
- 成功时 `signIn: "kept"`；取消/网络/权限/格式错误保持 `kept` 并在 `error` 中说明（经过脱敏）；
- OAuth 刷新被拒、缺少 OAuth 登录态或强制刷新后仍为 `AuthFailure.*`：`{ windows: [], error: "TokenHub 登录会话已过期或被注销…", signIn: "expired" }`；
- 仅 API Key 账号：`{ windows: [], error: MISSING_CONTROL_HELP, signIn: "kept" }`，不发网络请求。

示例：

```json
{
  "plan": "通用 Token Plan",
  "user": "100012345678",
  "renew": "auto",
  "until": "2026-12-31T15:59:59.000Z",
  "windows": [
    {
      "name": "通用 Token Plan · Standard",
      "balance": 1799.5,
      "balanceText": "1,799.5",
      "unit": "credits",
      "display": "剩余 1,799.5 / 1,980 积分 · 第 1/1 期",
      "resetsAt": "2026-12-31T15:59:59.000Z"
    },
    {
      "name": "近 30 天 Token 用量",
      "aside": true,
      "unit": "tokens",
      "display": "输入 700,000（含缓存 50,000） · 输出 200,000 · 合计 900,000 tokens"
    }
  ],
  "signIn": "kept"
}
```

> 口径说明：`TotalUsed` 是整个套餐周期累计已用量，接口不提供「本周期已用量」；多周期套餐的 `balance` 为套餐剩余总量，`display` 会同时标出本周期额度与当前期数。个人版套餐共用一把 `sk-tp-...` Key，通用 / Hy 两个系列各自展示自己的积分窗口。

## 6. 模型列表（`provider.models`）

1. 实时列表：`GET {baseURL}/models`（Bearer Key）——标准 Key 用 `/v1/models`，个人版 Key 用 `/plan/v3/models`；返回 `{ object: "list", data: [{ id, object, name, created, status }] }`。
   - `status=offline/maintenance/discontinued/disabled` 跳过；
   - `status=pre-offline` 默认列出并标 `tag: "即将下线"`，可用 `include_pre_offline: false` 隐藏；
   - 默认过滤 Embedding / 图像 / 视频 / 3D / 语音 / 音乐 / 翻译以外的生成类模型；`include_non_chat: true` 时保留；
   - 个人版 Key 的 `/plan/v3/models` 失败时，回退调用 `DescribeTokenPlanPersonalModelList`（`ProductType=personal`、`personal-hunyuan` 合并）；仍失败则按普通失败处理。
2. 元数据补全：
   - 内置目录（`src/vendors/tokenhub/catalog.mjs`）覆盖官方模型列表中的语言模型：上下文、最大输出、推理、图片输入、结构化输出、显示名与常见别名（`glm-5-3` → GLM-5.3、`minimax-m-3-0` → MiniMax-M3、`hy-mt2-*` → Hy-MT3-* 等）；
   - 浏览器登录账号且 `use_control_plane_models: true` 时，调用 `DescribeModelList`（`Limit=100` 分页）补全 `DisplayName`、`ModelSpec.ContextLength` / `MaxOutputToken`、`Tags`（深度思考/图片理解）、`ReleaseAt`，并缓存 5 分钟；
   - 补全失败不影响模型列表返回。
3. 模型字段：

| Magpie 字段 | 来源 |
| --- | --- |
| `id` | `/models` 的 `id`（请求时使用裸 id） |
| `name` | 管控面 `DisplayName` → `/models` 的 `name`（不等于 id 时）→ 内置目录名 → `id` |
| `limit.context` | `ModelSpec.ContextLength` → 内置目录 → 默认 `128000` |
| `limit.output` | `ModelSpec.MaxOutputToken` → 内置目录 → 默认 `8192` |
| `modalities.input` | 内置目录 / 管控面标签（深度思考、图片理解等）；默认 `["text"]` |
| `reasoning` | 内置目录 → 启发式（hy3/4、deepseek-v3/4、glm-5、kimi-k2/3、minimax-m3/4、mimo-v2、step-5 等）→ 管控面标签覆盖 |
| `tool_call` / `temperature` | 默认 `true` |
| `attachment` | 输入包含非文本模态 |
| `structured_output` | 内置目录（支持结构化输出的模型为 `true`） |
| `tag` | `pre-offline` → `即将下线`；个人版 Key → `Token Plan`；`deepseek/...` 原厂直供 → `原厂直供`；最长 16 字符 |
| `release_date` | 管控面 `ReleaseAt` → `/models` 的 `created` |
| `api` | `{ id, url: baseURL, npm: "@ai-sdk/openai-compatible" }` |
| `cost` | 固定为 0（TokenHub 价格按人民币/美元或积分计价，不转换成统一美元价格） |

4. 失败保护：
   - `401` 或业务码 `401001`–`401005`、`403003`：抛出带 `signIn: "expired"` 的错误，消息为 `TokenHub API Key 无效、被禁用或已失效：…`，不包含 Key 明文；
   - 其他错误（5xx、429、402、网络等）：返回上次模型列表副本并设置 `Symbol.for("magpie.fellBack") = true` 与 `Symbol.for("magpie.fellBackWhy")`；
   - 合法空列表返回普通空对象。

## 7. 网关（`auth.loader(getAuth).fetch`）

1. **基础地址**：`metadata.baseURL` → 显式 `plan_base_url`（个人版 Key）或 `base_url` → 按账号 metadata 的站点/地域推导；`sk-tp-...` Key 走 `/plan/v3`，其余走 `/v1`。
2. **URL 固定**：无论宿主/SDK 传入什么 URL，scheme、host、base path 始终来自上述基础地址，只保留端点路径与查询串；可把 `/v1/...` 请求重写到 `/plan/v3/...`，反之亦然；`redirect: "error"` 防止重定向泄露凭证。
3. **请求头**：移除传入的 `Authorization`、`x-api-key`、`api-key`、`x-goog-api-key`、`proxy-authorization`、`Cookie`、`Origin`、`Referer`、`Host`、`Content-Length/Encoding`、逐跳头、`X-Forwarded-*`、`X-Magpie-*`；写入 `Authorization: Bearer <当前 Key>`，保留 `Content-Type`、`Accept`，缺失时补 `User-Agent: magpie-tokenhub/0.1.0`。
4. **请求体映射**（仅 JSON 对象）：
   - `model` 去掉 `tokenhub/` 前缀；
   - `messages[].role: "developer"` → `"system"`；
   - `max_completion_tokens` → `max_tokens`（已有 `max_tokens` 不覆盖，随后删除 `max_completion_tokens`）；
   - 其余字段（`reasoning_effort`、`thinking`、`tools`、`tool_choice`、`response_format`、`stream_options`、`web_search_options` 等）原样透传。
5. **响应**：2xx（包括 SSE）直接返回原始 `Response`，不缓冲、不改写；非 2xx 读取正文后按原状态码与原正文返回，移除失效的 `Content-Length` / `Content-Encoding` / `Transfer-Encoding`，并按规则加 `X-Magpie-Sign-In`。

### 错误映射（TokenHub 6 位业务码）

| 上游情况 | HTTP | `X-Magpie-Sign-In` | 说明 |
| --- | --- | --- | --- |
| 缺少/无效/过期/禁用 API Key（`401001`–`401005`，HTTP 401） | 401 | `expired` | 账号需重新登录 |
| 账号被禁用（`403003`） | 403 | `expired` | 账号需重新登录 |
| 模型服务未开通 / 免费额度耗尽 / 欠费隔离（`401007`、`401008`、`403004`，HTTP 402） | 402 | `kept` | 额度/开通问题，不标记登录失效 |
| 套餐禁用（`403001`）、模型无权（`403002`）、IP 白名单（`403005`）、工具未订阅（`403006`） | 403 | `kept` | 保留厂商正文 |
| 限流（`429001`–`429006`，`code` 可能为数字，带 `Retry-After`） | 429 | `kept` | 交给 Magpie 限流/故障转移 |
| 请求错误（`400001`–`400006`、`401006`）、内容安全（`451001`）、会话失效（`410001`）、请求过大（`413001`）、上游 5xx | 原状态码 | 不设置 | 原样返回厂商错误 |
| 无法连接上游 / 上游重定向 | 502 | 不设置 | JSON `upstream_unreachable`，消息已脱敏 |
| 调用方取消 | — | — | 保留 `AbortError` |
| 读取账号失败 | 500 | 不设置 | JSON `auth_unavailable` |
| 基础地址配置无效 | 500 | 不设置 | JSON `invalid_base_url` |

Anthropic 路径（`/v1/messages` 或 `/plan/anthropic/v1/messages`）的错误体没有业务码：401 一律 `expired`，403/429 为 `kept`。本插件默认以 `@ai-sdk/openai-compatible`（Chat Completions）暴露模型；`loader.fetch` 也可以转发 `/responses`、`/messages`，但未声明专用 SDK 与能力矩阵。

## 8. 配置项

### 供应商开关（`auth.options` 与 `package.json` `magpie.options`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `use_control_plane_models` | `true` | 浏览器登录账号通过 `DescribeModelList` 补全模型目录（5 分钟缓存） |
| `show_usage_stats` | `true` | 额度卡片展示近 30 天 Token 用量（`aside: true`，仅展示） |
| `include_pre_offline` | `true` | 列出 `pre-offline` 模型并标注“即将下线” |
| `include_non_chat` | `false` | 同时列出 Embedding/图像/视频/语音等非对话模型 |

### 高级选项（插件 options / `plugins.json` 的 `options` / OpenCode 第二参数）

| 键（兼容别名） | 默认 | 说明 |
| --- | --- | --- |
| `site` | `cn` | 站点：`cn` 中国站 / `intl` 国际站；决定数据面主域、控制台与 OAuth 门户 |
| `region` | `cn` 默认 `gz`，`intl` 默认 `sg` | 接入地域：`gz` 广州 / `sg` 新加坡；`intl` 另支持 `us` 硅谷 |
| `base_url` / `baseURL` | 由站点+地域推导（如 `https://tokenhub.tencentmaas.com/v1`） | 标准 Key 推理与 `/models` 地址；必须 `https://`（回环测试允许 `http://`），不能含账号密码、查询串、片段 |
| `plan_base_url` / `planBaseURL` | `<同 host>/plan/v3` | 个人版 Token Plan Key 的推理与 `/models` 地址，校验规则同上 |
| `console_base_url` / `consoleBaseURL` | 由站点决定（`https://console.cloud.tencent.com` / `https://console.tencentcloud.com`） | 仅用于 `keysUrl` 等展示链接与测试 |
| `api_endpoint` / `apiEndpoint` | `https://tokenhub.tencentcloudapi.com` | 腾讯云 TokenHub 管控面地址（TC3 签名），测试可指向本地 HTTP |
| `cam_endpoint` / `camEndpoint` | `https://cam.tencentcloudapi.com` | `cam:GetUserAppId` 地址（仅登录时尽力查询身份） |
| `api_version` / `apiVersion` | `2026-03-22` | TokenHub 云 API 版本 |
| `api_region` / `apiRegion` | 由站点+地域推导（`ap-guangzhou` / `ap-singapore` / `na-siliconvalley`） | 云 API 地域；Key 按地域分池，自动发现使用该地域查询 Key 列表 |
| `timeout_ms` / `timeoutMs` | `20000`（1000–120000） | 单次模型/额度/发现/换取请求超时 |
| `login_timeout_ms` / `loginTimeoutMs` | `300000`（30000–900000） | 等待浏览器 OAuth 回调的最长时间（兼容别名 `browser_login_timeout_ms`） |
| `prefer_plan_key` / `preferPlanKey` | `true` | 自动发现时优先尝试个人版 Token Plan 共享 Key |
| `browser_path` / `browserPath` | `""`（自动查找） | 浏览器 OAuth 登录使用的系统 Chromium；也可用环境变量 `TOKENHUB_BROWSER_PATH` / `TOKENHUB_BROWSER` / `MAGPIE_BROWSER_PATH` |
| `oauth_app_id` / `oauthAppId` | 按站点默认（见上表） | 自定义 OAuth 应用 id（正整数） |
| `oauth_auth_url` / `oauthAuthUrl` | 按站点默认 | OAuth 授权页地址 |
| `oauth_backend` / `oauthBackend` | 按站点默认 | OAuth 后端基址（回调中转与换取接口所在域） |
| `oauth_callback_path` / `oauthCallbackPath` | `/cli/auth` | 授权回调中转路径 |
| `oauth_token_prefix` / `oauthTokenPrefix` | `/cli` | 换取/刷新接口前缀；可为空串（接口挂在后端根下） |
| `oauth_lang` / `oauthLang` | `cn` 为 `zh-CN`，`intl` 为 `en-US` | 授权页语言 |
| `oauth_landing_url` / `oauthLandingUrl` | `https://cloud.tencent.com` / `https://www.tencentcloud.com` | 回调成功后浏览器落地页 |

测试注入（非用户配置）：`fetchImpl`、`now`、`client`、`oauthPortStart`、`oauthPortCount`（`magpie plugin options` 的配置会同时传给同一包里的两个 provider，各自只读取自己认识的键）。

选项读取优先级：代码默认值 < `input.magpie.options` / `input.magpie.option`（对象、`options(provider)` 或 `option(provider, key)` 函数形态）< 插件第二参数 `options`。

### 登录保存的 metadata

```json
{
  "loginMethod": "browser",
  "site": "cn",
  "region": "gz",
  "oauth": {
    "openId": "oid-...",
    "accessToken": "at-...",
    "refreshToken": "rt-...",
    "expiresAt": 1798000000
  },
  "cloud": {
    "secretId": "temp-secret-id",
    "secretKey": "temp-secret-key",
    "token": "temp-token",
    "expiresAt": 1798000000
  },
  "uin": "100012345678",
  "ownerUin": "100012345678",
  "appId": "1250000000",
  "apiKeyId": "key-...",
  "apiKeyName": "magpie-key",
  "apiKeyType": "api_key",
  "planSeries": "common",
  "consoleCookie": "skey=...; uin=...; ..."
}
```

`consoleCookie` 为浏览器 OAuth 登录时捕获的腾讯云登录页 Cookie（按登录页域名过滤，仅方式一/二产生）；OAuth 令牌与临时凭证仍按第 4 节续期。

- 方式一：`apiKeyId/apiKeyName/apiKeyType` 来自自动发现；若是个人版 Key，`apiKeyType: "personal_plan"` 且 `planSeries` 为 `common` 或 `hy`。
- 方式二：没有 `apiKeyId/apiKeyName`，`apiKeyType` 由输入 Key 前缀决定。
- 方式三：metadata 为空对象。
- `expiresAt` 均为 Unix 秒；`oauth` / `cloud` 会随临时凭证续期更新并写回。`plugin-auth.json` 权限由 Magpie 维护（600）。

## 9. 测试与验证

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm run test:tokenhub    # 76 项
npm test                 # 全包 166 项：165 通过、1 项 DTMaaS 真实浏览器测试跳过
```

TokenHub 测试分布：

| 文件 | 覆盖内容 |
| --- | --- |
| `test/tokenhub/plugin.test.mjs`（12） | 入口导出、元数据限制、config、三种登录方式声明、仅 Key 本地校验、选项热读取、站点/地域/OAuth 门户归一化、URL 校验与固定、`baseURLOf`、loader、`provider.models` 空态 |
| `test/tokenhub/oauth.test.mjs`（14） | 授权 URL 嵌套结构、回调参数归一化、回环服务的成功/错误 state/缺令牌/换取失败/超时/取消/端口耗尽、`get_temp_cred` 与 `refresh_user_token`、临时凭证续期矩阵 |
| `test/tokenhub/cloud.test.mjs`（12） | 与官方 SDK 一致的 TC3 固定向量、云 API 调用与错误分类、CAM 身份查询、Key 候选排序、Key 列表分页、`DescribeApiKey` 明文、自动发现（个人版优先/回退标准 Key/跳过禁用与验证失败/无 Key 提示/脱敏） |
| `test/tokenhub/models.test.mjs`（11） | `/models` 请求与错误分类、内置目录补全、管控面字段合并、非对话与状态过滤、Token Plan 标签、`buildProviderModels`、`listModelsForAccount`、`provider.models` 缓存/失效标记/Plan Key 路径/热开关 |
| `test/tokenhub/quota.test.mjs`（13） | 数值/时间/档位格式化、个人版套餐与 API Key 限额映射、`usageFromData` 边界、仅 Key 指引、TC3 签名调用、OAuth 续期与持久化、缓存复用、强制刷新重试、刷新被拒/云 API 持续认证失败、权限/网络错误、Plan Key 跳过 Key 详情、脱敏 |
| `test/tokenhub/gateway.test.mjs`（9） | 请求头清洗、模型前缀与请求体映射、业务码 `X-Magpie-Sign-In` 表、响应透传、URL 固定、流式原始透传、Plan/标准基础地址切换、账号切换、错误与取消 |
| `test/tokenhub/integration.test.mjs`（5） | 本地 HTTP 模拟 OAuth 门户/后端、TC3 云 API、数据面 `/v1` 与 `/plan/v3` 的端到端（注入模拟浏览器启动器）：插件拉起浏览器→回环回调→捕获 `consoleCookie`→Plan Key 自动发现→额度→模型→流式/非流式网关→无效 Key→故障回退；手动 Key + OAuth；标准 Key 自动发现；无可用 Key；换取失败 |

真实环境验证记录：

- **真实接口探测（2026-12-22）**：
  - `GET https://tokenhub.tencentmaas.com/v1/models` 与 `https://tokenhub.tencentcloudmaas.com/v1/models` 未带鉴权返回 `401`，错误体为 `{ error: { type: "authentication_error", code: "401001", message / message_zh / request_id } }`；携带无效 Bearer Key 返回 `401002`；
  - `GET https://tokenhub.tencentmaas.com/plan/v3/models` 存在（GET 允许，POST 405），无效 Key 返回 `401002`；`POST /plan/v3/chat/completions` 与 `POST /plan/anthropic/v1/messages` 返回标准 401 错误；
  - `POST https://thcli-cn.tencentmaas.com/cli/get_temp_cred` 对无效 access token 返回 `502` + `{"Error":{"Code":"FailedOperation","Message":"...user access token error or expire..."}}`；`/cli/refresh_user_token` 对无效 refresh token 返回 `FailedOperation.RefreshTokenError`；
  - 用占位 SecretId/SecretKey 按本插件算法签名调用 `https://tokenhub.tencentcloudapi.com`（`X-TC-Action: DescribeApiKeyList`，`X-TC-Version: 2026-03-22`，`X-TC-Region: ap-guangzhou`）返回 `AuthFailure.SecretIdNotFound`，证明 TC3 签名格式被服务端接受；固定向量与 `tencentcloud-sdk-nodejs-common` 的 `sign3()` 一致。
- **真实 Magpie 0.1.7042 隔离沙箱验证**（独立临时 `HOME`/XDG + 本地模拟 OAuth/管控面/数据面）：
  - `magpie plugin list --json` 显示本地包 `provides: ["dtmaas", "tokenhub"]`；
  - `magpie plugin options dtmaas` 同时列出两个 provider 的开关（`dtmaas` 3 项、`tokenhub` 4 项，`include_non_chat` 共享）；
  - `printf '1\n' | magpie plugin login tokenhub` 打开模拟授权页并完成回环回调，输出 `✓ signed in to 腾讯云TokenHub · its models are tokenhub/<model>`，临时浏览器标签页跳到模拟落地页；
  - `plugin-auth.json` 中 `tokenhub` 账号保存了 `type: "api"`、`key: sk-pw-...`、`metadata.{loginMethod, site, region, oauth, cloud, uin, ownerUin, appId, apiKeyId, apiKeyName, apiKeyType: "personal_plan", planSeries}`；
  - `magpie quota tokenhub --json` 返回 `plan: "通用 Token Plan"`、`通用 Token Plan · Standard`（`balance: 1799.5`、`balanceText: "1,799.5"`、`display` 带期数、`resetsAt`）与 `近 30 天 Token 用量`（`aside: true`）；
  - `magpie provider models tokenhub` 刷新出 `tokenhub/glm-5.3 GLM-5.3 (control)`、`tokenhub/tc-code-latest Auto (control)`、`tokenhub/hy4 Hy4`；
  - `magpie provider test tokenhub glm-5.3` 与 `hy4` 均返回 `✓ chat`。

## 10. 已知限制

- **浏览器登录**：浏览器 OAuth 登录由插件拉起系统 Chromium（CDP）并同时保存 `metadata.consoleCookie`；找不到系统 Chromium 或缺少 WebSocket 时可改用「TokenHub API Key（仅模型与推理）」。
- **OAuth 门户外置**：默认复用 THCLI 的公开 OAuth 应用与回调中转（`thcli-cn.tencentmaas.com` / `thcli-intl.tencentmaas.com`）。如果腾讯调整该应用、回调白名单或后端路径，需要同步更新或通过 `oauth_*` 选项接入自己的 OAuth 应用；本插件无法自行完成腾讯云授权码换取令牌，依赖该 OAuth 后端的 `get_temp_cred` / `refresh_user_token` 契约。
- **管控面接口稳定性**：`DescribeTokenPlanPersonalPackage`、`DescribeTokenPlanPersonalApiKey`、`DescribeTokenPlanPersonalApiKeySecret`、`DescribeTokenPlanPersonalModelList` 属于 TokenHub 产品较新的接口，官方 SDK 版本可能尚未收录全部类型；接口字段变化时需同步 `src/vendors/tokenhub/cloud.mjs` 与 `quota.mjs`。
- **不创建 API Key**：自动发现只读取并验证已有 Key；没有可用 Key 时登录失败并提示改用方式 2 或在控制台创建。候选 Key 名称排序（`magpie` / `opencode` / `thcli` / `default`）只是尝试顺序，不代表更高信任，每个 Key 都会实际请求 `/models` 验证。
- **个人版 Token Plan**：每账号只有一把共享 Key，通用与 Hy 套餐共用；若共享 Key 被停用、额度耗尽或验证失败，会回退到标准 API Key；企业版 Token Plan 尚未映射到额度窗口。
- **额度口径**：`TotalUsed` 是套餐累计已用，不提供本周期已用量；多周期套餐的 `balance` 是套餐剩余总量，当前周期实际可用量以 `CycleCredits` 与本周期消耗为准。`DescribeUsageRankList` 的统计窗口为滚动近 30 天，不是自然月；缓存 Token 是输入 Token 的子集。
- **API Key 地域与站点**：Key 与站点/地域绑定，跨站点 Key 无法通过 `/models` 验证；国际站个人版 Token Plan 仅在新加坡提供，中国站仅广州提供。同一账号重新登录会覆盖同一 `accountId`（优先 `uin`，否则 OAuth `openId`）的记录。
- **模型目录**：`/plan/v3/models` 未在官方文档中明确承诺，失败时会回退 `DescribeTokenPlanPersonalModelList`；内置目录未覆盖所有视觉/语音/向量模型，未知模型使用默认 `128000 / 8192` 与启发式能力；`tool_call` 统一按 `true` 处理；不写入 `cost`（TokenHub 价格有人民币与积分/美元口径，无法安全换算）。
- **网关**：2xx/SSE 原样透传，不改写 `reasoning_content` 等字段；流式请求中途的 SSE 错误帧原样透传给 Agent；`/plan/anthropic` 未作为独立基础地址暴露（默认 Chat Completions 兼容层）。
- **续期持久化**：刷新后的临时凭证优先通过 `client.auth.set` 写回账号；若宿主不提供该方法，仅保存在当前插件进程的缓存中，重启后会再次刷新（只要 RefreshToken 仍有效）。
- **仅 API Key 账号**：没有 OAuth 登录态，无法读取 Token Plan 积分、Key 限额与用量；需重新登录选择方式 1 或 2。

## 非对话模型过滤与续期锁（2026-12-30）

- 过滤规则新增 `-vision-video`（`hunyuan-turbos-vision-video-*`）与 `decision`/`ocr` 段（`hy-decision-v0.1-flash` 等），真机目录由 55 降为 53。
- OAuth/临时凭证续期（`cloudStateFor` 与 `quota.mjs` 的 `loadCredential`）走共享 `client.auth.lock` 账号锁，锁内重读最新 `metadata.oauth` 再刷新，避免多宿主并发 `refresh_user_token` 互相作废。
