# 多厂商插件开发说明

本文说明 **大模型插件提供商**（npm 包 `opencode-llm-providers`）从单厂商插件升级为多厂商插件包后的架构、共享基础设施、各厂商模块边界、新增厂商流程、测试与发布清单。

- 用户文档与快速开始见 [README.md](../README.md)
- DTMaaS 历史开发/验证记录见 [vendors/dtmaas-development.md](./vendors/dtmaas-development.md)（路径已迁移到 `src/vendors/dtmaas/`，其余内容保持原样）
- TokenHub 详细接口、字段、错误矩阵与限制见 [vendors/tokenhub.md](./vendors/tokenhub.md)
- 智谱开放平台 / 清言用户文档见 [vendors/zhipu.md](./vendors/zhipu.md)，历史架构与协议实测见 [vendors/zhipu-development.md](./vendors/zhipu-development.md)
- 阿里云百炼用户与开发文档见 [vendors/bailian.md](./vendors/bailian.md)

---

## 1. 多厂商模型

Magpie 加载一个插件包时，会把入口模块 `main`（本包为 `opencode.mjs`）导出的**每个函数**都当作一个插件函数调用；每个函数返回各自的 `config` / `auth` / `provider` 钩子，并以 `auth.provider` 作为 provider id 注册。因此「同一款插件支持多个厂商」在 Magpie 里的正确形态是：

```text
一个 npm 包（opencode-llm-providers / 大模型插件提供商）
└── opencode.mjs
    ├── DtmaasPlugin        -> auth.provider = "dtmaas"       -> 模型 dtmaas/<model>
    ├── TokenhubPlugin      -> auth.provider = "tokenhub"     -> 模型 tokenhub/<model>
    ├── ZhipuPlugin         -> auth.provider = "zhipuai"      -> 模型 zhipuai/<model>
    ├── ZhipuQingyanPlugin  -> auth.provider = "zhipu-qingyan" -> 模型 zhipu-qingyan/<model>
    └── BailianPlugin       -> auth.provider = "bailian"      -> 模型 bailian/<model>
```

这样做的好处：

- 用户只安装、升级、启用/禁用一个包，就能管理多个厂商账号；
- 每个 provider 有独立账号空间（`plugin-auth.json` 中以 provider id 为键）、独立模型清单、额度卡片与并发限制；
- 各 provider 可以自由选择自己的登录方式（Cookie/CDP、OAuth 回环、粘贴凭证、仅 API Key），互不影响；
- 新增厂商只需新增一个 `src/vendors/<id>/` 目录与一个导出函数，不改动既有厂商。

入口规则：

| 文件 | 角色 | 导出约束 |
| --- | --- | --- |
| `opencode.mjs`（`package.json#main`） | Magpie / OpenCode 1.x | **只能导出插件函数**（当前 5 个：`DtmaasPlugin`、`TokenhubPlugin`、`ZhipuPlugin`、`ZhipuQingyanPlugin`、`BailianPlugin`）；任何非函数导出都会被 OpenCode 1.x 拒绝 |
| `opencode2.mjs`（`exports["."]`） | OpenCode 2.x 桥接 | 默认导出 `{ id, setup(ctx) }`；与 `magpie-community/plugins` 的 `scripts/opencode2.mjs` 字节一致，它会自动枚举 `opencode.mjs` 的所有插件函数 |
| `index.mjs` | 测试 / 文档 / 脚本入口 | 可导出函数、`_internal`（dtmaas）、`_tokenhub`、`_zhipu`、`_qingyan`、`_bailian`、默认导出 `DtmaasPlugin` |

## 2. 目录与模块边界

