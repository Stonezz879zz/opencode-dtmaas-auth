# 多厂商插件开发说明

本文说明 **大模型插件提供商**（npm 包 `opencode-llm-providers`）从单厂商插件升级为多厂商插件包后的架构、共享基础设施、各厂商模块边界、新增厂商流程、测试与发布清单。

- 新会话快速上手（项目地图、目录约定、常用命令、发布流程）见仓库根 [AGENTS.md](../../AGENTS.md)
- 用户文档与快速开始见 [README.md](../README.md)
- DTMaaS 历史开发/验证记录见 [vendors/dtmaas-development.md](./vendors/dtmaas-development.md)（路径已迁移到 `src/vendors/dtmaas/`，其余内容保持原样）
- TokenHub 详细接口、字段、错误矩阵与限制见 [vendors/tokenhub.md](./vendors/tokenhub.md)
- 智谱开放平台 / 清言用户文档见 [vendors/zhipu.md](./vendors/zhipu.md)，历史架构与协议实测见 [vendors/zhipu-development.md](./vendors/zhipu-development.md)
- 阿里云百炼用户与开发文档见 [vendors/bailian.md](./vendors/bailian.md)
- MegaSeek 用户与开发文档见 [vendors/megaseek.md](./vendors/megaseek.md)
- Sybil 用户与开发文档见 [vendors/sybil.md](./vendors/sybil.md)
- 2026-12 第二批（Zen Free / 七牛云 / MiniMax / 端砚 / 小浣熊 / AutoClaw / WorkBuddy / DevEco / PhanthyCode / CodeArts）文档见 [vendors/zen-free.md](./vendors/zen-free.md)、[vendors/qiniu.md](./vendors/qiniu.md)、[vendors/minimax.md](./vendors/minimax.md)、[vendors/inkstone.md](./vendors/inkstone.md)、[vendors/raccoon.md](./vendors/raccoon.md)、[vendors/autoclaw.md](./vendors/autoclaw.md)、[vendors/workbuddy.md](./vendors/workbuddy.md)、[vendors/deveco.md](./vendors/deveco.md)、[vendors/phanthycode.md](./vendors/phanthycode.md)、[vendors/codearts.md](./vendors/codearts.md)
- BosAgent（本地 AI 智能体官方通道，积分计费，BOS-AUTH-V2 签名）见 [vendors/bosagent.md](./vendors/bosagent.md)
- SenseNova / FreeCode / SCNet / WPS 灵犀 / Trae 用户与开发文档见 [vendors/sensenova.md](./vendors/sensenova.md)、[vendors/freecode.md](./vendors/freecode.md)、[vendors/scnet.md](./vendors/scnet.md)、[vendors/wps-lingxi.md](./vendors/wps-lingxi.md)、[vendors/trae.md](./vendors/trae.md)
- 千问办公 QwenWork（国内版 / 国际版）用户与开发文档见 [vendors/qwenwork.md](./vendors/qwenwork.md)，上游 MIT 许可见 [vendors/qwenwork-LICENSE](./vendors/qwenwork-LICENSE)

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
    ├── BailianPlugin       -> auth.provider = "bailian"      -> 模型 bailian/<model>
    ├── MegaseekPlugin      -> auth.provider = "megaseek"     -> 模型 megaseek/<model>
    ├── SybilPlugin         -> auth.provider = "sybil"        -> 模型 sybil/<vendor>/<model>
    ├── SenseNovaPlugin     -> auth.provider = "sensenova"    -> 模型 sensenova/<model>
    ├── FreecodePlugin      -> auth.provider = "freecode"     -> 模型 freecode/<model>（Anthropic Messages）
    ├── ScnetPlugin         -> auth.provider = "scnet"        -> 模型 scnet/<model>
    ├── WpsLingxiPlugin     -> auth.provider = "wps-lingxi"   -> 模型 wps-lingxi/<model>
    ├── TraeCnPlugin        -> auth.provider = "trae-cn"      -> 模型 trae-cn/<model>
    ├── TraeGlobalPlugin    -> auth.provider = "trae-global"  -> 模型 trae-global/<model>
    ├── QwenworkPlugin      -> auth.provider = "qwenwork"     -> 模型 qwenwork/<model>（国内版 .cn）
    └── QwenworkIntlPlugin  -> auth.provider = "qwenwork-intl" -> 模型 qwenwork-intl/<model>（国际版 .ai）
```

这样做的好处：

- 用户只安装、升级、启用/禁用一个包，就能管理多个厂商账号；
- 每个 provider 有独立账号空间（`plugin-auth.json` 中以 provider id 为键）、独立模型清单、额度卡片与并发限制；
- 各 provider 可以自由选择自己的登录方式（Cookie/CDP、OAuth 回环、粘贴凭证、仅 API Key），互不影响；
- 新增厂商只需新增一个 `src/vendors/<id>/` 目录与一个导出函数，不改动既有厂商。

入口规则：

| 文件 | 角色 | 导出约束 |
| --- | --- | --- |
| `opencode.mjs`（`package.json#main`） | Magpie / OpenCode 1.x | **只能导出插件函数**（当前 29 个：`DtmaasPlugin`、`TokenhubPlugin`、`ZhipuPlugin`、`ZhipuQingyanPlugin`、`BailianPlugin`、`MegaseekPlugin`、`SybilPlugin`、`QwenworkPlugin`、`QwenworkIntlPlugin`、`SenseNovaPlugin`、`FreecodePlugin`、`ScnetPlugin`、`WpsLingxiPlugin`、`TraeCnPlugin`、`TraeGlobalPlugin`、`ZenFreePlugin`、`QiniuPlugin`、`MiniMaxCodePlugin`、`MiniMaxCodeGlobalPlugin`、`InkstonePlugin`、`RaccoonPlugin`、`AutoClawPlugin`、`AutoClawCnPlugin`、`WorkBuddyPlugin`、`WorkBuddyAIPlugin`、`DevecoPlugin`、`PhanthycodePlugin`、`CodeartsPlugin`、`BosagentPlugin`）；任何非函数导出都会被 OpenCode 1.x 拒绝 |
| `opencode2.mjs`（`exports["."]`） | OpenCode 2.x 桥接 | 默认导出 `{ id, setup(ctx) }`；与 `magpie-community/plugins` 的 `scripts/opencode2.mjs` 字节一致，它会自动枚举 `opencode.mjs` 的所有插件函数 |
| `index.mjs` | 测试 / 文档 / 脚本入口 | 可导出函数、`_internal`（dtmaas）、`_tokenhub`、`_zhipu`、`_qingyan`、`_bailian`、`_megaseek`、`_sybil`、`_qwenwork`、默认导出 `DtmaasPlugin` |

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
    └── megaseek/                    # MegaSeek（provider id: megaseek）
        ├── constants.mjs            # ID/NAME/图标/BASE/默认选项/开关/Free 限额常量
        ├── auth.mjs                 # keyOf / extractApiKey / apiKeyProblem（无前缀强制）
        ├── config.mjs               # 选项归一化、base_url 推导、URL 固定
        ├── http.mjs                 # MegaseekError、OpenAI 错误体解析、脱敏、fetchJson
        ├── catalog.mjs              # 内置 deepseek-v4.1-flash 规格与非对话过滤
        ├── models.mjs               # /v1/models 解析、归一化、内置目录兜底
        ├── quota.mjs                # x-quota-* 头与 UTC 日窗口、resetInstant、占位窗口
        ├── ledger.mjs               # 本地用量账本（~/.config/magpie/megaseek-usage.json）
        ├── gateway.mjs              # loader.fetch：URL 固定、配额头入账、429 Retry-After、错误标记
        └── index.mjs                # MegaseekPlugin 工厂：config/auth/loader/usage/models
    └── sybil/                       # Sybil（provider id: sybil）
        ├── constants.mjs            # ID/NAME/图标/ORIGIN/BASE/默认选项/开关/免费预览常量
        ├── auth.mjs                 # keyOf / extractApiKey / apiKeyProblem / consoleCookieOf / accountIdOf
        ├── config.mjs               # 选项归一化、base_url / console_origin 推导、URL 固定
        ├── http.mjs                 # SybilError、OpenRouter + Hub 错误体解析、脱敏、fetchJson
        ├── catalog.mjs              # 8 个热门模型内置规格、非对话判定与能力启发式
        ├── models.mjs               # 公开 /v1/models 解析、归一化、内置目录兜底
        ├── quota.mjs                # Credits 换算、Hub 账号/套餐/用量解析、窗口映射、readUsage
        ├── gateway.mjs              # loader.fetch：URL 固定、Bearer 注入、错误码 → X-Magpie-Sign-In
        └── index.mjs                # SybilPlugin 工厂：config/auth（API Key + 浏览器登录 Cookie）/loader/usage/models
    └── qwenwork/                    # 千问办公双站点（provider id: qwenwork / qwenwork-intl）
        ├── sites.mjs                # 国内版 .cn / 国际版 .ai 站点预设、clientId、deeplink、内置模型
        ├── cosy.mjs                 # COSY 信封签名（AES-CBC + RSA 包裹）与 Encode=1 编解码
        ├── config.mjs               # 选项归一化与按账号 metadata/插件选项/站点推导网关
        ├── auth.mjs                 # Device Flow、PKCE、JWT 过期判断、deviceToken/refresh
        ├── body.mjs                 # OpenAI 请求体 → QwenWork 21 键推理体映射
        ├── stream.mjs               # 双层 SSE 信封解析、usage/工具调用归一化与 OpenAI chunk 编码
        ├── catalog.mjs              # COSY 签名模型目录拉取与 Magpie 模型对象构建
        ├── quota.mjs                # account-context 积分余额与套餐名
        ├── gateway.mjs              # OpenAI 兼容 /models、/chat/completions → COSY 推理端点
        └── index.mjs                # createQwenworkPlugin(siteId) 工厂，导出两个插件与 _qwenwork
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
- `package.json#magpie.options` 的默认值是全部 provider `auth.options` 默认值的并集（共 9 个键），测试会校验并集一致；`zhipu` 的两个键为 `use_live_models`、`auto_delete_conversations`，`bailian` 只声明 `include_non_chat`（与 `dtmaas`、`tokenhub` 共用同一语义），`megaseek` 声明 `seed_usage`（默认 `true`）；`qwenwork` 与 `qwenwork-intl` 不声明 Plugin options 开关（`AUTH_OPTION_SPECS` 为空），其高级选项仍通过 `magpie plugin options dtmaas '<json>'` 或工厂第二参数传入；`sensenova`、`freecode`、`scnet`、`wps-lingxi`、`trae-cn`、`trae-global` 同样不新增 `magpie.options` 键（高级选项通过工厂第二参数或 `base_url` 别名传入），因此并集仍为 9 个键。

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

