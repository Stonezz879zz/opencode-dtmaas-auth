# 阿里云百炼（多厂商插件包内的 `bailian` 供应商）

把阿里云 **百炼 / Model Studio / DashScope** 接入 Magpie / OpenCode 的供应商插件。本插件是 `opencode-llm-providers` 多厂商包中的第五个 provider（其余为 `dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`），账号、模型、额度与网关彼此独立。

- Provider id：`bailian`；模型前缀 `bailian/<model>`（例如 `bailian/qwen3.8-max`、`bailian/qwen3.7-plus`）
- 包名：`opencode-llm-providers`；显示名：**阿里云百炼**
- 推理地址（OpenAI 兼容 Chat Completions）：
  - 按量付费（北京默认）：`https://dashscope.aliyuncs.com/compatible-mode/v1`
  - 业务空间专属域名：`https://{WorkspaceId}.{region-code}.maas.aliyuncs.com/compatible-mode/v1`
  - Coding Plan：`https://coding.dashscope.aliyuncs.com/v1`（国际站 `https://coding-intl.dashscope.aliyuncs.com/v1`）
  - Token Plan：`https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`（通过 `base_url` 覆盖）
- 模型列表：官方 `GET {apiRoot}/api/v1/models`（分页，含上下文/模态/能力/价格）或 Coding/Token Plan 的 `GET {baseURL}/models`
- 余额：阿里云 BSS OpenAPI `QueryAccountBalance`（需要可选的阿里云 AccessKey；百炼 `sk-` Key 本身没有余额接口）
- 零第三方运行时依赖；阿里云 RPC 签名与百炼协议适配均使用 Node 内置模块实现

## 1. 登录方式

| # | 方式 | 输入 | 保存内容 | 适用场景 |
| --- | --- | --- | --- | --- |
| 1 | **百炼 API Key（按量 / Coding Plan / Token Plan）** | API Key | `key` + `metadata.{loginMethod, apiKeyType, apiKeyTypeLabel, site, region, workspaceId?}` | 默认；无余额需求，或不需要阿里云 AccessKey |
| 2 | **百炼 API Key + 阿里云 AccessKey（显示账户余额）** | API Key、AccessKey ID、AccessKey Secret | 方式一全部字段 + `loginMethod: "api-key+accesskey"` + `metadata.aliyunAccessKey.{accessKeyId, accessKeySecret}` | 希望在额度卡片显示阿里云账户可用额度/现金余额 |
| 3 | **浏览器登录（自动获取控制台 Cookie）+ 手动 API Key** | API Key | 方式一全部字段 + `loginMethod: "browser"` + `metadata.consoleCookie` + `metadata.browserCookieDomain` | 需要拉起系统浏览器登录阿里云并自动保存控制台 Cookie；仍使用手动 API Key 推理 |

```powershell
magpie plugin login bailian
```

### Key 类型识别

| Key 前缀 | `apiKeyType` | 默认基础地址 | 说明 |
| --- | --- | --- | --- |
| `sk-sp-...` | `coding_plan` | `https://coding.dashscope.aliyuncs.com/v1`（`site=intl` 为 `coding-intl`） | Coding Plan 专用 Key；Coding Plan 与 Token Plan 均为 `sk-sp-` 前缀，Token Plan 请用 `base_url` 指向其套餐网关 |
| `st-...` | `temporary` | 按量付费默认地址 | 百炼临时 API Key（最长 1800 秒） |
| 其他 `sk-...` | `api_key` | 按量付费地址（旧版公共域名或业务空间专属域名） | 按量付费 API Key |

- `sk-sp-...` Key 在登录时只做本地校验（Coding Plan 的 `/v1/models` 是公开接口，无法用于验证 Key，因此对 `sk-sp-` 不发起在线校验，避免误拒 Token Plan Key）。
- 其他 Key 默认在线校验：`GET {apiRoot}/api/v1/models?page_no=1&page_size=1`。只有明确的认证失败（HTTP 401 或 `InvalidApiKey` / `invalid_api_key`）才拒绝登录并提示「API Key 无效或与当前地域/站点不匹配」；网络错误、5xx、404 等不会阻止保存 Key。可用 `validate_key_on_login: false` 关闭在线校验。
- 方式二只做本地校验（不额外调用 BSS；余额查询在 `auth.usage` 时进行）。AccessKey ID / Secret 只保存到本机 `plugin-auth.json` 的账号 metadata，只用于向配置的 BSS 地址发起 `QueryAccountBalance`，不会发往百炼推理地址，也不会写入日志或错误消息。