```text
src/
├── shared/                          # 与具体厂商无关、可被多个厂商复用的基础设施
│   ├── util.mjs                     # isObject / toNumber / sanitizeMessage / firstDefined / requestSignal / jsonError / readJsonSafe
│   ├── url.mjs                      # normalizeBaseURL / endpointSuffix / resolveTargetURL（URL 固定）
│   ├── options.mjs                  # collectProviderOptions：读取 Magpie options/option 对象与函数形态
│   ├── gateway.mjs                  # STRIP_HEADERS / requestHeaders / stripModelPrefix / mapGatewayBody / readRequest
│   └── tencent/
│       ├── tc3.mjs                  # TC3-HMAC-SHA256 签名、cloudApiCall、TencentCloudApiError、cam:GetUserAppId
│       └── oauth.mjs                # 腾讯云 OAuth 授权 URL、回环服务、get_temp_cred、refresh_user_token、ensureTencentCloudCredential
└── vendors/
    ├── dtmaas/                      # 蚂蚁数科 DTMaaS
    │   ├── constants.mjs            # ID / NAME / BASE / CONSOLE_BASE / ICON / 开关规格
    │   ├── auth.mjs, config.mjs, http.mjs
    │   ├── browser.mjs              # 系统 Chromium 查找/启动、CDP Cookie 捕获、清理
    │   ├── console.mjs              # 控制台 Key 列表、候选排序、Key 验证
    │   ├── models.mjs, quota.mjs, gateway.mjs, index.mjs
    └── tokenhub/                    # 腾讯云 TokenHub
        ├── constants.mjs            # ID / NAME / 图标 / 站点与地域表 / 云 API 与 OAuth 默认值 / 开关规格
        ├── auth.mjs                 # keyOf / keyTypeOf / oauthOf / cloudOf / siteOf / regionOf
        ├── config.mjs               # 选项归一化、portalForSite、baseURLOf、resolveTargetURL、cloudContextOf
        ├── http.mjs                 # TokenhubError、TokenHub 错误体解析与脱敏
        ├── catalog.mjs              # 内置语言模型规格、token 数量解析、非对话过滤、推理启发式
        ├── cloud.mjs                # 管控面：Key 列表/详情、个人版套餐/共享 Key/模型、用量排行、模型目录、自动发现
        ├── models.mjs               # 数据面 /models、管控面补全、模型归一化与失败回退
        ├── quota.mjs                # usageFromData、formatAmount、parseTime、readUsage
        ├── gateway.mjs              # loader.fetch：URL 固定、鉴权注入、错误码 → X-Magpie-Sign-In
        └── index.mjs                # TokenhubPlugin 工厂、三种登录、loader、usage、models
    └── zhipu/                       # 智谱套件（保留原 opencode-zhipu-auth 的 src 相对布局）
        ├── common.mjs               # 智谱套件共享工具（JWT 解码、SSE、脱敏、jsonResponse 等）
        ├── index.mjs                # 聚合 ZhipuPlugin / ZhipuQingyanPlugin，导出 _zhipu / _qingyan
        ├── zhipu/                   # 智谱开放平台（provider id: zhipuai）：constants/models/gateway/quota/plugin
        └── qingyan/                 # 智谱清言网页版（provider id: zhipu-qingyan）：constants/sign/cookies/http/auth/models/prompt/stream/chat/browser/plugin
    └── bailian/                     # 阿里云百炼（provider id: bailian）
        ├── constants.mjs            # ID/NAME/图标/站点/地域（含云地域码与旧版公共域名）/默认选项/开关
        ├── auth.mjs                 # Key 类型（sk- / sk-sp- / st-）、AccessKey 校验、metadata 读取
        ├── config.mjs               # 站点/地域/workspace_id/base_url 端点推导、URL 固定
        ├── http.mjs                 # BailianError、OpenAI/DashScope 双错误体解析、脱敏
        ├── catalog.mjs              # 内置模型规格（Qwen/第三方）、非对话过滤
        ├── models.mjs               # 官方 /api/v1/models 分页、Coding /v1/models、归一化与回退
        ├── aliyun.mjs               # 阿里云 RPC HMAC-SHA1 签名、BSS QueryAccountBalance
        ├── quota.mjs                # Coding Plan 限额说明、账户余额窗口、readUsage
        ├── gateway.mjs              # loader.fetch：URL 固定、Bearer 注入、错误码 → X-Magpie-Sign-In
        └── index.mjs                # BailianPlugin 工厂、两种 API Key 登录、loader、usage、models
```

依赖方向（只允许向下）：

```text
vendors/<id>/index.mjs
  ├── vendors/<id>/{config,cloud,models,quota,gateway,oauth}.mjs
  ├── shared/{options,url,gateway,util}.mjs
  └── shared/tencent/{tc3,oauth}.mjs

vendors/dtmaas/*  ──► shared/{options,url,gateway,util}.mjs
```

- `src/shared/` 不反向依赖任何 vendor；`shared/tencent/oauth.mjs` 只从 `vendors/tokenhub/constants.mjs` 引入 OAuth 回环端口与安全窗口常量（若后续其它腾讯云厂商复用，可把这些常量迁入 `shared/tencent/constants.mjs`）。
- `dtmaas` 与 `tokenhub` 的 `collectRawOptions` 走 `shared/options.mjs`（各自传入 `providerId` 与 `optionKeys`）；`zhipu` 套件保留原 `opencode-zhipu-auth` 自己的选项解析（`resolveZhipuOptions` / `resolveQingyanOptions`），同样支持 `input.magpie` 与第二参数。Magpie 的 `plugin options` 以一个对象传给整个包，各 provider 只读取自己认识的键；`include_non_chat` 同时被 `dtmaas` 与 `tokenhub` 使用且语义一致。
- `package.json#magpie.options` 的默认值是五个 provider `auth.options` 默认值的并集（共 8 个键），测试会校验并集一致；`zhipu` 的两个键为 `use_live_models`、`auto_delete_conversations`，`bailian` 只声明 `include_non_chat`（与 `dtmaas`、`tokenhub` 共用同一语义）。

## 3. 共享基础设施

### 3.1 通用工具（`shared/util.mjs`）

- `sanitizeMessage(value, secrets, maxLength=420)`：替换显式 secrets、`sk-...`、`AKID...`，压缩空白并截断；所有厂商错误信息输出前都必须调用。
- `isObject` / `toNumber` / `firstDefined` / `requestSignal` / `jsonError` / `readJsonSafe`：dtmaas 的 `http.mjs` 重新导出这些函数，保持原有导入路径与测试不变。