### 3.5 共享浏览器 / CDP Cookie 登录（`shared/browser.mjs`）

`src/shared/browser.mjs` 为所有需要“拉起系统浏览器登录并自动捕获 Cookie”的 provider 提供统一基础设施：

- `launchSystemBrowser`：按 `browser_path` / `envVars` / Windows 默认浏览器注册表 / 常见安装路径查找 Chrome / Edge / Chromium / Brave，使用一次性临时 profile（`magpie-*-login-*`）与 `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1` 启动，校验 DevTools WebSocket 为本机回环后连接；`cookies()` 调用 CDP `Storage.getCookies`（含 HttpOnly），`close()` 发送 `Browser.close`、结束进程并删除临时 profile。
- `cookiesForHost` / `cookieHeaderFromCookies` / `cookieValueOf`：按域名（含父域）、路径、过期时间、名称/值合法性过滤并去重，生成 `name=value; ...` 形式的 Cookie 头。
- `harvestBrowserLogin` / `startBrowserLoginFlow`：启动浏览器并轮询 Cookie，Cookie 变化时（或每 `retryMs`）调用 `validate({cookies, cookieHeader})`；返回 `{type:"success", ...}` 即完成，任何情况下（成功、失败、超时、取消、启动失败）都关闭浏览器并清理 profile。`startBrowserLoginFlow` 额外支持 `cancel()/close()` 与 `settled`，对应 Magpie 的异步 OAuth 回调模型：`authorize` 立即拉起浏览器并返回 `{url:"", opened:true, method:"auto", instructions, callback}`，`callback` 等待登录结果。

各 provider 的接入情况：

| Provider | 登录方法 | 触发与完成条件 | 保存的 Cookie / 登录态 |
| --- | --- | --- | --- |
| `dtmaas` | 浏览器登录（方式一/二） | 原有 `vendors/dtmaas/browser.mjs`；CDP 捕获控制台 Cookie 后校验 `userInfo` 与额度 | `metadata.consoleCookie` |
| `tokenhub` | 方式一/二（OAuth） | 插件用 `launchSystemBrowser` 打开 OAuth 授权 URL；回环回调换取 OAuth 令牌/临时凭证；随后读取登录页 Cookie 再关闭浏览器 | `metadata.consoleCookie` + `oauth` + `cloud` |
| `zhipuai` | 方式二：浏览器登录（自动获取 Cookie）+ 手动 API Key | 先校验并保存手动 API Key；打开 `https://bigmodel.cn/usercenter/proj-mgmt/apikeys`，轮询 `bigmodel_token_production` 并检查 JWT `exp`；登录前必须填写 API Key（控制台只显示打码 Key） | `metadata.consoleCookie`、`browserCookieDomain` |
| `zhipu-qingyan` | 浏览器登录 / 粘贴 Cookie | 原有 `vendors/zhipu/qingyan/browser.mjs`；CDP 捕获非访客 `chatglm_refresh_token` 后换取 OAuth 令牌 | OAuth 令牌（不保存整条 Cookie） |
| `bailian` | 方式三：浏览器登录（自动获取控制台 Cookie）+ 手动 API Key | 先校验并保存手动 API Key；打开 `https://bailian.console.aliyun.com`（国际站 `modelstudio.console.alibabacloud.com`），轮询 `login_aliyunid_ticket` / `login_aliyunid` / `aliyun_session` 等登录 Cookie；登录前必须填写 API Key（新版 Key 仅创建时显示一次） | `metadata.consoleCookie`、`browserCookieDomain` |

浏览器相关选项：`browser_path` / `browserPath`（各 provider 自己的选项，另有环境变量 `TOKENHUB_BROWSER_PATH`、`ZHIPU_BROWSER_PATH`、`BAILIAN_BROWSER_PATH`、`MAGPIE_BROWSER_PATH`）；`zhipuai` 与 `bailian` 另支持 `browser_login_url`、`browser_poll_ms`（50–10000）、`browser_login_timeout_ms`（100–900000）。注意 `browser_login_url` 等是共享插件 options 的同一键，两个 provider 同时自定义不同登录页时会互相覆盖，默认值不受影响。

### 3.6 腾讯云 TC3 与 OAuth（`shared/tencent/`）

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

智谱实现整体复制自原独立项目 `packages/zhipu`（该项目已合入本包并从工作区删除）的 `src/`，在 `src/vendors/zhipu/` 下保留原相对目录结构：

- `common.mjs` 与 `zhipu/`、`qingyan/` 之间的 `../common.mjs` 导入**无需修改**；
- `src/vendors/zhipu/index.mjs` 聚合两个插件函数，并把原来的 `_internal` 重命名为 `_zhipu`，避免与根入口 `_internal`（dtmaas）冲突；`_qingyan` 名称保持不变；
- 根入口 `index.mjs` 导出 `_zhipu`、`_qingyan`；`opencode.mjs` 增加 `ZhipuPlugin`、`ZhipuQingyanPlugin`；
- 测试从原独立项目的 `test/` 移到 `test/zhipu/`，只调整入口导入（`../../index.mjs`、`../../opencode.mjs`、`../../opencode2.mjs`）与包级断言（导出 4 个函数、`pluginsOf(opencode).length === 4`），行为测试未改；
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

### 5.2 MegaSeek（megaseek）接入说明

MegaSeek 实现位于 `src/vendors/megaseek/`，是首个「只有 API Key、用量只能从响应头本地统计」的 provider：