### 方式三：浏览器登录（自动获取控制台 Cookie）+ 手动 API Key

1. `magpie plugin login bailian` 选择方式 3，先填写已有百炼 API Key（默认按 `validate_key_on_login` 校验；网络/5xx 不阻塞）。
2. 插件使用共享 `src/shared/browser.mjs` 拉起系统 Chromium（一次性临时 profile + 回环 DevTools 端口），打开 `https://bailian.console.aliyun.com`（`site=intl` 为 `https://modelstudio.console.alibabacloud.com`，可用 `browser_login_url` 覆盖）。
3. 用户在浏览器完成阿里云登录；插件轮询该控制台域下的 Cookie，一旦发现 `login_aliyunid_ticket` / `login_aliyunid` / `login_aliyunid_pk` / `aliyun_session` / `login_current_pk` / `login_aliyunid_csrf` 之一即视为登录成功（匿名页面的 `acw_tc`、`aliyun_lang` 等不会误判）。
4. 成功后关闭浏览器并删除临时 profile，返回 `{ type: "success", key, metadata }`：`metadata.consoleCookie` 为按登录页域名过滤后的 Cookie 头（含 `login_aliyunid_ticket`、`sec_token` 等），`browserCookieDomain` 为登录页主机名；超时、取消、浏览器关闭、新登录替换旧登录都会清理浏览器与 profile。

为什么不能零输入自动获取 API Key：百炼新版 API Key 只在创建成功弹窗中完整显示一次，之后控制台只保留脱敏值，官方 FAQ 明确不提供明文回读；OpenAPI 的 `CreateApiKey` 需要阿里云 AccessKey 且返回的 `PlainApiKey` 也只展示一次。插件不逆向控制台 Key 接口、不读取剪贴板，因此浏览器登录自动捕获 Cookie，API Key 仍由用户填写一次（可在浏览器中创建后复制回来）。如果只需要推理，使用方式 1/2 即可；需要账户余额时可在方式 1/2 基础上另加 AccessKey。

测试与验证：`test/bailian/browser.test.mjs`（5 项）覆盖方法声明、本地校验、捕获 `login_aliyunid_ticket` / `sec_token`、匿名 Cookie 超时、国际站与控制台地址覆盖、取消与新登录替换；隔离 Magpie 沙箱用本地模拟控制台页 + 真实 Chrome 验证 Cookie 被自动捕获并写入 `metadata.consoleCookie`。

### 保存的 metadata

```json
{
  "loginMethod": "api-key+accesskey",
  "apiKeyType": "coding_plan",
  "apiKeyTypeLabel": "Coding Plan / Token Plan 专用 Key",
  "site": "cn",
  "region": "beijing",
  "aliyunAccessKey": {
    "accessKeyId": "LTAI...",
    "accessKeySecret": "..."
  },
  "consoleCookie": "login_aliyunid_ticket=...; sec_token=...",
  "browserCookieDomain": "bailian.console.aliyun.com"
}
```

方式三没有 `aliyunAccessKey`，有 `consoleCookie` / `browserCookieDomain`；方式 1/2 没有 `consoleCookie`。

- 配置了 `workspace_id` 时，metadata 还会保存 `workspaceId`，使该账号后续按业务空间专属域名解析（可在同一插件里同时保有北京默认空间与新加坡业务空间账号）。
- `metadata.baseURL` / `metadata.codingBaseURL` 可选手动覆盖端点（优先于插件选项）。

## 2. 站点、地域与业务空间

百炼的 API Key 与地域绑定，跨地域调用会返回 HTTP 401 `invalid_api_key` / `Incorrect API key provided`。插件按「站点 + 地域 + 业务空间」推导默认端点：

| 地域 `region` | 标签 | 云地域代码 | 旧版公共域名（无 `workspace_id` 时） |
| --- | --- | --- | --- |
| `beijing`（默认） | 华北2（北京） | `cn-beijing` | `dashscope.aliyuncs.com` |
| `singapore` | 新加坡 | `ap-southeast-1` | `dashscope-intl.aliyuncs.com` |
| `hongkong` | 中国香港 | `cn-hongkong` | `cn-hongkong.dashscope.aliyuncs.com` |
| `virginia` | 美国（弗吉尼亚） | `us-east-1` | `dashscope-us.aliyuncs.com` |
| `tokyo` | 日本（东京） | `ap-northeast-1` | 无（必须配置 `workspace_id` 或 `base_url`） |
| `frankfurt` | 德国（法兰克福） | `eu-central-1` | 无（必须配置 `workspace_id` 或 `base_url`） |