### 3.2 URL 校验与网关 URL 固定（`shared/url.mjs`）

- `normalizeBaseURL(value, label, fallback)`：只允许 `https://` 与本机回环 `http://`；拒绝 URL 内嵌账号密码；去掉查询串与片段。
- `resolveTargetURL(input, baseURL, { extraPrefixes })`：把宿主/SDK 传入的任意 URL 重写到配置的基础地址，仅保留端点后缀与查询串：`/chat/completions`、`/completions`、`/models`、`/embeddings`、`/responses`、`/messages` 等。DTMaaS 传入 `["/compatible-mode/v1", "/api/paas/v4", "/v1"]`；TokenHub 传入 `["/plan/v3", "/plan/anthropic/v1", "/plan/anthropic", "/compatible-mode/v1", "/v1"]`。
- 任何情况下 scheme/host/base path 都来自配置值，凭证不会发往调用方地址。

### 3.3 选项读取（`shared/options.mjs`）

`collectProviderOptions(input, explicitOptions, { providerId, optionKeys })` 兼容：

1. `input.magpie.options` 对象或 `options(providerID)` 函数；
2. `input.magpie.option` 对象、`option(providerID, key)` 或 `option(providerID)` 函数；
3. 插件函数第二参数（OpenCode / 旧版 Magpie / 测试注入）。

优先级：代码默认值 < 宿主选项 < 第二参数。每次 hook 调用都重新读取，Provider 编辑器里的开关在下一次模型刷新/额度读取时生效。

### 3.4 网关公共部分（`shared/gateway.mjs`）

- `requestHeaders(request, apiKey, userAgent)`：移除旧凭证（`authorization` / `x-api-key` / `api-key` / `x-goog-api-key` / `proxy-authorization`）、`cookie` / `origin` / `referer` / `host` / `content-length` / `content-encoding` / 逐跳头 / `x-forwarded-*` / `x-magpie-*`，注入 `Authorization: Bearer <当前 Key>`，保留调用方 `User-Agent` 或补默认值。
- `stripModelPrefix(model, providerId)` 与 `mapGatewayBody(bodyText, providerId)`：去掉 `<provider>/` 前缀、`developer` → `system`、`max_completion_tokens` → `max_tokens`（已有 `max_tokens` 不覆盖）。只处理 JSON 对象，其余原样透传。
- 各厂商仍保留自己的 `classifySignIn` / `handleResponse` / `gatewayFetch`（错误码映射、配置解析、消息文案不同）。

### 3.5 腾讯云 TC3 与 OAuth（`shared/tencent/`）

`tc3.mjs`：

- `tc3Authorization({ secretId, secretKey, host, path, payload, timestamp, service })`：规范请求只签 `content-type;host`（与官方 SDK `sign3()` 一致），返回 `Authorization: TC3-HMAC-SHA256 Credential=.../tc3_request, SignedHeaders=content-type;host, Signature=...`；
- `cloudApiCall(...)`：POST JSON 到云 API，带 `X-TC-Action` / `X-TC-Timestamp` / `X-TC-Version` / `X-TC-Region` / `X-TC-Token`（临时凭证时）；解析 `{ Response: { ... } }`，把 `Response.Error.Code` 映射为 `TencentCloudApiError.kind`：`cloud_auth`（`AuthFailure.*`，不含 `UnauthorizedOperation`）、`cloud_permission`（`UnauthorizedOperation` / `AuthFailure.UnauthorizedOperation`）、`not_found`（`ResourceNotFound*`）、`invalid_request`（`InvalidParameter*`）、`rate_limit`（`RequestLimitExceeded*`）、`upstream`（`InternalError*` / `FailedOperation*`）、`cloud_error`；
- `fetchTencentAccountIdentity(...)`：调用 `cam:GetUserAppId`（Version `2019-01-16`，Region `ap-guangzhou`，Service `cam`）。

`oauth.mjs`：

- `buildOAuthAuthorizeUrl(portal, { state, port, site })`：外层 `redirect_url` 指向 `oauth_backend + callbackPath`，内层 `redirect_url=http://localhost:<port>`；
- `tokenBaseOf(portal)` / `callbackUrlOf(portal)`；
- `getTempCred` / `refreshUserToken`：POST JSON，自动附 `TraceId`；识别 `Error.Code` / `Error.Message`，`RefreshTokenError` → `oauth_expired`，`user access token error or expire` → `oauth_access`；
- `beginOAuthLogin(...)`：只监听 `127.0.0.1`（端口从 9000 起扫描 100 个，测试可设 `portStart: 0`），处理回调、校验 `state`、换取临时凭证、302 落地、超时/取消/关闭时销毁连接；`promise` 解析为 `{ token, credential }`；
- `ensureTencentCloudCredential({ oauth, cloud, site, portal, force }, { fetchImpl, timeoutMs, signal, now, cache })`：按第 4 节规则续期并返回 `{ oauth, cloud, changed }`。