- **登录**：仅一种 `api` 方式——粘贴 MegaSeek API Key（`msk-…` / `ms-live-…`，不强制前缀）。登录默认用 `GET {baseURL}/models` 校验：401/403 或认证码才拒绝保存，网络错误/5xx/404 视为可用；`validate_key_on_login: false` 关闭在线校验。账号保存为 `{ type: "api", key, metadata: { loginMethod: "api-key" } }`。
- **模型**：`GET {baseURL}/models`（OpenAI 风格 `{ data: [...] }`）只返回模型 id；插件用内置目录的 `deepseek-v4.1-flash` 规格（200K 上下文、64K 输出上限备注、tool calls、纯文本、`reasoning: false`、`cost` 全 0）补齐字段，未知 id 借用该形状，非对话 id 默认过滤；列表为空时回退到内置目录。
- **额度与账本**：MegaSeek 没有用量接口，`GET /v1/models` 也不带配额头；聊天响应的 `x-quota-limit` / `x-quota-used` / `x-quota-remaining` / `x-quota-reset`（Unix 秒）是唯一来源。`gatewayFetch` 每收到一个响应就调用 `remember`：先按头记录「请求前已用」快照，再从响应克隆异步读取 `usage.total_tokens`（JSON 或 SSE 最后一个 chunk）补记本次用量；无头时按本地累加。账本写在 `~/.config/magpie/megaseek-usage.json`（可用 `MEGASEEK_USAGE_FILE` / `stateFile` 覆盖），每个 Key 一条记录、键为 Key 的 SHA-256 前 16 位，按 UTC 日滚动，跨请求不回退。
- **探测**：`auth.usage` 在当日无记录时（新 Key 或新 UTC 日首次）发一条 `max_tokens: 1` 的最小聊天取官方配额快照，同一账号每分钟最多一次；`seed_usage: false` 关闭。无数据时返回不带 `amount` / `used` 的占位窗口（不参与路由）。套餐名按上限是否超过 1 亿推断（`Free` / `Raised allowance (N/day)`）。
- **网关**：复用 `shared/gateway.mjs` 的请求头清洗与请求体映射（`megaseek/` 前缀、`developer`→`system`、`max_completion_tokens`→`max_tokens`）；错误分类 401/认证码/认证文案 → `expired`，402/403/429 → `kept`，400/404/5xx 不标记；429 `insufficient_quota`（无 `Retry-After`）按 `x-quota-reset` 补齐，`rate_limit_error` 保留服务端短 `Retry-After`。
- **测试**：`test/megaseek/` 共 38 项（plugin 10、models 7、quota 9、gateway 10、integration 2，另含 `helpers.mjs`）。集成测试用本地 HTTP 服务模拟 `/v1/models`、流式 `/chat/completions`、配额头与 `429 insufficient_quota`。

### 5.3 千问办公 QwenWork（qwenwork / qwenwork-intl）接入说明

一个 `src/vendors/qwenwork/` 目录通过 `createQwenworkPlugin(siteId)` 工厂导出两个插件函数，分别对应国内版 `.cn` 与国际版 `.ai`：

- **为什么是两个 provider**：Magpie 的登录凭据按 `auth.provider` 保存在 `plugin-auth.json`。两站账号不互通、积分独立、OAuth `client_id` 与 deeplink scheme 不同、token 打到对方网关只会 401。若共用 provider id，登录国内账号会覆盖国际账号（反之亦然）。拆成 `qwenwork` 与 `qwenwork-intl` 后，两边凭据、模型目录、额度与登录态完全隔离，可以同时在线。
- **站点预设**（`sites.mjs`）：国内版网关 `https://gateway.qwenwork.cn`、登录页 `https://qwenwork.cn/app`、`clientId: e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb`、`redirectUri: qwenwork-cn://`、`cosyVersion: 1.1.32`；国际版网关 `https://gateway.qwenwork.ai`、登录页 `https://qwenwork.ai/signin`、`clientId: cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a`、`redirectUri: qwenwork://`、`cosyVersion: 1.1.71`。
- **登录与续期**（`auth.mjs`）：Device Flow + PKCE（`randomBytes(48)` + SHA-256），打开 `{gateway}/device/selectAccounts`，轮询 `{gateway}/api/v1/deviceToken/poll`（404 表示未确认，200 返回 device token）；解析 JWT `exp` 判断过期，续期走 `POST /api/v1/deviceToken/refresh`（body 仅 `{ refresh_token }`，响应轮换 refresh token），并通过 `client.auth.set` 写回。签名用 `machineId` 必须与登录时一致，否则 403。
- **COSY 签名**（`cosy.mjs`）：`Authorization: Bearer COSY.<payload>.<sig>`；账号信息 JSON 用一次性 AES-128-CBC（key === IV）加密，密钥由内置 RSA 公钥包裹；`sig = md5("${payload}\n${key}\n${ts}\n${wireBody}\n${signedPath}")`，`signedPath` 去掉 `/algo` 前缀且不含 query；`Encode=1` 请求体使用私有 64 字符字母表与三段交换编码，签名覆盖编码后的 wire body。
- **模型与额度**：优先请求桌面端新版目录 `GET /api/desktop/chat-modes`（`schema_version: 2`，Bearer 设备 token + `X-QwenWork-Version` / `Release-Version` / `Build` / `Platform` / `Arch` / `Channel`），解析 `catalog[]` 的 `key`、`i18n.display_name`、`is_vl`、`is_reasoning`、`price_factor`、`max_input_tokens` / `context_config`、`format`、`harness`。只保留 `source` 为空或 `system`、`harness` 为空或 `oc` 的条目（`gpt-6.1-sol` 的 `cx` harness 与 BYOK 条目不进入 Magpie）；同一 key 的别名/物理条目按 `frontier` → `is_default` → 视觉能力评分保留物理条目，并按 frontier 优先、原始顺序次之排序。随后并行请求旧的 `GET /algo/api/v2/model/list?Encode=1`（COSY 签名，`qwork` / `app` / `chat` 场景），把旧 key 合并进结果但让新版条目优先；两者都为空或失败时回退上次成功目录或内置目录。`GET /api/v1/adapter/user/account-context?include=user,plan,quota,page,data_sharing` 提供套餐与配额上下文，`GET /api/v1/adapter/user/wallets` 提供 `daily_credits` / `monthly_credits` / `longterm_credits` 分桶余额。国际版 account-context 的 `quota.remaining` 会被服务端钳到 0 或缺失（个人免费账号常见），因此两站都以 wallets 分桶余额为准，wallets 404/失败时回退 account-context；余额支持 4 位小数，微小负残留按 0 展示。
- **网关**（`body.mjs` / `stream.mjs` / `gateway.mjs`）：OpenAI 兼容 `/v1/models` 与 `/v1/chat/completions` 映射到 `/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`；请求体含 `business.product: "qoder_work"` 等 21 个顶层键；上游双层 SSE 信封（`body` 可能同样 `Encode=1` 编码）转为标准 OpenAI chunks，支持 `usage` / `raw_usage`、reasoning_content、原生工具调用（index 归一化）与图片；`stream: false` 本地聚合为 `chat.completion`；401/403/`Login expired` 标记 `x-magpie-sign-in: expired`。
- **测试**：`test/qwenwork/` 共 22 项（plugin 6、cosy 4、models 6、integration 6，另含 `helpers.mjs`）。本地 HTTP 模拟 `.cn` / `.ai` 双网关，覆盖同时登录、刷新轮换、COSY 签名、新旧目录合并（chat-modes v2 去重/过滤/排序）、额度、流式/非流式、工具调用与 401 过期。协议移植自社区 MIT 项目 `lightrabbit/dsh-qwenwork-connect`，上游声明见 `vendors/qwenwork-LICENSE`。

### 5.4 Sybil（sybil）接入说明

Sybil 实现位于 `src/vendors/sybil/`，是首个「推理走 OpenAI 兼容 API、额度走控制台 Hub 会话 Cookie」的 provider：