- 配置 `workspace_id`（业务空间 ID，例如 `ws-xxxxxxxxxxxx`）后，标准基础地址为 `https://{workspaceId}.{cloud-region}.maas.aliyuncs.com/compatible-mode/v1`，官方模型列表为同源 `https://{workspaceId}.{cloud-region}.maas.aliyuncs.com/api/v1/models`。官方推荐新接入使用业务空间专属域名。
- 未配置 `workspace_id` 且地域没有旧版公共域名（东京、法兰克福）时，选项归一化会直接报错提示配置 `workspace_id`（除非显式提供 `base_url`）。
- `site` 决定控制台/文档链接、Coding Plan 默认域名与 BSS 默认地址：

| `site` | 默认 `region` | 控制台 / keysUrl | Coding Plan host | BSS 默认地址 |
| --- | --- | --- | --- | --- |
| `cn`（默认） | `beijing` | `https://bailian.console.aliyun.com/` | `coding.dashscope.aliyuncs.com` | `https://business.aliyuncs.com` |
| `intl` | `singapore` | `https://modelstudio.console.alibabacloud.com/` | `coding-intl.dashscope.aliyuncs.com` | `https://business.ap-southeast-1.aliyuncs.com` |

端点解析优先级（`endpointsOf`）：

1. `metadata.baseURL`（标准）与 `metadata.codingBaseURL`（`sk-sp-` 套餐 Key）；
2. 显式插件选项：`base_url` 同时覆盖标准与套餐端点（用于 Token Plan 或代理）；`coding_base_url` 只覆盖 `sk-sp-` 套餐 Key；
3. 按账号 metadata 的 `site` / `region` / `workspaceId`（缺省回落到插件选项）推导。

`sk-sp-` Key 默认走 `coding.*` 基础地址；若把 `base_url` 指向 `token-plan...` 地址，则按 Token Plan 使用，额度窗口不会错误显示为 Coding Plan 限额。

## 3. 模型列表（`provider.models`）

### 标准 Key：官方 `/api/v1/models`

```text
GET {apiRoot}/api/v1/models?page_no=1&page_size=50&language=zh-CN
Authorization: Bearer <API Key>
```

- `apiRoot = new URL(baseURL).origin`（如 `https://dashscope.aliyuncs.com` 或业务空间专属域名）。
- 响应：`{ success: true, output: { total, page_no, page_size, models: [...] } }`；按 `total` 与短页停止分页（最多 20 页）。
- `output.models[]` 字段与映射：

| 百炼字段 | Magpie 模型字段 | 说明 |
| --- | --- | --- |
| `model` | `id` | 模型调用 ID，例如 `qwen3.8-max` |
| `name` | `name` | 中文/英文展示名（缺失时用内置目录名或 id） |
| `model_info.context_window` → `max_input_tokens` | `limit.context` | 缺失时用内置目录，默认 `128000` |
| `model_info.max_output_tokens` | `limit.output` | 缺失时用内置目录，默认 `8192` |
| `inference_metadata.request_modality[]`（+ `capabilities: VU`） | `modalities.input` | `Text/Image/Audio/Video` → `text/image/audio/video`；`VU` 追加 `image`、`video` |
| `capabilities[]` 含 `Reasoning` | `reasoning` | 缺失时用内置目录启发值 |
| `features[]` 含 `function-calling` | `tool_call` | `features` 为空时使用内置目录（默认 `true`） |
| `features[]` 含 `structured-outputs` | `structured_output` | `features` 为空时使用内置目录 |
| `published_time` | `release_date` | `YYYY-MM-DD` |
| `prices[]` | `cost` | **不写入**：百炼价格单位为人民币/百万 Token 或按张/次，不转换成美元；`cost` 固定为 0 |
| —— | `api` | `{ id, url: baseURL, npm: "@ai-sdk/openai-compatible" }` |

非对话模型过滤（`include_non_chat: false` 默认）：