## 4. TokenHub 登录与续期流程

```mermaid
flowchart TD
  A["authorize(method 1)"] --> B["beginOAuthLogin：127.0.0.1 回环服务 + state"]
  B --> C["返回 url 给 Magpie 打开腾讯云授权页"]
  C --> D["浏览器完成登录 → OAuth 后端 → localhost 回调"]
  D --> E{"state 一致？"}
  E -- 否 --> E1["400，不兑换令牌，继续等待"]
  E -- 是 --> F["POST /cli/get_temp_cred → 临时 CAM 凭证"]
  F --> G["cam:GetUserAppId（尽力）"]
  G --> H{"个人版 Token Plan active？"}
  H -- 是 --> I["共享 Key 接口 + Secret + GET /plan/v3/models"]
  I -- 验证通过 --> S["success：key + metadata(oauth, cloud, apiKeyType=personal_plan)"]
  I -- 无/失败 --> J
  H -- 否 --> J["DescribeApiKeyList → 排序 → DescribeApiKey 明文 → GET /v1/models"]
  J -- 验证通过 --> S2["success：key + metadata(api_key)"]
  J -- 全部失败 --> X["failed（不保存，错误脱敏截断 500）"]
```

`auth.usage` / `provider.models` 读取临时凭证的流程：

```mermaid
flowchart TD
  A["ensureTencentCloudCredential"] --> B{"metadata.cloud 或缓存剩余 > 20 分钟且非 force？"}
  B -- 是 --> Z["直接使用"]
  B -- 否 --> C{"access token 缺失或剩余 < 5 分钟？"}
  C -- 是 --> D["POST /cli/refresh_user_token"]
  C -- 否 --> E["POST /cli/get_temp_cred"]
  D --> E
  E -- "oauth_access（access token 被拒）" --> D2["刷新 access token 后重试一次"]
  D2 --> E2["POST /cli/get_temp_cred"]
  E --> F["更新 metadata.oauth / metadata.cloud + 写缓存"]
  E2 --> F
  F --> G["client.auth.set 持久化（保留 type/key/accountId）"]
```

- `auth.usage` 并行调用 `DescribeTokenPlanPersonalPackage` × 2、`DescribeApiKey`（仅标准 Key）、`DescribeUsageRankList`（`show_usage_stats` 开启时）；若任一返回 `cloud_auth`，强制刷新临时凭证一次后全部重试；重试后仍 `cloud_auth` → `signIn: "expired"`；其它单个接口失败只丢弃对应窗口。
- `provider.models` 的管控面补全（`DescribeModelList`）走同一个 `cloudStateFor`，5 分钟进程内缓存；补全失败不影响主模型列表；模型列表本身 `401`/`4010xx`/`403003` 才抛 `signIn: "expired"`。

## 5. 智谱套件（zhipuai / zhipu-qingyan）接入说明

智谱实现整体复制自 `packages/zhipu` 的 `src/`，在 `src/vendors/zhipu/` 下保留原相对目录结构：

- `common.mjs` 与 `zhipu/`、`qingyan/` 之间的 `../common.mjs` 导入**无需修改**；
- `src/vendors/zhipu/index.mjs` 聚合两个插件函数，并把原来的 `_internal` 重命名为 `_zhipu`，避免与根入口 `_internal`（dtmaas）冲突；`_qingyan` 名称保持不变；
- 根入口 `index.mjs` 导出 `_zhipu`、`_qingyan`；`opencode.mjs` 增加 `ZhipuPlugin`、`ZhipuQingyanPlugin`；
- 测试从 `packages/zhipu/test/` 移到 `test/zhipu/`，只调整入口导入（`../../index.mjs`、`../../opencode.mjs`、`../../opencode2.mjs`）与包级断言（导出 4 个函数、`pluginsOf(opencode).length === 4`），行为测试未改；
- 两个 provider id（`zhipuai`、`zhipu-qingyan`）、模型前缀、`plugin-auth.json` 账号记录与登录方式保持不变，已有智谱账号可直接复用；
- 本项目整体按 MITNC-1.0 分发；`src/vendors/zhipu/` 来自原 MIT 许可的 `opencode-zhipu-auth`，保留其上游版权与 MIT 许可声明（`docs/vendors/zhipu-LICENSE`）。