- **登录**：方式 1 仅 API Key（https://sybil.com/keys 创建）。登录默认用零 token 请求校验：`POST {baseURL}/chat/completions` 空请求体 `{}`，Sybil 先鉴权再校验请求体，因此 `401 invalid_api_key` 表示 Key 无效，`400 invalid_request`（以及 402/429 等非认证错误）表示 Key 有效；网络/超时/5xx 不阻塞保存；`validate_key_on_login: false` 关闭在线校验。方式 2 浏览器登录（共享 `startBrowserLoginFlow`）打开 `https://sybil.com/keys`，捕获 sybil.com Cookie 后带 `Origin`/`Referer` 调用 `GET /api/account/me` 校验并保存 `metadata.consoleCookie`、`consoleOrigin`、`browserCookieDomain`、`accountId`、`accountEmail`；因新版 Key 只在创建时完整显示一次，仍需先填写已有 API Key。
- **模型**：`GET {baseURL}/models` 是公开接口（无需 Key），返回 `{ data: [{ id, owned_by, context_length, native_preview, unbilled, ... }] }`。`context_length` 映射 `limit.context`，`limit.output = min(context, 32768)`；`unbilled: true` 设 `free` 与 `tag: "免费"`；`modality` 非 `text`、`endpoints` 不含对话端点或 `availability: "coming_soon"` 的模型默认过滤（`include_non_chat` 可列出）。内置 8 个热门模型供 `config()` 与故障兜底，未知 id 按名称启发式推断视觉/推理/工具能力，不会被丢弃。
- **额度**：通过 Hub 会话 Cookie 并行读取 `GET {consoleOrigin}/api/account/me`（`credits`、`unbilled`、`canInfer`）、`GET /api/account/subscription`（`status`、`plan`、嵌套 `allowance.{totalCredits, remainingCredits, resetsAt, weekCapCredits, weekRemainingCredits, weekResetsAt}`）与 `GET /api/platform/account/usage?days=30&tz=UTC`（`totals` / `rankings` / `series`、`accountingMode`）。Credits 是微美元（`1 credit = $0.00000001`，`CREDIT_USD = 1e-8`），月/周额度窗口以美元展示并带 `balance` / `balanceText`；`Credits 余额`、`近 30 天用量`、`免费预览期` 为 `aside`。无 Cookie 时不发网络请求，只返回免费预览提示窗口（推理免费至 2027-01-01）；401 提示会话过期并返回 `signIn: "kept"`（API Key 仍有效）；`/api/account/me` 与 subscription 部分失败时保留可用窗口并附带脱敏 `error`。
- **网关**：复用共享请求头清洗与请求体映射（`sybil/` 前缀剥离、`developer`→`system`、`max_completion_tokens`→`max_tokens`），保留模型 id 内部的 `vendor/model` 斜杠；成功响应（含 SSE）原样透传；错误体解析 OpenRouter 形状（`error.metadata.error_type/reason`）与 Hub 形状，401 / `invalid_api_key` / `authentication` → `expired`，402 / 403（`billing_hold`）/ 429 → `kept` 并保留 `Retry-After`，400 / 404 / 405 / 413 / 5xx 不标记。
- **测试**：`test/sybil/` 共 41 项（plugin 8、browser 5、models 5、quota 11、gateway 8、integration 3）。本地 HTTP 同时模拟推理 API 与 Hub 账号接口，覆盖零 token Key 校验、公开模型目录与非对话过滤、浏览器登录捕获 Cookie、套餐/积分/用量窗口、错误标记与故障回退。真实接口只读探测（2026-12-27）：`/v1/models` 110 个条目中保留 107 个对话模型、过滤 3 个 `coming_soon` 图像/视频模型；无效 Key 登录返回 401 并被拒绝保存。

### 5.5 SenseNova / FreeCode / SCNet / WPS 灵犀 / Trae 接入说明

- **sensenova**（`src/vendors/sensenova/`）：API Key 推理（`https://token.sensenova.cn/v1`，OpenAI 兼容），额度来自控制台积分池接口（Bearer 控制台 OAuth 令牌，续期链：refresh_token → 会话 Cookie 重放 PKCE → 账号密码登录）；支持浏览器登录捕获控制台 Cookie；模型目录读取 `context_length`/`max_output_length`/`supported_features` 并过滤非文本输出模型。
- **freecode**（`src/vendors/freecode/`）：设备码 OAuth + DPoP（P-256 自证）+ 按账号派生的设备指纹与安装号；上游是 Anthropic Messages 协议（`npm: @ai-sdk/anthropic`、`passthrough: true`），网关自动拆 `inference-progress` 信封、登记设备重试、维护 turn 生命周期；用量读取 `/api/workspace/usage`，签到领取每日模型凭证。
- **scnet**（`src/vendors/scnet/`）：短信 / 账号密码（RSA 密文）/ 网页 Cookie / 浏览器登录 / API Key 五种登录，网页会话换取活动 API Key；静默续期链 current-user → 桌面令牌 → 密码密文；免费额度按模型聚合窗口，每日福利自动领取活动礼包与固定券；网关将 402/配额失败映射为 429 `SCNET_FREE_CREDIT_EMPTY` 便于多账号切换。
- **wps-lingxi**（`src/vendors/wps-lingxi/`）：浏览器登录或粘贴 `wps_sid` Cookie；模型来自 `sessions/plans`；额度来自 `credits/balance`（智点 + 15 天内到期临时积分）；签到读取任务中心 `daily_check_in` 并领取已判 claimable 的一次性任务；网关把 OpenAI Chat Completions 转成 cowork 会话 + credits run + agent-runtime SSE 再转回 OpenAI 流。
- **trae-cn / trae-global**（`src/vendors/trae/`，即用户所说的 trace）：官方授权页 + 127.0.0.1 回环回调 OAuth，或粘贴 Cloud-IDE-JWT + refresh token；模拟官方客户端请求头与设备形态（CN 15 位设备号 + 64 位十六进制机器码，Global 19 位 + 32 位），4011 `access_rejected` 映射为 429 + `Retry-After: 1800` 并给出非官方客户端被拒的说明；用量为 Credits（CN）/ 美元权益包（Global），CN 支持每日签到。

### 5.6 第二批 10 个平台（Zen Free / 七牛云 / MiniMax / 端砚 / 小浣熊 / AutoClaw / WorkBuddy / DevEco / PhanthyCode / CodeArts）

- `zen-free`：公共凭据 `public`；OpenAI Chat 网关按 OpenCode 2.2.5 精确头（UA/b3/traceparent/session/project）、自动注入 `<env>` 系统块、补齐 5 个核心工具占位并把非 OpenCode 工具改名为 `fn_<sha256 前12>`，响应流中还原工具名。
- `qiniu`：API Key（账单接口校验）；模型市场 + 网关 `/models` 合并；月度费用/分单位用量（可选 AK/SK 余额）。
- `minimax`：`minimax-code` / `minimax-code-global` 双站点；OAuth 设备流 + PKCE；签名账号接口（`yy`/`x-signature`）；积分明细与每日签到；Anthropic Messages 网关。
- `inkstone`：API Key 与 `uaa-token` 控制台；5h/7d 墨点窗口与墨点包；`users/free-grant` 领取；浏览器登录捕获 `uaa-token`；网关剥离 reasoning 字段。
- `raccoon`：粘贴令牌或手机号+密码（AES-CFB 加密）；`points` 余额与 Daily pool；`daily_point_claim` 需验证码时提示手动领取；桌面客户端 1.3.0 头（AsyncOpenAI/Python + x-client-*）与 `X-RACCOON-Session/Turn-ID`。
- `autoclaw` / `autoclaw-cn`：粘贴 accessToken；refresh 轮换；wallets v2/v1 积分；连续签到卡片领取；官方聊天头 + 系统提示词 WAF 改写。
- `workbuddy` / `workbuddy-ai`：API Key 或粘贴令牌；`/v3/config` 模型；`get-user-resource-summary` 额度窗口；`daily-checkin` 签到；CLI 头与内容块消息。
- `deveco`（防非客户端拒绝）：官方 0.3.1 请求头与 UA、
  `ses_`/`msg_` 30 字符会话/任务 ID（≤32）、no-stream 路径改写、`exitSessionQueue`、403 账号暂停识别与暂停期短路、欧洲时区 451。
- `phanthycode`（防非客户端拒绝）：OAuth PKCE；`phanthy-codeo/0.2.23` persona 头（含 12 字段 `x-phanthy-cli-device`）；401 刷新；`disabled_account`/封禁与 `request_not_authorized` 403 分类。
- `codearts`：华为云 OAuth（PKCE + ES256 DPoP）与粘贴临时凭据；SDK-HMAC-SHA256 签名；CodeArts Agent UA 与稳定 `x-ot-session-id`；`benefit/claim` 每日领取。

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
  H --> P6[MegaseekPlugin]
  H --> P7[QwenworkPlugin]
  H --> P8[QwenworkIntlPlugin]
  P1 --> D1[(plugin-auth.json: dtmaas)]
  P2 --> D2[(plugin-auth.json: tokenhub)]
  P3 --> D3[(plugin-auth.json: zhipuai)]
  P4 --> D4[(plugin-auth.json: zhipu-qingyan)]
  P5 --> D5[(plugin-auth.json: bailian)]
  P6 --> D6[(plugin-auth.json: megaseek)]
  P7 --> D7[(plugin-auth.json: qwenwork)]
  P8 --> D8[(plugin-auth.json: qwenwork-intl)]
  P1 --> S1[system Chromium + CDP Cookie]
  P1 --> API1[maas.antdigital.com / maas-api.antdigital.com]
  P2 --> S2[腾讯云 OAuth 回环]
  P2 --> API2[tokenhub.tencentcloudapi.com / tokenhub.tencentmaas.com]
  P4 --> S4[system Chromium + CDP refresh_token]
  P3 --> API3[open.bigmodel.cn / console.bigmodel.cn]
  P4 --> API4[chatglm.cn]
  P5 --> API5[dashscope.aliyuncs.com / maas.aliyuncs.com / coding.dashscope.aliyuncs.com]
  P5 --> API6[business.aliyuncs.com BSS（可选）]
  P6 --> API7[api.megaseek.dev + 本地账本 megaseek-usage.json]
  P7 --> API8[gateway.qwenwork.cn（Device Flow + COSY）]
  P8 --> API9[gateway.qwenwork.ai（Device Flow + COSY）]