- `capabilities[]` 非空且不包含任何对话能力（`TG`、`Reasoning`、`VU`、`Realtime-Chatting`、`Multimodal-Omni`、`Realtime-Omni`）时过滤；
- `provider` 为 `wan` / `kling` / `vidu` / `pixverse` / `tripo` / `happyhorse` / `happywan` 时过滤；
- 模型 ID 命中 `wanx*`、`wan2*`、`qwen-image*`、`qwen-audio*`、`qwen-tts*`、`qwen3-asr*`、`qwen3-tts*`、`cosyvoice*`、`paraformer*`、`sensevoice*`、`sambert*`、`*embedding*`、`*rerank*`、`*-tts`、`*-asr` 时过滤；
- 未知模型保守保留；`include_non_chat: true` 时全部保留。

### Coding Plan / Token Plan Key：`GET {baseURL}/models`

- `https://coding.dashscope.aliyuncs.com/v1/models` 返回 OpenAI 风格列表，例如：
  `kimi-k2.5`、`qwen3.5-plus`、`glm-5`、`MiniMax-M2.5`、`qwen3.6-plus`、`qwen3.7-plus`（2026-12-22 实测，未带鉴权即返回 200；插件仍会携带 Bearer Key）。
- 这类端点没有上下文/模态元数据，插件用内置目录补全：`qwen3.7-plus` / `qwen3.6-plus` / `qwen3.5-plus`（1M 上下文、视觉、思考）、`kimi-k2.5`（256k、视觉、思考）、`glm-5`、`MiniMax-M2.5` 等；输出上限未给出时使用默认 `8192`（保守值，避免超过模型真实上限）。
- 当 `baseURL` 不是 `/compatible-mode/v1`（如 `/v1`）时先试 `{baseURL}/models`，失败再试 `{apiRoot}/api/v1/models`；`/compatible-mode/v1` 则相反。认证失败立即抛出，不回退。
- 只要账号被识别为 Coding Plan（`sk-sp-` Key 且基础地址为 `coding.*`，或显式 `coding_base_url`），模型会带 `tag: "Coding Plan"`（≤16 字符）。

### 失败保护

- HTTP 401 / `InvalidApiKey` / `invalid_api_key` / `invalid access token or token expired`：抛出带 `signIn: "expired"` 的错误，消息为 `阿里云百炼 API Key 无效、被禁用或与当前地域/站点不匹配：…`，不包含 Key 明文。
- 其他失败（5xx、限流、网络、两种列表都失败）：保留上次模型列表，并设置 `Symbol.for("magpie.fellBack") = true` 与 `Symbol.for("magpie.fellBackWhy")`。
- 合法空列表返回普通空对象。

## 4. 网关（`auth.loader(getAuth).fetch`）

1. 基础地址按第 2 节解析；`bailian/<model>` 前缀去掉后发往 `POST {baseURL}/chat/completions`。
2. **URL 固定**：任意宿主/SDK URL 都重写到配置端点，保留端点路径与查询串；可把 `/v1/...` 重写到 `/compatible-mode/v1/...`；`redirect: "error"` 防止重定向泄露 Key。
3. **请求头**：移除旧 `Authorization`、`x-api-key`、`api-key`、`x-goog-api-key`、`proxy-authorization`、`Cookie`、`Origin`、`Referer`、`Host`、`Content-Length/Encoding`、逐跳头、`X-Forwarded-*`、`X-Magpie-*`；写入 `Authorization: Bearer <当前 Key>`；保留调用方的 `X-DashScope-*` 等参数头。
4. **请求体映射**（仅 JSON 对象）：
   - `model` 去掉 `bailian/` 前缀；
   - `messages[].role: "developer"` → `"system"`；
   - `max_completion_tokens` → `max_tokens`（已有 `max_tokens` 不覆盖，随后删除 `max_completion_tokens`）；
   - 其余原样透传（`enable_thinking`、`thinking_budget`、`tools`、`tool_choice`、`response_format`、`stream_options`、`web_search_options` 等）。
5. **响应**：2xx（包括 SSE）直接返回原始 `Response`，不缓冲、不改写；非 2xx 读取正文后按原状态码/原正文返回，移除失效 `Content-Length` / `Content-Encoding` / `Transfer-Encoding`，并按规则加 `X-Magpie-Sign-In`。

### 错误映射（OpenAI 兼容与 DashScope 两套错误体）