| 关注点 | 智谱开放平台（`zhipuai`） | 智谱清言网页版（`zhipu-qingyan`） |
| --- | --- | --- |
| 登录方式 | API Key（登录时轻量校验 `/models`，认证失败才拒绝） | 系统 Chromium CDP 捕获非访客 `chatglm_refresh_token`；或粘贴 Cookie / refresh_token |
| 凭证 | `type: "api"` + `key` | `type: "oauth"` + `access` / `refresh` / `expires`（自动轮换与续期） |
| 额度 | 开放平台账户余额 + Coding Plan / Key 配额窗口（5 小时 / 每周 / MCP / Token） | 清言 `user/info` 积分余额（原始积分，不除以 100）、Token 额度、会员等级；`auth.checkin` 每日签到 |
| 模型 | 19 个内置 GLM 模型，思考档位、结构化输出、多模态 | 内置普通网页对话（4）+ Agent 任务/AgentMore/引擎（9），登录后合并 `available_models_v2` 实时目录 |
| 网关 | URL 固定、请求体映射、流式透传、错误码标记 | 提示词信封协议、SSE 转换 OpenAI 格式、工具调用信封解析、临时会话清理（`auto_delete_conversations`） |
| 测试 | `test/zhipu/zhipu.test.mjs`（20） | `qingyan-core`（20）、`qingyan-agent`（11）、`qingyan-gateway`（13）、`qingyan-auth`（17） |
| 集成 | `test/zhipu/integration.test.mjs`（2）：本地模拟开放平台与清言服务端 | 同左 |

智谱的浏览器登录使用它自己的 `src/vendors/zhipu/qingyan/browser.mjs`（系统 Chromium + CDP 读取 Cookie），与 dtmaas 的 `src/vendors/dtmaas/browser.mjs` 相互独立；两者都采用一次性临时 profile、回环 DevTools 端口和登录后清理。共享代码只在多个厂商需要同一能力时才下沉到 `src/shared/`，本次合并保持智谱模块原样以降低回归风险。

### 5.1 阿里云百炼（bailian）接入说明

百炼实现位于 `src/vendors/bailian/`，采用与 `dtmaas` / `tokenhub` 相同的工厂与钩子结构，但额度模型不同：

- **登录**：两种 `api` 方式——只填百炼 API Key，或 API Key + 阿里云 AccessKey（可选，仅用于 BSS 账户余额）。Key 类型按前缀识别：`sk-sp-...` → Coding Plan / Token Plan（默认走 `coding.dashscope.aliyuncs.com/v1`）；`st-...` 临时 Key；其余 `sk-...` 按量付费（默认 `dashscope.aliyuncs.com/compatible-mode/v1`，或 `{WorkspaceId}.{region-code}.maas.aliyuncs.com` 业务空间专属域名）。
- **模型**：标准 Key 走官方 `GET {apiRoot}/api/v1/models`（`page_no` / `page_size` / `language` 分页）；Coding/Token Plan 的 `/v1` 基础地址先试 OpenAI 风格 `GET {baseURL}/models`，再回退官方列表。官方字段 `model_info` / `inference_metadata` / `features` / `capabilities` 直接映射为 Magpie 的 limits、模态、tool_call、structured_output、reasoning；过滤图像/视频/语音/向量等非对话模型；共享 `include_non_chat` 开关。
- **网关**：复用共享的请求头清洗与请求体映射（`bailian/` 前缀、`developer`→`system`、`max_completion_tokens`→`max_tokens`），保留 `enable_thinking`、`thinking_budget`、`tools`、`response_format`、`X-DashScope-*` 等；错误分类同时支持 OpenAI 风格 `{error:{code,...}}` 与 DashScope 顶层 `{code,message,request_id}` 两种错误体：401/InvalidApiKey/invalid access token → `expired`；403/429、`Arrearage`、`AllocationQuota.FreeTierOnly` → `kept`；400 InvalidParameter / DataInspectionFailed / 404 / 5xx 不标记。
- **额度**：百炼 `sk-` Key 没有任何余额/免费额度/Coding Plan 实时余量接口，因此 `auth.usage` 只展示：① Coding Plan 套餐限额说明（`aside: true`，5 小时 6,000 / 周 45,000 / 月 90,000 次，实际余量以控制台为准）；② 可选阿里云 BSS `QueryAccountBalance`（`aside: true`，阿里云账户余额，不含代金券与储值卡，不参与路由）。BSS 采用 RPC HMAC-SHA1 签名（`shared/tencent` 不涉及，签名在 `bailian/aliyun.mjs`），只对配置的 BSS 地址发起 GET；失败保持 `signIn: "kept"`，不清除 API Key。
- **测试**：`test/bailian/` 共 45 项（plugin 13、models 11、quota 9、gateway 9、integration 3）。集成测试用本地 HTTP 服务同时模拟官方模型列表、Coding 列表/对话、标准对话与 BSS，并在 BSS 端独立复算 RPC 签名。

## 6. 新增厂商步骤清单

1. 选定唯一的 provider id（`<id>`），确认 `magpie plugin list --json` 无冲突。
2. 创建 `src/vendors/<id>/`，从最少这几个文件开始：
   - `constants.mjs`：`ID`、`NAME`、`BASE`、`ICON`（`data:image/svg+xml;base64,...`）、`WEBSITE`、`KEYS_URL`、`AUTH_OPTION_SPECS`、`DEFAULT_OPTIONS`；
   - `config.mjs`：`normalizeOptions`、`collectRawOptions`（调用 `collectProviderOptions`）、`resolveOptions`、`baseURLOf`；URL 校验用 `normalizeBaseURL`，网关地址用 `resolveTargetURL`；
   - `http.mjs`：厂商错误类、`errorFromResponse`、`looksLikeAuthFailure`、`fetchJson`（至少重新导出 `shared/util.mjs` 的 `isObject` / `toNumber` / `sanitizeMessage` / `jsonError` / `readJsonSafe` / `requestSignal`）；
   - `gateway.mjs`：`requestHeaders` / `mapGatewayBody` 复用 `shared/gateway.mjs`；实现 `classifySignIn`、`handleResponse`、`gatewayFetch`；
   - `index.mjs`：工厂函数、config、auth（methods/loader/usage）、provider.models。