```

29 个 provider 不共享任何模块级可变状态；插件实例内部缓存（TokenHub 的 `credentialCache`、`catalogCache`，DTMaaS 的 `activeBrowserLogin`，清言按账号的 Cookie jar 与续期任务，MegaSeek 的账本内存镜像与探测去重表，QwenWork 的 60 秒刷新缓存与目录/额度缓存）都按插件工厂闭包隔离，账号切换通过 `getAuth()` 实时读取。

## 8. 模块级接口摘要（TokenHub）

`src/vendors/tokenhub/index.mjs` 导出 `TokenhubPlugin`、`_tokenhub`、默认导出 `TokenhubPlugin`。`_tokenhub` 包含：

- 常量：`ID`、`NAME`、`NPM`、`AUTH_OPTION_SPECS`、`DEFAULT_OPTIONS`、`MISSING_CONTROL_HELP`、`MODEL_TAGS`、`SITES`、`PERSONAL_PLAN_SERIES`；
- 认证/配置：`keyOf`、`extractApiKey`、`apiKeyProblem`、`keyTypeOf`、`oauthOf`、`cloudOf`、`siteOf`、`regionOf`、`normalizeBaseURL`、`normalizeOptions`、`collectRawOptions`、`resolveOptions`、`baseURLOf`、`planBaseURLOf`、`consoleBaseURLOf`、`apiRegionOf`、`cloudContextOf`、`resolveTargetURL`、`portalForSite`；
- 腾讯云：`tc3Authorization`、`cloudApiCall`、`cloudApiErrorKind`、`fetchTencentAccountIdentity`、`buildOAuthAuthorizeUrl`、`callbackUrlOf`、`tokenBaseOf`、`tokenFromCallbackQuery`、`getTempCred`、`refreshUserToken`、`beginOAuthLogin`、`ensureTencentCloudCredential`；
- 云 API：`describeCloudApiKey`、`listCloudApiKeys`、`rankApiKeyCandidates`、`discoverApiKey`、`describeTokenPlanPersonalPackage`、`describeTokenPlanPersonalSharedKey`、`describeTokenPlanPersonalSharedKeySecret`、`describeTokenPlanPersonalModelList`、`describeUsageRank`、`listCloudModels`、`verifyKeyAtBase`；
- 模型/额度/网关：`lookupModelSpec`、`parseTokenCount`、`isKnownNonChat`、`MODEL_SPECS`、`modelsUrl`、`fetchApiModels`、`cloudModelMap`、`normalizeModel`、`buildProviderModels`、`listModelsForAccount`、`formatAmount`、`formatTokens`、`parseTime`、`tierLabelOf`、`usageFromData`、`usageError`、`readUsage`、`gatewayFetch`、`requestHeaders`、`stripModelPrefix`、`mapGatewayBody`、`classifySignIn`、`handleResponse`、`readRequest`。

`_internal` 仍只包含 DTMaaS 的内部对象（历史测试依赖），`_tokenhub` 为 TokenHub 内部对象，`_zhipu` / `_qingyan` 为智谱套件的内部对象，`_bailian` 为百炼内部对象，`_megaseek` 为 MegaSeek 内部对象，`_qwenwork` 为千问办公双站点内部对象；多厂商共享函数建议直接从 `src/shared/*` 引用。七个内部对象互不覆盖。

## 9. 测试与沙箱

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm test                  # 593 项：592 通过、1 项真实浏览器测试跳过
npm run test:dtmaas
npm run test:tokenhub
npm run test:zhipu
npm run test:bailian
npm run test:megaseek
npm run test:sybil
npm run test:qwenwork
npm run check
$env:DTMAAS_BROWSER_TEST="1"; npm run test:browser   # 可选：真实 Chromium CDP 捕获测试
```

TokenHub 测试使用本地 `127.0.0.1` HTTP 模拟：

- `test/tokenhub/oauth.test.mjs`：真实回环监听（`portStart: 0`）验证 OAuth 回调、state 校验、超时/取消/端口耗尽；
- `test/tokenhub/integration.test.mjs`：单个本地 HTTP 服务同时模拟 OAuth 授权页、OAuth 后端、TC3 云 API 与数据面 `/v1`、`/plan/v3`，覆盖 Plan Key 自动发现、手动 Key、标准 Key 自动发现、无 Key 与换取失败五条路径。
- `test/zhipu/`：88 项，沿用原 `opencode-zhipu-auth` 的 83 项测试并新增 `browser.test.mjs` 5 项，覆盖开放平台 API Key 与浏览器登录/模型/思考档位/结构化输出/余额与配额、清言签名/设备号/刷新轮换/访客拒绝、Ask/Agent SSE 与工具信封、每日签到、浏览器登录与本地 HTTP 集成测试。
- `test/bailian/`：50 项，覆盖两种 API Key 登录、浏览器登录捕获控制台 Cookie、官方 `/api/v1/models` 分页与字段映射、Coding `/v1/models`、非对话过滤、地域/业务空间端点、阿里云 RPC 签名与 BSS 余额、Coding Plan 窗口、OpenAI/DashScope 错误分类与网关流式；本地 HTTP 端到端同时模拟百炼模型/对话与 BSS，并独立校验 BSS 签名。
- `test/megaseek/`：38 项，覆盖 API Key 登录校验与网络容错、配置/选项归一化、模型目录拉取与内置规格兜底、`x-quota-*` 窗口与本地账本（按 Key 哈希、不倒退、跨 UTC 日滚动）、`usageOfResponse` 的 JSON/SSE 用量解析、429 两种语义的 `Retry-After` 处理；本地 HTTP 端到端验证登录、模型、流式对话、额度入账与探测去重。
- `test/sybil/`：41 项（plugin 8、browser 5、models 5、quota 11、gateway 8、integration 3），覆盖 API Key 零 token 校验与网络容错、浏览器登录捕获 sybil.com 会话 Cookie 并校验 `/api/account/me`、公开 `/v1/models` 归一化与非对话过滤、Credits 微美元换算、套餐月/周额度与近 30 天用量窗口、`unbilled` 免费预览提示、Hub 接口鉴权/部分失败/脱敏、OpenRouter 错误分类与流式透传；本地 HTTP 同时模拟推理 API 与 Hub 账号接口做端到端验证。
- `test/qwenwork/`：22 项（plugin 6、cosy 4、models 6、integration 6），覆盖国内/国际双站点独立 Device Flow 登录与凭据不覆盖、过期 token 刷新与轮换回写、COSY 编码与签名头、PKCE、新旧目录合并（chat-modes v2 去重/过滤/排序）、`account-context` + `wallets` 积分余额（国际版 0/小数/负残留与 wallets 404 回退）、双层 SSE 转换、工具调用 index 归一化、非流式聚合与 401 过期标记。
- `test/shared/browser.test.mjs`（6 项）：共享浏览器模块的 Cookie 过滤/排序、浏览器查找与参数、登录轮询成功/超时/窗口关闭/启动失败/取消与清理。
- `test/zhipu/browser.test.mjs`（5 项）：`zhipuai` 浏览器登录方法、拉起页面、捕获 `bigmodel_token_production`、过期 JWT 超时、取消与新登录替换旧登录。

隔离 Magpie 沙箱模板（Windows Git Bash，不触碰真实 `~/.config/magpie`）：

```bash
sb=$(mktemp -d)
export HOME="$sb" USERPROFILE="$sb" XDG_CONFIG_HOME="$sb/.config" XDG_CACHE_HOME="$sb/.cache" MAGPIE_ADDR=127.0.0.1:3499
magpie plugin add "D:/Agent/插件/packages/opencode-llm-providers" </dev/null
magpie plugin list --json                      # provides: 29 个（新增 codearts、deveco、inkstone、minimax-code、minimax-code-global、opencode-zen-free、autoclaw、autoclaw-cn、phanthycode、qiniu、raccoon、workbuddy、workbuddy-ai、bosagent）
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

## 10. 发布清单（0.6.0：新增 MegaSeek provider）

- [x] `opencode.mjs` 导出 `DtmaasPlugin`、`TokenhubPlugin`、`ZhipuPlugin`、`ZhipuQingyanPlugin`、`BailianPlugin`、`MegaseekPlugin`，无其他导出；`index.mjs` 导出函数与内部对象（`_internal`、`_tokenhub`、`_zhipu`、`_qingyan`、`_bailian`、`_megaseek`）。
- [x] `opencode2.mjs` 与升级前字节一致（`test/dtmaas/plugin.test.mjs` 与 `test/tokenhub/plugin.test.mjs` 均校验）。
- [x] `package.json`：name `opencode-llm-providers`、version `0.6.0`、description/keywords 覆盖六个 provider、`magpie.name` 为「大模型插件提供商」（≤80 字节单行）、`magpie.summary.zh/en` ≤300 字节单行、`magpie.options` 为六个 provider 开关并集（9 键，新增 `seed_usage`）、`files` 包含 `src/` 与 `docs/`。
- [x] `npm run check` 通过（语法 + 348 项测试，1 项按环境变量跳过）。
- [x] MegaSeek provider：`test/megaseek/` 38 项全部通过（配置/模型/额度账本/网关/本地 HTTP 端到端）；隔离 Magpie 沙箱用本地模拟 MegaSeek 服务验证登录、`quota megaseek --json`、`provider models megaseek`、`provider test megaseek deepseek-v4.1-flash`。
- [x] 隔离 Magpie 0.1.7042 沙箱中多个 provider 同时注册；`tokenhub` 登录/额度/模型/网关、智谱 provider 模型目录、`bailian` 登录/余额/模型/网关均验证通过；真实 Chrome 沙箱中 `zhipuai`、`bailian`、`tokenhub` 的浏览器登录均成功捕获并保存 `metadata.consoleCookie`。
- [x] 包名已改为中性名称 `opencode-llm-providers`，插件显示名为「大模型插件提供商」；README/docs/opencode.json 安装命令已同步更新。旧包 `opencode-dtmaas-auth@0.1.1` 不再更新。
- [x] `opencode-llm-providers@0.4.0` 已通过 `npm stage publish` + 网页 2FA 批准发布（stage id `9ee99fdf-84a7-4d3e-9da6-41e8e9163be0`）；全新 Magpie 沙箱安装成功，`provides` 为 `["bailian", "dtmaas", "tokenhub", "zhipuai", "zhipu-qingyan"]`。
- [x] `opencode-llm-providers@0.5.1` 已发布（stage id `4f209df3-7b59-43ae-b167-73d9b83be699`）；`npm view opencode-llm-providers version` 返回 `0.5.1`。
- [x] `opencode-llm-providers@0.6.0` 已发布（stage id `7ce5d3de-0add-4fe6-803f-c37cca4f20fa`，shasum `423247dec65a5853e220dcf056cf1060ad72c828`）；`npm view opencode-llm-providers version` 返回 `0.6.0`，`dist-tags.latest` 为 `0.6.0`；全新 Magpie 0.1.7156 隔离沙箱安装 `opencode-llm-providers@latest`（实际 `0.6.0`），`provides` 为 `["bailian","dtmaas","megaseek","tokenhub","zhipuai","zhipu-qingyan"]`。
- [ ] 用真实 MegaSeek API Key 验证真实 `GET /v1/models`、流式 `/v1/chat/completions`（含 `x-quota-*` 响应头）、`magpie quota megaseek --json` 与 `magpie provider test megaseek deepseek-v4.1-flash`（本次仅使用公开资料与本地模拟后端验证）。
- [ ] 合入智谱后建议在同一沙箱中再跑一次 `magpie provider models zhipuai` / `magpie quota zhipu-qingyan --json`；旧独立 `packages/zhipu` 已从工作区删除，只需确认用户环境中没有残留的旧插件加载（避免 provider id 冲突）。
- [ ] 用真实阿里云百炼 API Key（按量 / Coding Plan）与只读 AccessKey 验证真实 `GET /api/v1/models`、Coding `/v1/models` 与 BSS `QueryAccountBalance` 字段（本次仅做无凭证接口探测、官方文档向量校验与本地模拟后端验证）。
- [ ] 真实腾讯云账号验证（本次仅使用公开接口探测与本地模拟后端；建议发布前用真实账号执行一次方式一/方式二登录与 `magpie quota`，确认 `DescribeTokenPlanPersonalPackage`、共享 Key、`DescribeApiKey` 与 `DescribeUsageRankList` 的真实返回字段）。

## 11. 发布清单（0.7.0：新增 QwenWork 国内/国际双 provider，待发布）

- [x] `opencode.mjs` 导出 8 个插件函数（新增 `QwenworkPlugin`、`QwenworkIntlPlugin`），无其他导出；`index.mjs` 导出函数与 7 个内部对象（新增 `_qwenwork`）。
- [x] `opencode2.mjs` 与社区脚本字节一致；所有包级断言（dtmaas / tokenhub / zhipu / bailian / megaseek）已更新为 8 个导出函数。
- [x] `package.json`：version `0.7.0`、description / keywords / `magpie.summary.zh/en` 覆盖 QwenWork 双站点；`magpie.options` 仍为 9 键（QwenWork 不声明 Plugin options 开关）；`scripts.test` / `check` / `test:qwenwork` 已登记新文件。
- [x] `npm run check` 通过（语法检查 + 370 项测试，369 通过、1 项按环境变量跳过）。
- [x] `test/qwenwork/` 22 项通过，本地 HTTP 模拟 `.cn` / `.ai` 双网关验证双账号同时在线、token 刷新轮换、COSY 签名、新旧目录合并、`account-context` + `wallets` 积分余额、流式/非流式对话、工具调用与 401 过期标记。
- [x] 文档：`README.md`、本文件、`AGENTS.md` 与 `docs/vendors/qwenwork.md` 已同步；上游 MIT 许可声明见 `docs/vendors/qwenwork-LICENSE`。
- [ ] 用真实国内账号与国际账号分别执行 `magpie plugin login qwenwork` / `magpie plugin login qwenwork-intl`，确认两站可同时在线、互不覆盖，并验证 `magpie quota qwenwork --json`、`magpie quota qwenwork-intl --json` 与 `magpie provider test qwenwork flash` / `magpie provider test qwenwork-intl qwork-auto`。
- [ ] 执行 `npm pack --dry-run`、`npm stage publish` + 网页 2FA 批准发布 `0.7.0`，核验 `npm view opencode-llm-providers version` 为 `0.7.0`，并在全新 Magpie 沙箱确认 `provides` 包含全部 8 个 provider。

## 12. 发布清单（0.8.0：新增 Sybil provider，待发布）

- [x] `opencode.mjs` 导出 9 个插件函数（新增 `SybilPlugin`），无其他导出；`index.mjs` 导出函数与 8 个内部对象（新增 `_sybil`）。
- [x] `opencode2.mjs` 与社区脚本字节一致；所有包级断言（dtmaas / tokenhub / zhipu / bailian / megaseek / qwenwork）已更新为 9 个导出函数与 9 个 provider。
- [x] `package.json`：version `0.8.0`、description / keywords / `magpie.summary.zh/en` 覆盖 Sybil；`magpie.options` 仍为 9 键（Sybil 复用 `include_non_chat`）；`scripts.test` / `check` / `test:sybil` 已登记新文件。
- [x] `npm run check` 通过（语法检查 + 411 项测试，410 通过、1 项按环境变量跳过）。
- [x] `test/sybil/` 41 项通过，本地 HTTP 同时模拟推理 API 与 Hub 账号接口验证登录、浏览器 Cookie 捕获、模型目录、额度/用量窗口、错误映射与流式透传；真实接口只读探测确认 `/v1/models` 返回 110 个条目（107 个对话模型）且无效 Key 被零 token 校验拒绝。
- [x] 文档：`README.md`、本文件、`AGENTS.md` 与 `docs/vendors/sybil.md` 已同步。
- [ ] 用真实 Sybil 账号执行 `magpie plugin login sybil`（方式 1 与方式 2）、`magpie quota sybil --json`、`magpie provider models sybil` 与 `magpie provider test sybil zai-org/GLM-5.3-Flash`，确认真实套餐额度字段与浏览器登录 Cookie 捕获。
- [ ] 执行 `npm pack --dry-run`、`npm stage publish` + 网页 2FA 批准发布 `0.8.0`，核验 `npm view opencode-llm-providers version` 为 `0.8.0`，并在全新 Magpie 沙箱确认 `provides` 包含全部 9 个 provider。

## 13. 发布清单（0.9.0：新增 SenseNova / FreeCode / SCNet / WPS 灵犀 / Trae CN+Global，已发布）

- [x] `opencode.mjs` 导出 15 个插件函数（新增 `SenseNovaPlugin`、`FreecodePlugin`、`ScnetPlugin`、`WpsLingxiPlugin`、`TraeCnPlugin`、`TraeGlobalPlugin`），无其他导出；`index.mjs` 导出函数与内部对象（新增 `_sensenova`、`_freecode`、`_scnet`、`_wpsLingxi`、`_trae`）。
- [x] `opencode2.mjs` 与社区脚本字节一致；所有包级断言（dtmaas / tokenhub / zhipu / bailian / megaseek / sybil / qwenwork）已更新为 15 个导出函数与 15 个 provider。
- [x] `package.json`：version `0.9.0`、description / keywords / `magpie.summary.zh/en` 覆盖新厂商（摘要 ≤300 字节）；`magpie.options` 保持 9 键；`scripts.test` / `check` / `test:<vendor>` 已登记新文件。
- [x] `npm run check` 通过（语法检查 + 476 项测试：475 通过、1 项按环境变量跳过）。
- [ ] 用真实账号验证各新 provider 的登录、额度、签到与一次真实推理（sensenova / freecode / scnet / wps-lingxi / trae-cn / trae-global）。
- [x] 执行 `npm pack --dry-run`（147 files，shasum `412ab5fe27227562af9a89436c0fa9a425b1e954`）与 `npm stage publish`（stage id `4bf4e5cb-b1c8-43e8-9b6f-06aa9cf9d553`）+ 网页 2FA 批准发布 `0.9.0`；`npm view opencode-llm-providers version` 返回 `0.9.0`，`dist-tags.latest` 为 `0.9.0`。
- [ ] 在全新 Magpie 沙箱安装 `opencode-llm-providers@latest`，确认 `magpie plugin list --json` 的 `provides` 包含全部 15 个 provider。

## 14. 发布清单（0.10.0：新增 Zen Free / 七牛云 / MiniMax / 端砚 / 小浣熊 / AutoClaw / WorkBuddy / DevEco / PhanthyCode / CodeArts，待发布）

- [x] `opencode.mjs` 导出 29 个插件函数（新增 `ZenFreePlugin`、`QiniuPlugin`、`MiniMaxCodePlugin`、`MiniMaxCodeGlobalPlugin`、`InkstonePlugin`、`RaccoonPlugin`、`AutoClawPlugin`、`AutoClawCnPlugin`、`WorkBuddyPlugin`、`WorkBuddyAIPlugin`、`DevecoPlugin`、`PhanthycodePlugin`、`CodeartsPlugin`、`BosagentPlugin`）；`index.mjs` 同步导出内部对象。
- [x] `opencode2.mjs` 未改动；所有包级断言更新为 29 个导出函数与 29 个 provider。
- [x] `package.json`：version `0.10.2`、description / keywords / `magpie.summary` 更新（zh 272 / en 295 字节），`scripts.test` / `check` / `test:bosagent` 已登记。
- [x] `npm run check` 通过（语法检查 + 558 项测试：557 通过、1 项按环境变量跳过）。
- [x] 已用真实账号逐项验证 0.9.0 之后新增的 provider（模型目录 + `usage` + 部分签到，结论见各 `docs/vendors/<id>.md` 的「真机验证记录（2026-12-30）」）：Trae 37 模型/额度、Raccoon 10 模型/1,599 积分、FreeCode、AutoClaw 7 模型/600 积分、CodeArts 10 模型/积分窗口、PhanthyCode 22 模型/3,000 积分/三窗口、DevEco 1 模型/Hourly 窗口、七牛云 111 模型/本月暂无用量、端砚 8 模型（修复公共目录过滤与弃用模型处理）、MiniMax Code 额度与签到（claimed 400）、WorkBuddy 体验版三窗口与签到 done、WPS 灵犀 15 模型/1,004 智点、SCNet 32 模型/三额度窗口；`sensenova` 本机无真实账号、`inkstone` 仅有 API Key（无控制台 token）、`sybil` 仅有 API Key（需浏览器登录捕获 Cookie），三项对应提示路径已验证。
- [x] 2026-12-30 第二轮全厂商审计与修复：
  - 模型目录：WorkBuddy 改取 `agents[].cli.models`（67 → 23）；PhanthyCode 按 `label/context_window/limits.max_output_tokens/capabilities.reasoning_efforts` 映射（22）；AutoClaw 按 `contextWindow/maxTokens/input/reasoningLevel` 映射（7）；Trae 按 `context_window_tokens/model_capability/multimodal/model_detail_list.max_tokens` 映射（37）；SCNet 过滤 embedding/image/video（32 → 31）；Bailian 过滤 OCR/decision（136 → 132）；TokenHub 过滤 vision-video/decision/ocr（55 → 53）；Qiniu 用 `features` 兜底 tool/reasoning（111）；WPS 灵犀补齐顶层能力字段（15）。
  - 账号池续期：新增共享 `src/shared/renewal.mjs`（`client.auth.lock` 跨进程账号锁 + 锁内重读最新凭据 + 仅消费一次 refresh token + 写回；兼容老宿主 `lock` 桩函数），并接入 AutoClaw / MiniMax / PhanthyCode / Raccoon / CodeArts / DevEco / FreeCode / Trae / SCNet / WorkBuddy 的 `auth.refresh` 与钩子内续期，以及 QwenWork / TokenHub / SenseNova 的钩子内续期；这些 rotating/token 轮换型 provider 统一设置 `keepAlive: false`、`rotating: true`。
  - 针对 SCNet「整池下线」：修复 JWT `exp` 毫秒被当秒导致永不续期、401 格式错误被判 `expired`、带网页会话账号单次 401 不再标记过期；Trae 网关续期后补写回存储。
  - 测试：新增 `test/shared/renewal.test.mjs`（4 项）及各厂商模型解析断言，全量 558 项（557 通过、1 项按环境变量跳过）。
- [ ] 真实推理（会消耗积分）未执行：需按用户同意后再验证 DevEco / PhanthyCode / CodeArts / WorkBuddy 的网关防封行为。
- [ ] 执行 `npm pack --dry-run`、`npm stage publish` + 网页 2FA 发布 `0.10.0`，并在全新 Magpie 沙箱确认 `provides` 包含全部 29 个 provider。

## 16. 发布清单（0.10.2：新增 BosAgent provider，待发布）

- [x] `src/vendors/bosagent/` 建厂：`constants.mjs`（ID/NAME/BASE/官方模型目录/端点表）、`auth.mjs`（凭据解析、BOS-AUTH-V2 请求头集合、PC 配对 URL）、`config.mjs`（选项归一化与 URL 解析）、`models.mjs`（实时 `/official/v1/models` 拉取、目录归一化、本地快照兜底）、`quota.mjs`（Credits 解析、usage/check-in 解析、连续签到奖励表）、`gateway.mjs`（URL 固定 + `/official/v1` 前缀重写 + `x-magpie-sign-in` 契约）、`index.mjs`（`BosagentPlugin` 工厂 + `_bosagent` 内部对象）。
- [x] `index.mjs` 导出 `BosagentPlugin` / `_bosagent`；`opencode.mjs` 只导出插件函数（29 个）。
- [x] `package.json`：description / keywords / `magpie.summary` / `scripts.test` / `test:bosagent` 已登记；英文 summary 压到 295 字节（<= 300）。
- [x] 包级断言更新为 29 个导出函数与 29 个 provider（`test/bailian|dtmaas|megaseek|qwenwork|sybil|tokenhub|zhipu` 的 `Object.keys(opencode)` 期望列表已加入 `BosagentPlugin`，`pluginsOf(opencode).length` 改为 29）。
- [x] `npm run check` 通过（语法检查 + 588 项测试：588 通过、0 失败、0 跳过）。
- [x] `test/bosagent/bosagent.test.mjs` 19 项本地模拟测试全部通过（BOS-AUTH-V2 规范化消息与签名 verify、DER→raw r||s、凭据解析与私钥校验、`signInRecord`、loader、带签名的模型目录与兜底、目录归一化、网关签名与路径固定、401/403/429 语义、`overview`+`entitlement` 额度窗口映射、未登录/后端失败提示）。
- [x] **BOS-AUTH-V2 签名算法已逆向复现**（`bos_sdk.dll` `request_auth.cpp` 反汇编 + 实测）：P-256 ECDSA；消息 `BOS-AUTH-V2\n<user_id>\n<device_id>\n<ts秒>\n<METHOD>\n<target>\n<sha256(body) hex>`；签名 DER 解成 raw r||s（64 字节）base64url；请求头 `x-auth-type: ecc_p256_v2` / `x-user-id` / `x-device-id` / `x-timestamp` / `x-sign` / `bos-nonce`。关键坑：`x-device-id` 必须用 `meta.db` 的 `device_id`（不是登录 JSON `keys[].device_id`，否则 401 session error）；签名编码必须是 raw base64url（DER/hex 会 400）。
- [x] 凭据导入：`importLocalCredential()` 读 `%APPDATA%\BosAgent-cn\host\bos-sdk\meta.db` 的 `cache`（`auth_private_key` / `device_id` / `login`），优先 `node:sqlite`，不可用时回退原始字节扫描；另支持粘贴 JSON（userId + deviceId + privateKey）。
- [x] **推理端点 `Idempotency-Key`**：`POST /official/v1/chat/completions` 强制要求每次请求唯一的 `Idempotency-Key`（UUID），否则 `400 IDEMPOTENCY_KEY_REQUIRED`；该头不参与 BOS-AUTH-V2 签名。`gateway.mjs` 对 POST 自动注入。
- [x] 真机验证（2026-12-31）：带签名 `GET /official/v1/models` 200（6 个模型）；`GET /user/growth/overview` 200（余额 10520 积分、5 小时/7 天 Token 窗口、连续签到 1 天）；`GET /user/billing/entitlement` 200（Free 套餐）；`auth.usage()` 端到端返回 plan/balance/windows/checkin；`POST /official/v1/chat/completions`（`max_tokens:1`）返回 200。
- [ ] 浏览器 PC 配对回调未接入（需要桌面端 SDK 的设备扫描与确认流程）。

## 15. 发布清单（0.10.0 增补：解决 Trae 禁止非客户端登录 + FreeCode 终端暂停语义）

- [x] **解决 Trae CN「禁止非客户端登录 / 非客户端平台访问」**：主对话迁移到 `POST /api/agent/v5/generate`（新增 `src/vendors/trae/v5.mjs`、`v5-template.mjs`）：masticate AES-256-GCM 密封体（`x-request-pin` / `x-requested-at`）、harness 请求头、`reasoning_delta`/`output_text_delta`/`tool_call_delta`/`token_usage`/`request_completion` 事件解析。
- [x] `4011 access_rejected [U002]` 定性为 agent 通道权限而非风控：模板里的 `solo_agent` 账号无权；有工具走 `solo_work_lite`、纯文本走 `chat_v3`，`4011/4023/1005/5900000` 换通道重试，v5 端点缺失（404）才回落旧 `llm_utils_chat`。新增 `v5` 选项（默认开，`false` 强制旧入口）。
- [x] FreeCode：移除未实现的 `x-freecode-resumable` 声明（否则 400 `Invalid resumable attempt payload`），推理改声明 `x-freecode-surface: cli`，把 `client_update_required`（终端暂停）与 `desktop_client_required`（要求桌面端）翻成中文提示并保持 `signIn: kept`。
- [x] `npm run check` 通过（语法检查 + 570 项测试：569 通过、1 项按环境变量跳过）。
- [x] 真机验证：Trae CN 两个账号（文本流、折叠响应、`read` 工具调用与续轮、6 个模型抽查全部 200）；FreeCode 真实账号复现并确认 409 终端暂停提示。
- [ ] 真实推理（会消耗积分）仍未覆盖 DevEco / PhanthyCode / CodeArts / WorkBuddy；FreeCode 在官方恢复终端版前无法直连推理。
- [x] `npm pack --dry-run`：228 files、544.0 kB、shasum `d6de0a4357a8f91c703375bfd634a0154b426979`（含 `src/vendors/trae/v5.mjs`、`v5-template.mjs`）。
- [x] `npm stage publish --registry=https://registry.npmjs.org`：已暂存，stage id `534bfdb5-b62b-410c-ab5d-c1e451e7929f`（tag `latest`）。
- [x] 网页 2FA 已批准：`npm view opencode-llm-providers version` = `0.10.0`、`dist-tags.latest` = `0.10.0`，dist shasum `d6de0a4357a8f91c703375bfd634a0154b426979` / 228 files / 2,020,629 字节与暂存时一致（说明批准的是含 Trae v5 与 FreeCode 修复的包）。

## 16. 发布记录（0.10.3）

- 版本 `0.10.3`：书生·端砚「频繁要求重新登录 + 模型测试 401 invalid API key」修复——模型接口只认 TokenPlan API Key，浏览器登录只拿 uaa-token 的账号必然 401 被判登录过期；现在浏览器/粘贴 token 登录、loader 与 models 都会用控制台 Cookie 自动取回或新建 Magpie 专用 Key（`POST /keys` 需 `Idempotency-Key`，列表只回 masked_key 故先删旧 Key 再建），网关 401 时轮换重试一次；`test/inkstone` 10 项通过。
- 版本 `0.10.2`：FreeCode 真实多轮对话 403 修复——历史带 `tool_use`/`tool_result` 时上游整段拒绝（`403 Free Code hit an unexpected error.`，实测与体积/模型名无关），现在先把工具历史压平成纯文本再发上游，仍 403 则回退原形态；`test/freecode` 18 项通过，全量 593 项（592 通过、1 跳过）。
- 版本 `0.10.1`：仅包含 0.10.0 之后的 FreeCode 修复（中继响应统一语义化、`unsupported_model_route` 中文提示与测试隔离）。
- 2026-12-31：FreeCode `custom-model-403` 两轮排查——① 模型名不在账号资助目录（`auto` → 403 `unsupported_model_route`，目录只有 `free`）；② 真实多轮对话里历史带 `tool_use`/`tool_result` 时上游 403 `Free Code hit an unexpected error.`（实测与体积、模型名无关，纯文本多轮正常）。修复：带工具历史的请求先把历史压平成纯文本再发上游，仍 403 则回退原形态。新增 2 项测试，全量 570 项（569 通过、1 项按环境变量跳过）。
- `0.10.1` 已 `npm stage publish`（stage id `0976b0ce-d809-4f3a-bad8-d397ad2b7f81`，228 files / 545.4 kB / shasum `1b87446982a2fbcc9d950f838835c615d55078fb`）并于 2026-12-31 完成网页 2FA 批准：`npm view opencode-llm-providers version` = `0.10.1`、`dist-tags.latest` = `0.10.1`，线上 dist 与暂存一致。
- `0.10.2` 已发布（网页 2FA 已批准，`npm view` = `0.10.2`，stage id `08cb23ef-e754-43aa-b746-2d6ac5a9de19`，228 files / shasum `3c447b35a55b127df5de3bc6c7f9066615b7faaa`，国内镜像同为 `0.10.2`）；GitHub `main` 同步到提交 `a42781f`（`pushed_at` 2026-12-31T03:24:52Z），仓库 `package.json` = `0.10.2`。
- 若需重新发布：改版本号后 `npm stage publish` + 网页 2FA 批准。
- 发布后核验：`npm view opencode-llm-providers version --registry=https://registry.npmjs.org` 与 `--registry=https://registry.npmmirror.com` 均返回 `0.10.1`（镜像已同步）。
- **插件市场显示旧版本（0.4.0）的根因**：Magpie 市场从 GitHub 仓库 `Stonezz879zz/opencode-dtmaas-auth` 的 `package.json` 读版本，而该仓库自 0.4.0 起未再推送。2026-12-31 已把当前源码按原目录结构覆盖 main（提交 `08e742b`，`pushed_at` 2026-12-31T02:19:55Z），仓库 `package.json` 现为 `0.10.1`、28 个 provider；市场页刷新后即可看到新版本与新的描述。