| 上游情况 | HTTP | `X-Magpie-Sign-In` | 说明 |
| --- | --- | --- | --- |
| 缺少/无效 API Key、跨地域 Key、`invalid_api_key`、`InvalidApiKey`、`invalid access token or token expired` | 401 | `expired` | 账号需重新登录 |
| 无权限 / 服务未开通 / 模型未开通 / 套餐禁用 / IP 白名单（`AccessDenied`、`access_denied`、`Model.AccessDenied`） | 403 | `kept` | 保留厂商正文 |
| 免费额度用完即停（`AllocationQuota.FreeTierOnly`） | 403 | `kept` | 不标记登录失效 |
| 欠费（`Arrearage`，官方为 HTTP 400） | 400 | `kept` | 充值后重试；不是 Key 失效 |
| 限流 / 配额（`Throttling.RateQuota`、`Throttling.AllocationQuota`、`insufficient_quota`） | 429 | `kept` | 交给 Magpie 限流/故障切换 |
| 参数错误（`InvalidParameter`）、内容安全（`DataInspectionFailed`）、模型不存在（`ModelNotFound`/`NotFound`）、5xx | 原状态码 | 不设置 | 原样返回厂商错误 |
| 无法连接上游 / 上游重定向 | 502 | 不设置 | JSON `upstream_unreachable`，消息已脱敏 |
| 调用方取消 | — | — | 保留 `AbortError` |
| 读取账号失败 / 基础地址无效 | 500 | 不设置 | JSON `auth_unavailable` / `invalid_base_url` |

## 5. 额度 / 余额（`auth.usage`）

### 能力边界

**百炼 `sk-` API Key 没有任何官方的余额、免费额度或 Coding Plan 余量查询 HTTP 接口。** 官方模型列表里的 `prices` 是单价，不是账户余额；`/api/v1/models/limits` 返回的是 QPS/TPM 限流配置，不是可用额度。因此本插件的额度卡片展示：

| 数据 | 来源 | 窗口语义 |
| --- | --- | --- |
| `Coding Plan 限额` | 固定套餐规则（Pro：5 小时 6,000 次、每周 45,000 次、每月 90,000 次） | `aside: true`，仅说明上限与重置规则，**不表示实时余量**（实际余量以百炼控制台为准） |
| `阿里云账户余额` | 阿里云 BSS OpenAPI `QueryAccountBalance`（Version `2017-12-14`，RPC HMAC-SHA1 签名） | `aside: true`，显示可用额度/现金/信控；这是阿里云账户余额，不是百炼专属额度，且不含代金券与储值卡 |
| 无 AK/SK 且非 Coding Plan 账号 | `{ windows: [], error: NO_QUOTA_HELP, signIn: "kept" }` | 说明 API Key 无余额接口，并提示可重新登录选择「百炼 API Key + 阿里云 AccessKey」 |

> 为什么余额窗口是 `aside`：阿里云账户余额是账号级资金，可能同时被 ECS、OSS 等其他云产品消耗；把余额当成百炼额度参与 Magpie 路由会误导流量分配，因此只展示、不参与路由。

### BSS `QueryAccountBalance` 请求

```text
GET https://business.aliyuncs.com/?Action=QueryAccountBalance
  &Format=JSON&Version=2017-12-14&AccessKeyId=LTAI...
  &SignatureMethod=HMAC-SHA1&SignatureVersion=1.0
  &SignatureNonce=<uuid>&Timestamp=<UTC ISO8601>
  &Signature=<percentEncode(base64(HMAC-SHA1(secret + "&", stringToSign)))>
```

- 规范化查询串按参数名排序并做 RFC3986 编码；`StringToSign = "GET&%2F&" + percentEncode(canonicalizedQuery)`；签名密钥为 `accessKeySecret + "&"`。有 STS 临时凭据时追加 `SecurityToken`。
- 响应 `{ Code: "200", Success: true, Data: { AvailableAmount, AvailableCashAmount, CreditAmount, Currency, ... } }`；`display` 形如 `可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）`。
- 错误分类：
  - `InvalidAccessKeyId*` / `SignatureDoesNotMatch` / `InvalidSecurityToken*` → `aliyun_auth`，提示「阿里云 AccessKey 无效或签名校验失败」；
  - `NoPermission` / `Forbidden.RAM` / `NotAuthorized` / `NotApplicable` / `InvalidOwner` → `aliyun_permission`，提示需要 `bss:DescribeAcccount`（建议只读策略 `AliyunBSSReadOnlyAccess`）；
  - 其他（`InternalError`、网络、超时、空余额字段）→ 保留 `signIn: "kept"`，在 `error` 中说明原因，**不会清除已保存的百炼 API Key，也不影响推理**；如果同时是 Coding Plan 账号，会保留 Coding Plan 窗口并附带 `error`。