3. 模型对象遵循 OpenCode `Model` 形状：`id`、`name`、`limit.{context,output}`、`reasoning`、`tool_call`、`attachment`、`temperature`、`modalities.{input,output}`、`capabilities.*`、`cost`（无法准确换算时填 0）、`release_date`、`variants`、`api.{id,url,npm}`；Magpie 额外字段 `tag`（≤16 字符）、`free`、`rate` 仅在厂商有明确依据时设置。
4. 登录方式设计：
   - 浏览器登出后需要用户重新登录的场景：失败结果 `failed` 的 `error` 截断到 500 字符并脱敏；
   - 后台 `usage` 轮询不得弹浏览器 / 打开授权页；
   - `usage` 成功可返回 `signIn: "kept"`；登录态失效返回 `signIn: "expired"`；推理 Key 失效由网关 `X-Magpie-Sign-In: expired` 或 `provider.models` 抛带 `signIn: "expired"` 的错误标记。
5. 根入口注册：`opencode.mjs` 添加命名导出；`index.mjs` 导出插件函数与 `_<id>` 内部对象；不要从 `opencode.mjs` 导出任何非函数。
6. 元数据与脚本：
   - `package.json`：`description`、`keywords`、`magpie.summary.zh/en`（各 ≤300 字节、单行）、`magpie.name`（≤80 字节、单行）、`magpie.options` 与所有 provider 开关并集一致、`test` / `check` 脚本登记新测试文件；
   - 若包名不变，无需改动 `exports` / `opencode2.mjs`。
7. 测试：`test/<id>/` 至少覆盖 plugin（导出/配置/选项/仅 Key 登录）、auth/oauth、quota、models、gateway、本地 HTTP 端到端（含刷新/失效/回退）。运行 `npm test`、`npm run check`，并在隔离 Magpie 沙箱执行 `magpie plugin list --json`、`plugin login`、`quota --json`、`provider models`、`provider test`。
8. 文档：`docs/vendors/<id>.md` 记录接口来源、登录方式、凭证分工、额度口径、错误矩阵、选项、测试与已知限制。

### 厂商对照模板

| 关注点 | DTMaaS (`dtmaas`) | TokenHub (`tokenhub`) |
| --- | --- | --- |
| 推理凭证 | `type: "api"` + `key`（控制台自动发现或手动） | `type: "api"` + `key`（OAuth 自动发现或手动） |
| 额度凭证 | `metadata.consoleCookie`（浏览器 CDP 捕获） | `metadata.oauth` + `metadata.cloud`（OAuth 回环 + 临时凭证） |
| 会话续期 | 无（Cookie 过期返回 `expired`） | `refresh_user_token` + `get_temp_cred`，自动写回 |
| 额度接口 | 控制台 `credit/plan/overview`（Cookie） | 管控面 `DescribeTokenPlanPersonalPackage` / `DescribeApiKey` / `DescribeUsageRankList`（TC3） |
| 模型来源 | `/v1/models`（游标分页）→ `/compatible-mode/v1/models` → 公开市场目录 | `/v1/models` 或 `/plan/v3/models` → 内置目录 + `DescribeModelList` |
| 登录方式 | 浏览器 CDP + API Key；API Key + 浏览器；仅 Key | OAuth 回环 + 自动发现；OAuth + 手动 Key；仅 Key |
| 本地 HTTP 端到端 | `test/dtmaas/integration.test.mjs`（模拟控制台 + 假浏览器） | `test/tokenhub/integration.test.mjs`（模拟 OAuth + TC3 云 API + 数据面） |

## 7. 数据流总览

```mermaid
flowchart LR
  subgraph Host[Magpie / OpenCode]
    A[Providers / plugin login] --> H[插件宿主]
    H --> G[网关 loader.fetch]
    Q[额度轮询 auth.usage] --> H
    M[模型刷新 provider.models] --> H
  end
  H --> P1[DtmaasPlugin]
  H --> P2[TokenhubPlugin]
  H --> P3[ZhipuPlugin]
  H --> P4[ZhipuQingyanPlugin]
  H --> P5[BailianPlugin]
  P1 --> D1[(plugin-auth.json: dtmaas)]
  P2 --> D2[(plugin-auth.json: tokenhub)]
  P3 --> D3[(plugin-auth.json: zhipuai)]
  P4 --> D4[(plugin-auth.json: zhipu-qingyan)]
  P5 --> D5[(plugin-auth.json: bailian)]
  P1 --> S1[system Chromium + CDP Cookie]
  P1 --> API1[maas.antdigital.com / maas-api.antdigital.com]
  P2 --> S2[腾讯云 OAuth 回环]
  P2 --> API2[tokenhub.tencentcloudapi.com / tokenhub.tencentmaas.com]
  P4 --> S4[system Chromium + CDP refresh_token]
  P3 --> API3[open.bigmodel.cn / console.bigmodel.cn]
  P4 --> API4[chatglm.cn]
  P5 --> API5[dashscope.aliyuncs.com / maas.aliyuncs.com / coding.dashscope.aliyuncs.com]
  P5 --> API6[business.aliyuncs.com BSS（可选）]
```