- 建议权限：为百炼插件单独创建只读 RAM 用户，仅授予 `AliyunBSSReadOnlyAccess`（或自定义策略仅允许 `bss:DescribeAcccount`），不要使用主账号管理员 AccessKey。

### 账号识别与 Coding Plan 判定

- `isCodingPlanAuth`：Key 以 `sk-sp-` 开头且基础地址主机名为 `coding.*` / `coding-*`，或显式设置了 `coding_base_url`。把 `sk-sp-` Key 与 `base_url` 指向 `token-plan...` 时不会标记为 Coding Plan。
- 仅 API Key（无 AK/SK）的普通账号：`auth.usage` 不发网络请求，直接返回配置指引，`signIn: "kept"`。
- 未登录 / 空 Key：返回「未登录阿里云百炼，请先添加 API Key。」。

## 6. 配置项

### 供应商开关（`auth.options` 与 `package.json` `magpie.options`）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `include_non_chat` | `false` | 同时列出图像、视频、语音、向量等非对话模型；与 `dtmaas`、`tokenhub` 共用同一开关键，语义一致 |

### 高级选项（插件 options / `plugins.json` 的 `options` / OpenCode 第二参数）

| 键（兼容别名） | 默认 | 说明 |
| --- | --- | --- |
| `site` | `cn` | 站点：`cn` 中国站 / `intl` 国际站；决定控制台链接、Coding Plan 默认域名与 BSS 默认地址 |
| `region` | `cn` 默认 `beijing`；`intl` 默认 `singapore` | 地域：`beijing` / `singapore` / `hongkong` / `virginia` / `tokyo` / `frankfurt` |
| `workspace_id` / `workspaceId` | `""` | 业务空间 ID（`ws-...`）；配置后标准 API 与官方模型列表使用 `{WorkspaceId}.{region-code}.maas.aliyuncs.com` 专属域名；必须有该地域模型授权 |
| `base_url` / `baseURL` | 按地域推导（如 `https://dashscope.aliyuncs.com/compatible-mode/v1`） | 覆盖标准与 `sk-sp-` 套餐基础地址；必须 `https://`（回环测试允许 `http://`），不能含账号密码/查询串/片段；Token Plan 用户填其套餐网关地址 |
| `coding_base_url` / `codingBaseURL` | `https://coding.dashscope.aliyuncs.com/v1`（`intl` 为 `coding-intl`） | 只覆盖 `sk-sp-` 套餐 Key 的基础地址；显式设置后该账号按 Coding Plan 处理 |
| `bss_endpoint` / `bssEndpoint` | `https://business.aliyuncs.com`（`intl` 为 `https://business.ap-southeast-1.aliyuncs.com`） | 阿里云 BSS OpenAPI 地址，仅用于 `QueryAccountBalance` |
| `timeout_ms` / `timeoutMs` | `20000`（1000–120000） | 模型列表/登录校验/BSS 余额查询的单次超时 |
| `validate_key_on_login` / `validateKeyOnLogin` | `true` | 非 `sk-sp-` Key 登录时调用 `/api/v1/models` 轻量校验；仅认证失败拒绝，网络/5xx 不阻塞 |
| `browser_login_url` / `browserLoginUrl` | `https://bailian.console.aliyun.com`（`site=intl` 为 `https://modelstudio.console.alibabacloud.com`） | 方式三打开的浏览器登录页（http(s) URL） |
| `browser_path` / `browserPath` | `""`（自动查找） | 系统 Chromium 可执行文件；也可用环境变量 `BAILIAN_BROWSER_PATH` / `BAILIAN_BROWSER` / `MAGPIE_BROWSER_PATH` |
| `browser_poll_ms` / `browserPollMs` | `1000`（50–10000） | 方式三轮询控制台 Cookie 的间隔 |
| `browser_login_timeout_ms` / `browserLoginTimeoutMs` | `300000`（100–900000） | 方式三等待登录完成的时长 |
| `include_non_chat` / `includeNonChat` | `false` | 同上方开关 |

选项读取优先级：代码默认值 < `input.magpie.options` / `input.magpie.option`（对象、`options(provider)` 或 `option(provider, key)` 函数形态）< 插件第二参数 `options`。测试注入（非用户配置）：`fetchImpl`、`now`。

示例（本地模拟 / Token Plan）：

```powershell
magpie plugin options bailian '{"base_url":"https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"}'
magpie plugin options bailian '{"workspace_id":"ws-xxxxxxxxxxxx","region":"beijing"}'
```

## 7. 测试与验证

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm run test:bailian    # 50 项
npm test                # 全包 310 项：309 通过、1 项 DTMaaS 真实浏览器测试跳过
```

| 文件 | 覆盖内容 |
| --- | --- |
| `test/bailian/plugin.test.mjs`（13） | 导出五个插件函数、包元数据、config、三种登录方式声明与本地校验、在线校验与网络容错、选项热读取、站点/地域/业务空间端点推导、URL 固定、loader、空态 `provider.models` |
| `test/bailian/browser.test.mjs`（5） | 方式三浏览器登录：方法声明与本地校验、拉起控制台并捕获 `login_aliyunid_ticket`、匿名 Cookie 超时、国际站/自定义登录页与取消、新登录替换旧登录 |
| `test/bailian/models.test.mjs`（11） | 官方 `/api/v1/models` 分页与错误分类、Coding `/v1/models`、字段映射（limits/模态/features/capabilities）、非对话过滤、内置目录补全认知、`listModelsForAccount` 策略与回退、`provider.models` 失败标记 |
| `test/bailian/quota.test.mjs`（9） | 阿里云 RPC 签名官方向量、BSS `QueryAccountBalance` 请求/解析/错误分类、金额与窗口映射、仅 Key 指引、Coding Plan 窗口、AK 余额与 Coding Plan 组合、BSS 失败不误删 API Key、脱敏 |
| `test/bailian/gateway.test.mjs`（9） | 请求头清洗、模型前缀与请求体映射、OpenAI/DashScope 两套错误体分类、响应透传、URL 固定、流式、标准/Coding 基础地址切换、错误与取消 |
| `test/bailian/integration.test.mjs`（3） | 本地 HTTP 模拟百炼官方模型列表、Coding 列表/对话、标准对话与 BSS（校验 RPC 签名）：标准 Key 登录→模型→指南→流式网关→无效 Key→故障回退；Coding Plan Key→`/v1`→标签→限额窗口→套餐对话；API Key + AccessKey→余额窗口与权限失败 |

真实环境验证记录：

- **真实接口探测（2026-12-22，无真实账号）**：
  - `GET https://dashscope.aliyuncs.com/compatible-mode/v1/models` 未带有效 Key 返回 `401` `{"error":{"message":"Incorrect API key provided...","type":"invalid_request_error","code":"invalid_api_key"}}`；
  - `GET https://dashscope.aliyuncs.com/api/v1/models`（及 `dashscope-intl.aliyuncs.com`）返回 `401` DashScope 错误体 `{"code":"InvalidApiKey","message":"Invalid API-key provided.","request_id":"..."}`；
  - `GET https://coding.dashscope.aliyuncs.com/v1/models` 返回 `200`，模型为 `kimi-k2.5`、`qwen3.5-plus`、`glm-5`、`MiniMax-M2.5`、`qwen3.6-plus`、`qwen3.7-plus`（`hasMore: false`）；`GET https://coding.dashscope.aliyuncs.com/api/v1/models` 为 `404`，印证 Coding host 走 `/v1/models`；
  - 阿里云 RPC 签名实现与官方文档固定向量一致（`test/bailian/quota.test.mjs` 断言签名结果为文档示例值）。
- **真实 Magpie 0.1.7042 隔离沙箱验证**（独立临时 `HOME`/XDG + 本地模拟百炼/BSS 后端）：
  - 重新加载统一包后 `magpie plugin list --json` 的 `provides` 为 `["bailian", "dtmaas", "tokenhub", "zhipuai", "zhipu-qingyan"]`；
  - `printf '2\n...' | magpie plugin login bailian` 选择「百炼 API Key + 阿里云 AccessKey」，登录成功并输出 `✓ signed in to 阿里云百炼 · its models are bailian/<model>`；
  - `magpie quota bailian --json` 返回 `plan: "按量付费"` 与 `阿里云账户余额`（`aside: true`，`display: 可用额度 ¥1,234.5 · 现金 ¥1,200（阿里云账户，不含代金券与储值卡）`）；
  - `magpie provider models bailian` 刷新出 `bailian/qwen3.8-max 通义千问3.8-Max`、`bailian/kimi-k2.5 Kimi K2.5`（图像模型按默认过滤）；
  - `magpie provider test bailian qwen3.8-max` 返回 `✓ chat`。