五个 provider 不共享任何模块级可变状态；插件实例内部缓存（TokenHub 的 `credentialCache`、`catalogCache`，DTMaaS 的 `activeBrowserLogin`，清言按账号的 Cookie jar 与续期任务）都按插件工厂闭包隔离，账号切换通过 `getAuth()` 实时读取。

## 8. 模块级接口摘要（TokenHub）

`src/vendors/tokenhub/index.mjs` 导出 `TokenhubPlugin`、`_tokenhub`、默认导出 `TokenhubPlugin`。`_tokenhub` 包含：

- 常量：`ID`、`NAME`、`NPM`、`AUTH_OPTION_SPECS`、`DEFAULT_OPTIONS`、`MISSING_CONTROL_HELP`、`MODEL_TAGS`、`SITES`、`PERSONAL_PLAN_SERIES`；
- 认证/配置：`keyOf`、`extractApiKey`、`apiKeyProblem`、`keyTypeOf`、`oauthOf`、`cloudOf`、`siteOf`、`regionOf`、`normalizeBaseURL`、`normalizeOptions`、`collectRawOptions`、`resolveOptions`、`baseURLOf`、`planBaseURLOf`、`consoleBaseURLOf`、`apiRegionOf`、`cloudContextOf`、`resolveTargetURL`、`portalForSite`；
- 腾讯云：`tc3Authorization`、`cloudApiCall`、`cloudApiErrorKind`、`fetchTencentAccountIdentity`、`buildOAuthAuthorizeUrl`、`callbackUrlOf`、`tokenBaseOf`、`tokenFromCallbackQuery`、`getTempCred`、`refreshUserToken`、`beginOAuthLogin`、`ensureTencentCloudCredential`；
- 云 API：`describeCloudApiKey`、`listCloudApiKeys`、`rankApiKeyCandidates`、`discoverApiKey`、`describeTokenPlanPersonalPackage`、`describeTokenPlanPersonalSharedKey`、`describeTokenPlanPersonalSharedKeySecret`、`describeTokenPlanPersonalModelList`、`describeUsageRank`、`listCloudModels`、`verifyKeyAtBase`；
- 模型/额度/网关：`lookupModelSpec`、`parseTokenCount`、`isKnownNonChat`、`MODEL_SPECS`、`modelsUrl`、`fetchApiModels`、`cloudModelMap`、`normalizeModel`、`buildProviderModels`、`listModelsForAccount`、`formatAmount`、`formatTokens`、`parseTime`、`tierLabelOf`、`usageFromData`、`usageError`、`readUsage`、`gatewayFetch`、`requestHeaders`、`stripModelPrefix`、`mapGatewayBody`、`classifySignIn`、`handleResponse`、`readRequest`。

`_internal` 仍只包含 DTMaaS 的内部对象（历史测试依赖），`_tokenhub` 为 TokenHub 内部对象，`_zhipu` / `_qingyan` 为智谱套件的内部对象，`_bailian` 为百炼内部对象；多厂商共享函数建议直接从 `src/shared/*` 引用。五个内部对象互不覆盖。

## 9. 测试与沙箱

```powershell
cd D:\Agent\插件\packages\dtmaas
npm test                  # 294 项：dtmaas 90（89 通过 + 1 跳过真实浏览器测试）+ tokenhub 76 + zhipu 83 + bailian 45 全部通过
npm run test:dtmaas
npm run test:tokenhub
npm run test:zhipu
npm run test:bailian
npm run check
$env:DTMAAS_BROWSER_TEST="1"; npm run test:browser   # 可选：真实 Chromium CDP 捕获测试
```

TokenHub 测试使用本地 `127.0.0.1` HTTP 模拟：