## 8. 已知限制

- **没有 API Key 级额度接口**：百炼 `sk-` Key 无法查询余额、免费额度或 Coding Plan 实时余量；插件只展示 Coding Plan 规则说明（`aside`）与可选的阿里云账户余额（BSS）。免费额度、Coding Plan 实时余量仍以百炼控制台为准。
- **BSS 余额的适用范围**：`QueryAccountBalance` 需要阿里云 AccessKey（`bss:DescribeAcccount`），部分账号类型（如某些 RAM/生态账号）会返回 `NotApplicable`，官方要求主账号 AK；余额为阿里云账号级资金，不含代金券/储值卡，可能被其他云产品共同消耗，因此不参与 Magpie 路由。
- **AccessKey 存储**：AccessKey Secret 以明文保存在本机 `plugin-auth.json` 的账号 metadata（Magpie 维护权限 600），请使用最小权限的只读 RAM 用户；插件不会将其发往百炼推理端点。
- **浏览器登录需要 API Key**：方式三会拉起系统 Chromium 捕获控制台 Cookie，但百炼新版 API Key 无法回读，仍需先填写已有 API Key；如找不到浏览器可改用方式 1/2。阿里云登录 Cookie 名称可能随登录策略调整，若自动检测超时请在浏览器中完成登录或改用方式 1/2/手动 API Key。
- **在线校验的边界**：Coding/Token Plan Key（`sk-sp-`）登录时不做在线校验（Coding 的 `/v1/models` 是公开接口，Token Plan 网关因套餐而异）；普通 Key 只把明确的 401/InvalidApiKey 当作无效，跨地域或权限不足的 403 可能到实际调用/刷新模型时才会暴露。
- **模型元数据**：官方 `/api/v1/models` 的字段以 2026-12 文档与实测为准（`model_info`、`inference_metadata`、`features`、`capabilities`）；若字段变化，解析会保守回落到默认值或静态目录。Coding Plan 的 `/v1/models` 没有上下文/输出限制元数据，静态目录中未给出输出上限的模型使用默认 `8192`（保守上限，可能低于模型真实最大输出）。
- **价格**：`prices` 的单位为人民币/百万 Token、按张或按次，未写入 Magpie 的美元 `cost`，费用显示为 0；实际扣费以阿里云账单为准。
- **Token Plan / 自定义网关**：`sk-sp-` 同时用于 Coding Plan 与 Token Plan；使用 Token Plan 时需将 `base_url` 设为其专属套餐地址（默认按 Coding Plan 处理）。模型目录在 Token Plan 网关上会先尝试 OpenAI 风格 `/models`，失败后回退 `{origin}/api/v1/models`；若两者都不可用则保留上次模型列表。
- **协议范围**：模型统一以 `@ai-sdk/openai-compatible`（Chat Completions）暴露；`loader.fetch` 可转发 `/responses`、`/messages`、`/apps/anthropic` 等路径，但未声明 Anthropic/Responses 专属 SDK 与能力矩阵（例如 Anthropic 路径需要 `x-api-key` 头时本插件仍统一使用 `Authorization: Bearer`，百炼 Coding 网关是否接受 Bearer 需以实际为准）。
- **地域与域名**：东京、法兰克福地域没有旧版公共域名，必须配置 `workspace_id` 或 `base_url`；百炼官方同时存在 `dashscope.aliyuncs.com` 旧域名与 `{WorkspaceId}.{region}.maas.aliyuncs.com` 新域名，推荐使用业务空间专属域名。
- **多账号**：同一插件可保存多个百炼账号（API Key 登录不带 `accountId`，Magpie 按 Key 区分）；每个账号登录后会记录其 `site` / `region` / `workspaceId`，在未显式覆盖 `base_url` 的情况下按账号自身地域解析端点。全局设置 `base_url` 会覆盖所有百炼账号。

## 非对话模型过滤（2026-12-30）

百炼实时目录中的 `decision-model`（决策模型）与 `qwen3.5-ocr` / `qwen-vl-ocr*`（OCR 模型）会以 `TG/VU` 能力混入聊天列表；`isKnownNonChat()` 新增 OCR / decision 识别规则，真机目录由 136 降为 132 个纯对话模型。