- `test/tokenhub/oauth.test.mjs`：真实回环监听（`portStart: 0`）验证 OAuth 回调、state 校验、超时/取消/端口耗尽；
- `test/tokenhub/integration.test.mjs`：单个本地 HTTP 服务同时模拟 OAuth 授权页、OAuth 后端、TC3 云 API 与数据面 `/v1`、`/plan/v3`，覆盖 Plan Key 自动发现、手动 Key、标准 Key 自动发现、无 Key 与换取失败五条路径。
- `test/zhipu/`：沿用原 `opencode-zhipu-auth` 的 83 项测试，覆盖开放平台 API Key 登录/模型/思考档位/结构化输出/余额与配额、清言签名/设备号/刷新轮换/访客拒绝、Ask/Agent SSE 与工具信封、每日签到、浏览器登录与本地 HTTP 集成测试。
- `test/bailian/`：45 项，覆盖两种 API Key 登录、官方 `/api/v1/models` 分页与字段映射、Coding `/v1/models`、非对话过滤、地域/业务空间端点、阿里云 RPC 签名与 BSS 余额、Coding Plan 窗口、OpenAI/DashScope 错误分类与网关流式；本地 HTTP 端到端同时模拟百炼模型/对话与 BSS，并独立校验 BSS 签名。

隔离 Magpie 沙箱模板（Windows Git Bash，不触碰真实 `~/.config/magpie`）：

```bash
sb=$(mktemp -d)
export HOME="$sb" USERPROFILE="$sb" XDG_CONFIG_HOME="$sb/.config" XDG_CACHE_HOME="$sb/.cache" MAGPIE_ADDR=127.0.0.1:3499
magpie plugin add "D:/Agent/插件/packages/dtmaas" </dev/null
magpie plugin list --json                      # provides: ["bailian", "dtmaas", "tokenhub", "zhipuai", "zhipu-qingyan"]
magpie plugin options dtmaas '{"site":"cn", ...}'   # 可同时传各 provider 的高级选项
printf '1\n' | magpie plugin login tokenhub
magpie quota tokenhub --json
magpie provider models tokenhub
magpie provider test tokenhub glm-5.3
magpie provider models zhipuai
magpie provider zhipu-qingyan
printf '1\nsk-...\n' | magpie plugin login bailian
magpie quota bailian --json
magpie provider models bailian
magpie provider test bailian qwen3.8-max
```

沙箱验证记录见 [README.md](../README.md) 与 [vendors/tokenhub.md](./vendors/tokenhub.md) 第 9 节。

## 10. 发布清单（多厂商 0.4.0）

- [x] `opencode.mjs` 导出 `DtmaasPlugin`、`TokenhubPlugin`、`ZhipuPlugin`、`ZhipuQingyanPlugin`、`BailianPlugin`，无其他导出；`index.mjs` 导出函数与内部对象（`_internal`、`_tokenhub`、`_zhipu`、`_qingyan`、`_bailian`）。
- [x] `opencode2.mjs` 与升级前字节一致（`test/dtmaas/plugin.test.mjs` 与 `test/tokenhub/plugin.test.mjs` 均校验）。
- [x] `package.json`：name `opencode-llm-providers`、version `0.4.0`、description/keywords 覆盖五个 provider、`magpie.name` 为「大模型插件提供商」（≤80 字节单行）、`magpie.summary.zh/en` ≤300 字节单行、`magpie.options` 为五个 provider 开关并集（8 键）、`files` 包含 `src/` 与 `docs/`。
- [x] `npm run check` 通过（语法 + 294 项测试，1 项按环境变量跳过）。
- [x] 隔离 Magpie 0.1.7042 沙箱中五个 provider 同时注册；`tokenhub` 登录/额度/模型/网关、智谱 provider 模型目录、`bailian` 登录/余额/模型/网关均验证通过；`dtmaas` 与智谱原有测试全部通过。
- [x] 包名已改为中性名称 `opencode-llm-providers`，插件显示名为「大模型插件提供商」；README/docs/opencode.json 安装命令已同步更新。旧包 `opencode-dtmaas-auth@0.1.1` 不再更新。
- [x] 已通过 `npm stage publish` + 网页 2FA 批准发布 `opencode-llm-providers@0.4.0`（stage id `9ee99fdf-84a7-4d3e-9da6-41e8e9163be0`）；`npm view opencode-llm-providers version` 返回 `0.4.0`，registry 页面 HTTP 200；全新 Magpie 沙箱 `magpie plugin registry https://registry.npmjs.org/` + `magpie plugin add opencode-llm-providers` 安装成功，`provides` 为 `["bailian", "dtmaas", "tokenhub", "zhipuai", "zhipu-qingyan"]`。
- [ ] 合入智谱后建议在同一沙箱中再跑一次 `magpie provider models zhipuai` / `magpie quota zhipu-qingyan --json`，并确认旧独立 `packages/zhipu` 已关闭或移除（避免 provider id 冲突）。
- [ ] 用真实阿里云百炼 API Key（按量 / Coding Plan）与只读 AccessKey 验证真实 `GET /api/v1/models`、Coding `/v1/models` 与 BSS `QueryAccountBalance` 字段（本次仅做无凭证接口探测、官方文档向量校验与本地模拟后端验证）。
- [ ] 真实腾讯云账号验证（本次仅使用公开接口探测与本地模拟后端；建议发布前用真实账号执行一次方式一/方式二登录与 `magpie quota`，确认 `DescribeTokenPlanPersonalPackage`、共享 Key、`DescribeApiKey` 与 `DescribeUsageRankList` 的真实返回字段）。
