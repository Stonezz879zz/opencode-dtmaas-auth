# DTMaaS 供应商开发说明（历史文档）

> 本文件保留 DTMaaS 供应商接入时的完整分析与验证记录。多厂商重构后，原先位于 `src/*.mjs` 的模块已移动到 `src/vendors/dtmaas/`，共享工具位于 `src/shared/`；包名、provider id `dtmaas` 与登录数据保持兼容。多厂商架构与新增厂商指南见 [../DEVELOPMENT.md](../DEVELOPMENT.md)。

本文记录蚂蚁数科DTMaaS Magpie / OpenCode 供应商插件的开发流程分析、参考实现、系统浏览器登录机制、模块架构、接口定义、配置项、数据流、错误处理与发布清单。用户向文档见 [dtmaas.md](./dtmaas.md)。

---

## 1. Magpie 插件开发流程分析

### 1.1 宿主如何加载与运行插件

参考 Magpie 官方文档（<https://usemagpie.ai/docs/plugins>）与社区仓库 `magpie-community/plugins` 的 `scripts/check.mjs`：

1. **分发形态**：npm 包、git 仓库或本地文件夹；Magpie 社区官方包位于 `packages/<name>/` 并命名 `@magpie-community/opencode-<name>-auth`，第三方包则使用自有 npm 包名（本插件为 `opencode-dtmaas-auth`）与独立 GitHub 仓库；尽量零运行时依赖。本插件仅使用 Node/Bun 内置模块与 Web API（`fetch`、`WebSocket`、`AbortSignal`、`node:child_process`/`fs`/`os`/`path`）。
2. **运行环境**：Magpie 把所有插件加载进同一个 Bun 宿主进程，通过 stdin/stdout 行协议通信；`console.log` 会转到日志，不能写入协议流。npm/git 包不执行 install scripts。
3. **入口解析**：`exports["./server"]` → `main` → `exports["."]` → 根目录 `index.*`。本插件：
   - `main: "./opencode.mjs"`：Magpie / OpenCode 1.x 入口，**只导出插件函数**；
   - `exports["."]: "./opencode2.mjs"`：OpenCode 2.x 入口，默认 `{ id, setup(ctx) }`，与社区 `scripts/opencode2.mjs` 字节一致；
   - `index.mjs`：测试/脚本/文档入口，导出 `DtmaasPlugin`、`_internal` 与默认导出。
4. **导出规则**：每个函数导出、每个 `{ server }` 导出都会被视为插件；OpenCode 1.x 拒绝 `main` 中的非函数导出。helper 只能放在 `_internal` 对象或非入口 `src/*.mjs`。
5. **工厂函数**：`async (input, options) => hooks`。`input` 包括 `client`、`project`、`directory`、`worktree`、`$` 与 `input.magpie`；`options` 是 `plugins.json` 条目或 OpenCode `["name", {…}]` 的第二参数。
6. **实际调用的 hooks**：`config`、`auth`（`methods`、`loader`、`usage`、`refresh`、`checkin`、`action`）、`provider.models`、`chat.headers`。其它 OpenCode hook 不会被 provider 路径调用。
7. **账号作用域**：`getAuth()` 读取当前账号；不要用模块级变量缓存账号；`loader.fetch`、`provider.models`、`auth.usage` 每次调用都重新读取。
8. **发布**：社区仓库维护 `packages/` 与 `registry.json`，版本 bump 后自动发布到 npm；第三方自行发布需声明仓库并打 `magpie-plugin` topic。

### 1.2 Hook 契约

| Hook | 输入 | 返回/语义 |
| --- | --- | --- |
| `config(cfg)` | `{ provider: {} }` | 用 `??=` 声明 `cfg.provider.dtmaas = { name, npm, api, website, keysUrl, models: {} }`，不覆盖用户配置 |
| `auth.provider` | — | `"dtmaas"`，模型形式 `dtmaas/<model>` |
| `auth.options` | — | Provider 编辑器布尔开关数组 `{ key, label, description, default, placement }` |
| `auth.methods[]` | `prompts`、`authorize(inputs, { signal }?)` | `type: "oauth"` 的 `authorize` 返回 `{ url, opened?, instructions, method: "auto", callback }`；`type: "api"` 返回 `{ type: "success", key..., metadata? }` 或 `{ type: "failed", error }` |
| `auth.loader(getAuth, provider)` | `getAuth()` | `{}`（未登录）或 `{ baseURL, apiKey, fetch(input, init) }` |
| `auth.usage(getAuth, provider, opts?)` | `getAuth()`、`{ signal }` | `{ plan, user, windows, signIn }` 或 `{ windows: [], error, signIn }` |
| `provider.models(provider, { auth, signal })` | 旧模型映射、当前账号 | `{ [id]: Model }`；认证失败抛 `{ signIn: "expired" }`；其他失败可返回 `provider.models` 或带 `Symbol.for("magpie.fellBack")` 的副本 |
| 模型 `api` | — | `{ id, url, npm }`；`@ai-sdk/openai-compatible` 走 Chat Completions |

`auth.usage` 窗口：省略 `used` 表示未知；只有 `display` 或无 `balance/used/amount/limit` 的窗口只展示；`aside: true` 不参与路由；`balance` 窗口是预付钱包，`0` 视为用尽；`balanceText` 替换“N points left”的文案。

登录状态：`X-Magpie-Sign-In` 取 `expired`（需重新登录）、`kept`（保持状态）、`renewed`；`provider.models` 抛出带 `signIn` 的错误等价。响应头缺失时，401 默认标记账号失效，`auth.usage` 成功无 `signIn` 可清除标记。本插件额度成功返回 `signIn: "kept"`；浏览器会话失效返回 `signIn: "expired"`；传输/5xx/格式错误返回 `signIn: "kept"`。

### 1.3 参考实现分析

#### 1.3.1 系统浏览器登录：WorkBuddy / Trae / AStudio

| 参考 | 浏览器登录方式 | 凭证获取 | 本插件取舍 |
| --- | --- | --- | --- |
| `@magpie-community/opencode-workbuddy-auth` | `authorize` 请求登录状态端点，返回登录 URL，Magpie 宿主用系统浏览器打开；`callback` 轮询 `/v2/plugin/auth/token`，超时 5 分钟、约 1 秒间隔，可重试未就绪码 | 服务端 OAuth 风格轮询返回 access/refresh 等（**不是**浏览器 Cookie） | 借鉴“`authorize` 立即返回 + `callback` 持续等待、取消/超时/重试”的契约；DTMaaS 没有设备轮询接口，因此改为 CDP 捕获 Cookie |
| `@magpie-community/opencode-trae-auth` | 返回 `https://trae.cn/authorization?...&auth_callback_url=http://127.0.0.1:<port>/authorize`，宿主打开系统浏览器；本地 HTTP server 接收 OAuth 回调，解析 URL 参数中的 JWT 并交换 token | 授权回调参数 / token 交换 | 借鉴“本地回环 + 随机端口 + 可取消/超时 + 自动关闭”的思路；DTMaaS 没有 OAuth 回调地址，无法用回调取 HttpOnly Cookie |
| `@magpie-community/opencode-astudio-auth` | 插件用系统 Chromium（默认注册浏览器/常见安装路径/显式路径）、一次性临时 profile、CDP 打开登录页，轮询浏览器 Cookie 直到命中会话，再校验/交换模型凭据；返回 `{ url:"", opened:true, instructions, method:"auto", callback }` | CDP 读取 `token/account_id/ssoSessionId` 等网页会话 Cookie，存 `metadata.session` | 本插件采用同类 **系统 Chromium + 临时 profile + 回环 CDP + 自动清理** 方案，针对 DTMaaS 捕获 HttpOnly 控制台 Cookie、校验 `userInfo`/`credit/plan/overview`，并用同一 Cookie 自动发现、验证 `BY_CREDIT` API Key |

> 结论：WorkBuddy 依赖厂商设备轮询、Trae 依赖 OAuth 回调；DTMaaS 控制台既无轮询接口也无 OAuth 回调，唯一可复用的会话是 AntCloud IAM Cookie，且关键 Cookie 为 HttpOnly。因此“拉起系统浏览器后自动获取 Cookie”必须通过浏览器调试协议读取，而不能只返回 `url` 让普通宿主打开默认浏览器。

#### 1.3.2 智谱套件（已合入 `src/vendors/zhipu/`）与社区检查

- `opencode.mjs` 只导出函数、`opencode2.mjs` 与社区脚本字节一致、`config` 用 `??=`、`loader.fetch` 每次读 `getAuth()`、URL 固定、错误保留原文 + `X-Magpie-Sign-In`、`provider.models` 的 `magpie.fellBack`/`signIn: "expired"` 语义、假 `fetch` 测试全部沿用。
- `magpie-community/plugins/scripts/check.mjs` 要求：`main` 只导出函数、`exports["."]` 默认 `{id, setup}`、`opencode2.mjs` 字节一致且三者都在 `files`、无静态模型时必须有 `provider.models`、`magpie.*` 长度限制。
- **`@magpie-community/opencode-astudio-auth`** 的浏览器方案同时启发了本插件的 `browser.mjs`（Chromium 查找顺序、Edge 兼容参数、临时 profile、取消/关闭/删除）与“登录时校验会话、过期后重新登录”的行为。
- **`@maodao/magpie-dtmaas`** 验证了 DTMaaS 端点：`GET /v1/models`（`limit` 最大 100、`after_id` 游标）与 `/compatible-mode/v1/models` 回退；`credit/plan/overview` 字段与 Credits `balance`/套餐 `aside` 映射；`free=true` 免费列表；旧实现使用手动 Cookie 或本机 CDP 助手，本插件改为插件内置零助手浏览器登录，并增加自动 API Key 发现。
- **`dsh-antdigital-credits`** 与官方文档确认：Credits 仅能通过控制台会话读取，AK/SK 的 OpenAPI 只返回调用次数/Token 且不含 Credits；公开模型市场目录免鉴权可用。

#### 1.3.3 DTMaaS 控制台 API 依据

| 用途 | 请求 | 凭证 |
| --- | --- | --- |
| 浏览器登录页 | `GET {consoleBaseURL}/console/apiKey` | 无 |
| 会话/租户信息 | `GET {consoleBaseURL}/onexapi/common/spi/userInfo` | 控制台 Cookie |
| 剩余 Credits/套餐 | `GET {consoleBaseURL}/api/v1/tenants/{tenantId}/credit/plan/overview` | 控制台 Cookie |
| 已有 API Key 列表 | `GET {consoleBaseURL}/api/v1/user-tokens/{tenantId}?tokenType=BY_CREDIT\|BY_AMOUNT&pageNum=1&pageSize=100` | 控制台 Cookie（前端 API Key 页面接口） |
| 模型列表主接口 | `GET {baseURL}/models?limit=100&after_id=...` | Bearer API Key |
| 模型列表回退 | `GET {baseURL 对应 origin}/compatible-mode/v1/models` | Bearer API Key |
| 公开模型市场 | `GET {consoleBaseURL}/api/v1/model-service/public/page-list`、`?free=true` | 无 |
| 推理 | `POST {baseURL}/chat/completions` 等 | Bearer API Key |

### 1.4 本插件 Hook 与源码映射

| Hook / 能力 | 源码 |
| --- | --- |
| 包元数据、`opencode2` 契约 | `package.json`、`opencode.mjs`、`opencode2.mjs`、`index.mjs` |
| `config`、三种登录方式、`loader`、`usage`、`provider.models` | `src/index.mjs` |
| 常量、默认值、开关 | `src/constants.mjs` |
| 选项与 URL 校验、URL 固定 | `src/config.mjs` |
| HTTP/超时/取消/错误分类/脱敏 | `src/http.mjs` |
| 系统浏览器查找/启动/CDP Cookie 捕获/登录轮询/清理 | `src/browser.mjs` |
| 控制台 API Key 列表、候选排序、验证 | `src/console.mjs` |
| 模型目录、过滤、免费标记、归一化 | `src/models.mjs` |
| 控制台会话校验、overview 映射、过期判定 | `src/quota.mjs` |
| 网关转发与 sign-in 标记 | `src/gateway.mjs` |

---

## 2. 架构与模块

```text
opencode.mjs / index.mjs / opencode2.mjs
                │
                ▼
          src/index.mjs (DtmaasPlugin)
  ┌─────────────┼────────────────┬──────────────────┐
  ▼             ▼                ▼                  ▼
browser.mjs   console.mjs      quota.mjs         models.mjs       gateway.mjs
  │             │                │                  │                │
  ▼             ▼                ▼                  ▼                ▼
CDP/Chromium  Key 列表/验证   会话/overview     模型目录/过滤      URL/头/体/错误
  └─────────────┴────────────────┴──────────────────┴────────────────┘
                                   │
                         config.mjs / auth.mjs / http.mjs / constants.mjs
```

- **无模块级账号状态**：所有账号通过 `getAuth()` 读取；`browserLauncher`、`browserLauncherOptions`、`fetchImpl`、`now` 仅作测试注入，不保存账号状态。登录会话的“活动句柄”仅存在于单次插件工厂闭包内，用于取消旧窗口，不存凭证。
- **选项调用时读取**：`readOptions()` 每次 hook/authorize/loader/settings 现读；开关变更下一次调用生效。
- **凭证隔离**：Cookie 只去 `consoleBaseURL`（`/onexapi`、`/api/v1/tenants`、`/api/v1/user-tokens`、`/console` 页面）；API Key 只去 `baseURL`（`/v1/models` 验证、推理）；公开模型市场不带认证；推理请求头主动剥离 `cookie`。
- **最小 body 改写**：仅 `model` 前缀、`developer→system`、`max_completion_tokens→max_tokens`；其余字段透传。

---

## 3. 模块职责与关键函数

| 模块 | 主要导出 | 职责 |
| --- | --- | --- |
| `constants.mjs` | `ID`, `BASE`, `CONSOLE_BASE`, `NPM`, `ICON`, `DEFAULT_OPTIONS`, `AUTH_OPTION_SPECS`, 超时/分页/浏览器默认值 | 常量、默认值、开关文案 |
| `auth.mjs` | `keyOf`, `extractApiKey`, `apiKeyProblem` | API Key 读取（`auth.key`/`methods[].key`/`metadata.apiKey`/`access`）与校验 |
| `config.mjs` | `normalizeBaseURL`, `normalizeOptions`, `collectRawOptions`, `resolveOptions`, `baseURLOf`, `consoleBaseURLOf`, `modelEndpoints`, `resolveTargetURL` | 选项规范化（含 `browserPath`、`browserLoginTimeoutMs`、`browserPollMs`）；URL 校验；网关 URL 固定 |
| `http.mjs` | `DtmaasError`, `fetchJson`, `errorFromResponse`, `sanitizeMessage`, `looksLikeAuthFailure`, `jsonError` | 统一超时/取消；HTTP 错误分类；secret 脱敏；JSON 错误响应 |
| `browser.mjs` | `findBrowserExecutable`, `parseWindowsBrowserCommand`, `browserArgs`, `cleanBrowserEnv`, `cookieHeaderFromCookies`, `launchSystemBrowser`, `beginBrowserHarvest`, `removeBrowserProfile` | 查找系统 Chromium；临时 profile + 回环 DevTools 启动；`Storage.getCookies`；Cookie 过滤序列化；登录轮询/校验/超时/取消；关闭与清理 |
| `console.mjs` | `tokenItemsFromPayload`, `rankApiKeyCandidates`, `listConsoleApiKeys`, `fetchActiveConsoleApiKey` | 读取控制台 Key 列表；过滤禁用/过期/无值/编码计划 Key；`BY_CREDIT` 默认优先；逐个 `/v1/models` 验证；失败信息脱敏 |
| `models.mjs` | `fetchAnthropicModels`, `fetchOpenAIModels`, `listAccessibleModels`, `fetchPublicCatalog`, `fetchFreeModelNames`, `isKnownNonChat`, `normalizeModel`, `buildProviderModels`, `listModelsForAccount` | 主/备模型列表；公开目录补全；非对话过滤；免费标记；Provider 模型归一化 |
| `quota.mjs` | `consoleHeaders`, `consoleSessionOf`, `unwrapConsole`, `resolveTenantFromSession`, `fetchCreditOverview`, `verifyConsoleSession`, `formatCredits`, `usageFromOverview`, `usageError`, `readUsage` | 控制台会话校验/自动识别租户；overview 映射；`console_session` 在 `readUsage` 中转为 `signIn: "expired"` |
| `gateway.mjs` | `requestHeaders`, `mapGatewayBody`, `classifySignIn`, `handleResponse`, `gatewayFetch` | 推理转发、SSE 原样透传、错误保留与 `X-Magpie-Sign-In` |
| `index.mjs` | `DtmaasPlugin`, `_internal` | 组装 hooks；浏览器登录方法、仅 Key 登录、活动登录取消 |

---

## 4. 系统浏览器登录机制

### 4.1 触发时机

1. 仅在用户显式调用浏览器登录方法时触发：`auth.methods[0].authorize()` / `auth.methods[1].authorize(inputs)`（Magpie Providers 登录按钮或 `magpie plugin login dtmaas`）。
2. `config`、`auth.loader`、`auth.usage`、`provider.models`、`gatewayFetch` 都不会启动浏览器；额度失效只返回 `signIn: "expired"`，等待用户重新登录。
3. 单飞：插件工厂闭包内 `activeBrowserLogin` 只保留一个待完成句柄；新的浏览器登录会先 `handle.cancel()` 旧会话（关浏览器、删 profile），再启动新会话。
4. 每次登录独立：`mkdtemp(join(tmpdir(), "magpie-dtmaas-login-"))` 新建空 profile；不复用日常浏览器，不读其它 profile。
5. 触发后立即返回 OAuth 风格对象 `{ url: "", opened: true, instructions, method: "auto", callback }`；实际登录等待发生在 `callback()`，宿主/用户通过 `signal` 取消。

### 4.2 浏览器启动

- **查找顺序**（`findBrowserExecutable`）：
  1. 显式 `browserPath` 选项 > 环境变量 `DTMAAS_BROWSER_PATH` > `DTMAAS_BROWSER`；指定后不存在直接报错；
  2. Windows 默认浏览器注册表（`UrlAssociations\http\UserChoice` → ProgId 的 `shell\open\command`），仅接受基名为 `chrome.exe` / `msedge.exe` / `chromium.exe` / `brave.exe`；
  3. 常见安装路径（Windows Program Files/Program Files (x86)/LocalAppData；macOS `/Applications` 与 `~/Applications`；Linux `/usr/bin`、`/snap/bin`、`/opt/google/chrome` 等）。
- **参数**（`browserArgs`）：`--user-data-dir=<profile>`、`--remote-debugging-port=0`、`--remote-debugging-address=127.0.0.1`、`--no-first-run`、`--no-default-browser-check`、`--disable-sync`、`--disable-default-apps`、`--disable-features=Translate,MediaRouter,OptimizationHints`、`--window-size=1280,900`、`--new-window`，Edge 附加 `--edge-skip-compat-layer-relaunch`，最后一个参数是登录 URL。
- **环境**：`cleanBrowserEnv` 复制环境并删除 `__COMPAT_LAYER`、`COMPAT_LAYER`、`CHROME_HEADLESS`、`ELECTRON_RUN_AS_NODE`、`CHROME_CRASHPAD_PIPE_NAME`，避免宿主注入的兼容层/调试变量导致 Chrome 立即退出或行为异常（本机实测 `__COMPAT_LAYER=DetectorsAdminProtection` 会导致浏览器启动即退出）。
- **DevTools 发现**：轮询 profile 下 `DevToolsActivePort` 第一行端口，再 `GET http://127.0.0.1:<port>/json/version` 取 `webSocketDebuggerUrl`；要求 `ws:` 且 host 属于 `127.0.0.1`/`localhost`/`::1`，否则拒绝连接。启动超时默认 15 秒；失败则杀掉子进程并删除 profile。
  - Windows 上 Chrome 首次进程可能把窗口交给新进程后自身退出，因此**不以启动进程退出判定浏览器关闭**；存活状态由 CDP WebSocket 是否仍打开决定。
- **关闭**：`close()` 发送 CDP `Browser.close`，随后 `WebSocket.close`，80ms 后尝试 `kill` 子进程，最后 `rm(profile, { recursive, force, maxRetries: 10, retryDelay: 150 })`；幂等。
- **运行时要求**：需要全局 `WebSocket`（Node.js ≥ 22 / Bun）；缺失时浏览器登录返回可操作错误，仅 API Key 方式仍可用。无第三方依赖。

### 4.3 Cookie 捕获与成功判定

1. `launchSystemBrowser` 建立浏览器级 WebSocket 后返回会话对象 `{ cookies(), isAlive(), close(), loginUrl, executable, profileDir }`；`cookies()` 调用 CDP `Storage.getCookies`（返回全部上下文 Cookie，包括 HttpOnly）。
2. `beginBrowserHarvest` 每隔 `browserPollMs`（默认 1000ms）读取 Cookie 并构造头：
   - 仅保留 `domain` 匹配 `consoleBaseURL` 主机或为其父域的 Cookie（如 `maas.antdigital.com` 接受 `maas.antdigital.com` 与 `.antdigital.com`）；
   - 丢弃空值、非法名称（空白/`;`/`=`/`,`）、含换行/分号的值、无域名、已过期（`expires > 0 && expires*1000 <= now`）的 Cookie；
   - 按域名长度降序、路径长度降序排序，同名只取第一个（更具体域名/更长路径优先）；
   - 序列化为 `name=value; name2=value2`。
3. 当 Cookie 头变化或距上次校验达到 `validateIntervalMs`（默认 5 秒）时执行 `validate(cookie, { signal, timeoutMs })` → `verifyConsoleSession`：
   - `GET /onexapi/common/spi/userInfo` 返回合法 `tenantId`（允许从 `data.userInfo`/`data.user`/`data.account` 等嵌套对象回退 `userId`/`uid`）与可选 `email`；
   - `GET /api/v1/tenants/{tenantId}/credit/plan/overview` 返回结构有效且能映射出至少一个额度窗口（`usageFromOverview` 校验）；
   - 任一失败（含 403/10002 表示尚未登录）捕获为 `lastError` 并继续轮询；浏览器关闭立即失败。
4. Cookie 校验通过后，方式一还需 `fetchActiveConsoleApiKey`：
   - 依次请求 `GET /api/v1/user-tokens/{tenantId}?tokenType=BY_CREDIT`、`BY_AMOUNT`（`pageNum=1&pageSize=100`，Cookie 会话）；
   - 从 `array` / `list` / `items` / `rows` / `records` / `tokens` / 嵌套 `data` 解析候选；过滤禁用/过期/`userEnable`、`systemEnable` 非 `ENABLED`/`status` 非 `1`/`ENABLED`/`ACTIVE` 的记录，跳过 `CODING_PLAN`、空 `tokenValue`、含空白或 >4096 的 Key；
   - 排序：`BY_CREDIT` 默认 Key（0）→ `BY_CREDIT` 非默认（1）→ `BY_AMOUNT` 默认（10）→ `BY_AMOUNT` 非默认（11）→ 未知类型（20/21）；去重后最多验证 12 把；
   - 每把候选调用 `listAccessibleModels(key, apiBaseURL)`（`/v1/models` 分页/回退）验证；401/403/其他错误跳过并继续；
   - 返回 `{ ok, key, tokenId, tokenName, tokenType, source: "console" }` 或脱敏后的失败原因。
5. 满足全部条件才 `return` 成功结果；`beginBrowserHarvest` 的 `finally` 会在 promise 完成前关闭会话并清理 profile。`authorizeBrowserLogin` 再把结果映射为 `{ type:"success", key, accountId: tenantId, metadata }`。

### 4.4 失败判定

| 阶段 | 失败条件 | 结果 |
| --- | --- | --- |
| 输入 | 方式二 API Key 为空/含空白/超长 | `authorize` 抛出 `Error(problem)`，不启动浏览器 |
| 启动 | 无可用 Chromium、`browser_path` 不存在、缺 `WebSocket`、启动 15s 超时、DevTools 非回环、连接失败 | `callback` 返回 failed（错误来自 `launchSystemBrowser`）；已创建的子进程/profile 在 finally/launch catch 清理 |
| 等待 | 浏览器在得到有效会话前关闭（`isAlive()` false 或 `cookies()` 抛错且连接断） | failed：「浏览器登录窗口已关闭，登录未完成，请重新登录。」 |
| 等待 | `browserPollMs` 轮询至 `browserLoginTimeoutMs`（默认 300000ms）仍无有效会话 | failed：超时说明 +（最近错误不是普通未登录时）脱敏短原因；关闭/清理 |
| 取消 | `authorize` 的 `signal` 或 `callback` 的 `signal` abort，或新登录替换旧登录 | `beginBrowserHarvest` 以 `AbortError` 拒绝；`callback` 返回 failed：「登录已取消，已关闭系统浏览器登录窗口。」 |
| Cookie 校验 | `userInfo` 缺 tenantId / overview 结构异常 / 403 | 轮询期间继续；最终按超时失败；若浏览器关闭立即失败 |
| Key 发现（方式一） | Key 列表 403/404/5xx、无启用候选、所有候选 `/v1/models` 验证失败 | failed：提示确认控制台 Key 或改用方式二；不保存仅 Cookie 账号 |
| 脱敏 | 任意失败 | 错误信息经 `sanitizeMessage` 移除 Cookie、输入的 API Key 与 `sk-...` 形态文本，截断 500 字符 |

### 4.5 Cookie 持久化与后续使用

- **持久化位置**：插件不写磁盘凭据文件。`authorize` 成功返回 `metadata`，由 Magpie 宿主写入 `<配置目录>/plugin-auth.json`（与 OpenCode `auth.json` 同形，权限 600）；OpenCode 宿主保存到自己的凭据存储。重新登录同一 `accountId: tenantId` 覆盖旧 metadata。
- **方式一 metadata**：`tenantId`、`consoleCookie`、`email?`、`loginMethod: "browser"`、`apiKeyId`、`apiKeyName`、`apiKeyType`；`key` 为自动发现的 API Key。
- **方式二 metadata**：`tenantId`、`consoleCookie`、`email?`、`loginMethod: "browser"`；`key` 为用户输入。
- **方式三**：`{ type:"api", key, metadata: {} }`，无 Cookie。
- **浏览器 profile 非持久化**：临时 profile 在成功/失败/超时/取消后都会尽力删除（Windows 文件锁通过 `rm` 重试处理）；不在磁盘留下浏览器 Cookie 库。
- **后续请求**：`auth.usage` 读取 `metadata.consoleCookie`、`tenantId`（缺失时 `userInfo` 自动识别）；`consoleHeaders` 只发 `Accept`、`Cookie`、`Referer`、`User-Agent`。`provider.models`/`loader.fetch` 只用 `Authorization: Bearer <key>`。
- **日志**：源码无凭证日志；错误信息通过全局 secrets 列表与 `sk-` 正则脱敏。

### 4.6 登录状态失效后的重新拉起

1. **检测**：`readUsage` 捕获到 `DtmaasError.kind === "console_session"`（控制台 401/403、`errorCode 10002`、`verifyUserSession failed`、`Forbidden`、缺权限）时返回 `signIn: "expired"` 与固定引导文案；Magpie 将账号移入需重新登录。网络、超时、5xx、格式错误保持 `signIn: "kept"`。
2. **仅 API Key 账号**：无 Cookie 时 `readUsage` 在发起网络前返回引导（`kept`），不误标失效。
3. **重新拉起路径**：
   - 用户在 Providers 点击该账号登录，或执行 `magpie plugin login dtmaas`；
   - 选择方式一/方式二 → `authorizeBrowserLogin` → `startBrowserLogin`：若旧会话仍挂着先取消，随后用全新 profile 启动新的系统 Chromium 窗口；
   - 用户完成登录 → 捕获新 Cookie → 校验 → 方式一验证/发现 Key → 返回 success 覆盖旧 metadata；方式二使用新输入的 Key；
   - 新的成功凭据由宿主保存，旧过期标记随账号重新登录解除，`auth.usage` 下次调用用新 Cookie 成功读取并保持 `signIn: "kept"`。
4. **不自动弹窗**：后台额度轮询/模型刷新不会启动浏览器，避免未经用户操作的系统窗口与凭据采集；`cancel()` 可在新登录/宿主取消时关闭旧窗口。
5. **模型 Key 失效**：`provider.models` 的 `kind === "auth"` 抛 `signIn: "expired"`；网关 401/认证类 403 响应写 `X-Magpie-Sign-In: expired` 并保留原正文；需重新登录（方式一将重新发现 Key，方式二输入新 Key，方式三重新输入 Key）。

---

## 5. 接口定义

### 5.1 入口

| 入口 | 导出 |
| --- | --- |
| `opencode.mjs`（`main`） | 仅 `DtmaasPlugin` 函数 |
| `opencode2.mjs`（`exports["."]`） | 默认 `{ id, setup(ctx) }`；与社区 `scripts/opencode2.mjs` 字节一致 |
| `index.mjs` | `DtmaasPlugin`、`_internal`、默认导出 |

### 5.2 工厂函数

```ts
DtmaasPlugin(input?: {
  client?, project?, directory?, worktree?, serverUrl?, $?,
  magpie?: {
    options?: object | ((provider: string) => object),
    option?: object | ((provider: string, key: string) => boolean | undefined),
  },
  fetchImpl?: typeof fetch,
}, options?: {
  base_url?: string; baseURL?: string; baseUrl?: string;
  console_base_url?: string; consoleBaseURL?: string; consoleBaseUrl?: string;
  timeout_ms?: number; timeoutMs?: number;
  include_free_tag?: boolean; includeFreeTag?: boolean;
  use_public_catalog?: boolean; usePublicCatalog?: boolean;
  include_non_chat?: boolean; includeNonChat?: boolean;
  browser_path?: string; browserPath?: string;
  browser_login_timeout_ms?: number; browserLoginTimeoutMs?: number;
  browser_poll_ms?: number; browserPollMs?: number;
  // 测试注入，不属于用户配置：
  fetchImpl?: typeof fetch;
  now?: () => number;
  browserLauncher?: (args) => Promise<BrowserSession>;
  browserLauncherOptions?: object;
}): Promise<Hooks>
```

`BrowserSession` 接口（`launchSystemBrowser` 返回值，亦是测试假实现契约）：

```ts
{
  loginUrl: string,
  executable: string,
  profileDir: string,
  cookies(): Promise<Array<{ name, value, domain, path, httpOnly?, expires?, ... }>>,
  isAlive(): boolean,
  close(): Promise<void>,
}
```

### 5.3 `auth` hook

| 字段 | 值 |
| --- | --- |
| `provider` | `"dtmaas"` |
| `icon`、`keysUrl`、`maxConcurrency: 4` | 同前 |
| `options` | `AUTH_OPTION_SPECS`（3 个布尔开关） |
| `methods[0]` | `{ type: "oauth", label: "浏览器登录（自动获取 Cookie 与 API Key）", authorize(_inputs, { signal } = {}) }`；无 prompts |
| `methods[1]` | `{ type: "oauth", label: "API Key + 浏览器登录（自动获取 Cookie）", prompts: [apiKey(password, validate)], authorize(inputs, { signal } = {}) }` |
| `methods[2]` | `{ type: "api", label: "DTMaaS API Key（仅模型与推理）", prompts: [apiKey(password, validate)], authorize(inputs) }` |
| `loader(getAuth)` | 无 api key 时 `{}`；否则 `{ baseURL, apiKey, fetch(input, init) }` |
| `usage(getAuth, provider, { signal }?)` | 读取 `metadata.consoleCookie` 与 `tenantId`；见额度流 |

浏览器方法 `authorize` 返回：

```js
{
  url: "",
  opened: true,
  method: "auto",
  instructions: "已拉起系统浏览器并打开蚂蚁数科DTMaaS 控制台…",
  async callback(_code, { signal: callbackSignal } = {}) {
    // success: { type: "success", key, accountId: tenantId, metadata }
    // failure: { type: "failed", error: "≤500 字符，已脱敏" }
  },
}
```

方式二输入校验使用 `extractApiKey`（`apiKey`/`key`/`token` 或字符串）与 `apiKeyProblem`（非空、无空白、≤4096），失败时 `authorize` 直接抛错，不启动浏览器。

### 5.4 模型与 usage 返回

模型对象与 `auth.usage` 结构同 README（`id/name/limit/reasoning/tool_call/attachment/temperature/modalities/interoperability/cost/variants/status/api`；`Credits` 钱包窗口 + 月度/套餐 `aside`）。

`auth.usage` 结果：

```js
// 成功
{ plan: "Token Plan for Agent", user: tenantId, windows: [...], signIn: "kept" }

// 浏览器会话过期
{ windows: [], error: "浏览器登录会话已过期…请重新点击登录…", signIn: "expired" }

// 仅 Key / 传输错误
{ windows: [], error: "…", signIn: "kept" }
```

### 5.5 存储结构

```jsonc
// 方式一
{
  "type": "api",
  "key": "sk-...",
  "metadata": {
    "tenantId": "tenant-123",
    "consoleCookie": "sid=...; ...",
    "email": "dev@example.com",
    "loginMethod": "browser",
    "apiKeyId": "tok-...",
    "apiKeyName": "Browser Plan Key",
    "apiKeyType": "BY_CREDIT"
  }
}

// 方式二：同上去掉 apiKeyId/apiKeyName/apiKeyType
// 方式三：{ "type": "api", "key": "sk-...", "metadata": {} }
```

`auth.metadata` 兼容读取 `consoleCookie`/`cookie`/`sessionCookie`、`tenantId`/`tenant_id`、`baseURL`/`apiBaseURL`、`consoleBaseURL`、`apiKey`（`keyOf` 兜底）。

### 5.6 内部导出（`_internal` / `src/*.mjs`）

- `browser.mjs`：`cleanBrowserEnv`、`parseWindowsBrowserCommand`、`findBrowserExecutable`、`browserArgs`、`cookieHeaderFromCookies`、`launchSystemBrowser`（含 `removeBrowserProfile`）、`beginBrowserHarvest`。
- `console.mjs`：`tokenItemsFromPayload`、`rankApiKeyCandidates`、`listConsoleApiKeys`、`fetchActiveConsoleApiKey`。
- `quota.mjs`：`consoleHeaders`、`normalizeTenantId`、`isValidTenantId`、`normalizeConsoleCookie`、`isValidConsoleCookie`、`consoleSessionOf`、`unwrapConsole`、`resolveTenantFromSession`、`fetchCreditOverview`、`verifyConsoleSession`、`formatCredits`、`usageFromOverview`、`usageError`、`readUsage`。
- `models.mjs`、`gateway.mjs`、`config.mjs`、`http.mjs` 导出同旧版，另在 `config.mjs` 增加 `browserPath`/`browserLoginTimeoutMs`/`browserPollMs` 选项字段。
- `index.mjs` 的 `_internal` 汇总上述 `browser`/`console` 导出、`quota.readUsage` 等，供测试与扩展使用；不是公共 OpenCode 接口。

---

## 6. 配置项

### 6.1 布尔开关（`auth.options` + `package.json` `magpie.options`）

| key | label | default | 读取/行为 |
| --- | --- | --- | --- |
| `include_free_tag` | 标记免费模型 | `true` | 官方免费列表命中时写 `free:true` + `tag:"限时免费"` |
| `use_public_catalog` | 使用公开模型目录 | `true` | 公开目录补全与 `isKnownNonChat` 过滤；关闭后不请求目录/不过滤 |
| `include_non_chat` | 列出非对话模型 | `false` | 开启后不按目录过滤图像/视频/音频/Embedding 等模型 |

### 6.2 高级选项

| 键（别名） | 默认 | 范围/校验 | 用途 |
| --- | --- | --- | --- |
| `base_url` (`baseURL`,`baseUrl`) | `https://maas-api.antdigital.com/v1` | https 或回环 http；无用户信息；去 query/hash/末尾斜杠 | 模型列表、推理、Key 验证、`api.url` |
| `console_base_url` (`consoleBaseURL`,`consoleBaseUrl`) | `https://maas.antdigital.com` | 同上 | 浏览器登录 URL、`userInfo`、overview、Key 列表、公开目录、`Referer` |
| `timeout_ms` (`timeoutMs`) | `20000` | 1000–120000 | 模型/目录/额度/登录校验/Key 验证单次请求超时 |
| `browser_path` (`browserPath`) | `""` | 非空路径必须存在 | 显式系统 Chromium 可执行文件；环境变量别名 `DTMAAS_BROWSER_PATH`、`DTMAAS_BROWSER` |
| `browser_login_timeout_ms` (`browserLoginTimeoutMs`) | `300000` | 30000–900000 | 浏览器登录总等待超时 |
| `browser_poll_ms` (`browserPollMs`) | `1000` | 250–10000 | 读取浏览器 Cookie 的轮询间隔；校验重试间隔固定 5 秒（仅当 Cookie 头未变化） |

其它内部/测试参数：`launchTimeoutMs` 默认 15000（DevTools 端口等待）；`validateIntervalMs` 默认 5000；`MAX_SOURCE_KEY_PAGES` 等为代码常量。

优先级：`DEFAULT_OPTIONS` < Magpie 选项（`input.magpie.options/option` 对象/函数、`options(ID)`、`option(ID,key)`）< 插件第二参数 `explicitOptions`。

---

## 7. 数据流

### 7.1 浏览器登录与 Cookie 生命周期

```mermaid
sequenceDiagram
  participant U as 用户/CLI
  participant M as Magpie 宿主
  participant P as DtmaasPlugin
  participant B as 系统 Chromium（临时 profile）
  participant C as maas.antdigital.com
  U->>M: 点击浏览器登录 / magpie plugin login dtmaas
  M->>P: methods[0或1].authorize(inputs, {signal})
  P->>P: 取消旧活动登录（如有）
  P->>B: spawn Chrome/Edge --user-data-dir=临时目录 --remote-debugging-port=0 /console/apiKey（仅回环）
  P-->>M: { url:"", opened:true, instructions, method:"auto", callback }
  B-->>B: 用户完成 DTMaaS 登录（窗口保持打开）
  U->>U: 在窗口内登录
  loop 每 browserPollMs，直至成功/超时/关闭/取消
    P->>B: CDP Storage.getCookies（含 HttpOnly）
    B-->>P: cookies[]
    P->>P: cookieHeaderFromCookies（域/过期/去重/排序）
    opt Cookie 变化或距上次校验≥5s
      P->>C: GET /onexapi/common/spi/userInfo (Cookie)
      C-->>P: tenantId, email?
      P->>C: GET /api/v1/tenants/{tenantId}/credit/plan/overview (Cookie)
      C-->>P: 额度数据
    end
  end
  opt 方式一（零输入）
    P->>C: GET /api/v1/user-tokens/{tenantId}?tokenType=BY_CREDIT（空则 BY_AMOUNT）
    C-->>P: list[]（tokenValue/status/isDefault/tokenType）
    P->>P: 过滤/排序/去重
    loop 候选 Key（最多 12）
      P->>C: GET {baseURL}/models?limit=100 (Bearer 候选)
      C-->>P: 200 → 选中；401/403/其他 → 下一个
    end
  end
  P->>B: Browser.close + ws.close + 移除临时 profile
  P-->>M: callback → success { key, accountId: tenantId, metadata } 或 failed
  M->>M: 持久化 plugin-auth.json（600）
```

### 7.2 额度与失效/重新拉起

```mermaid
sequenceDiagram
  participant M as Magpie 宿主
  participant P as auth.usage / readUsage
  participant C as maas.antdigital.com
  M->>P: usage(getAuth, provider, {signal})
  P->>P: getAuth() → keyOf / consoleSessionOf(auth.metadata)
  alt 无 API Key
    P-->>M: error 未登录, signIn kept
  else 有 Key 无 consoleCookie
    P-->>M: error 仅 API Key 引导（选择浏览器登录）, signIn kept
  else 有 Cookie
    P->>C: 缺 tenantId 时 GET /onexapi/common/spi/userInfo
    P->>C: GET /api/v1/tenants/{tenantId}/credit/plan/overview (Cookie)
    alt 成功
      P->>P: usageFromOverview → Credits 钱包 + 月度/套餐 aside
      P-->>M: { plan, user, windows, signIn: kept }
    else 401/403/10002/verifyUserSession
      P-->>M: { windows:[], error:"浏览器登录会话已过期…重新拉起…", signIn: expired }
      Note over M: 用户点击重新登录 → 重新执行 7.1（新临时 profile、新浏览器窗口、覆盖旧 metadata）
    else 5xx / 网络 / 超时 / 格式
      P-->>M: { windows:[], error:"剩余 Credits 读取失败…", signIn: kept }
    end
  end
```

### 7.3 模型列表与网关

- `provider.models`：`/v1/models` 游标分页（`limit=100`，`has_more` + `last_id`）→ 失败/空列表回退 `/compatible-mode/v1/models`；并行获取公开目录与 `free=true` 列表；`isKnownNonChat` 过滤、目录补全、免费标记；401/403 认证失败抛 `signIn:"expired"`，其它失败 `fellBack`。`provider.models` 在登录校验时也被 `fetchActiveConsoleApiKey` 通过 `listAccessibleModels` 复用（因此登录会额外触发 1–2 次 `/v1/models` 请求）。
- `gatewayFetch`：`readRequest` → 当前 auth/Key → `resolveTargetURL` 固定到配置 base → `mapGatewayBody` → `requestHeaders` 去旧凭证/Cookie/内部头并写 Bearer → `fetch(..., redirect:"error")` → 2xx 原样返回（SSE 不缓冲）/ 非 2xx 保留正文、去 encoding/length、按 `classifySignIn` 写 `X-Magpie-Sign-In` / 网络错误 502 `upstream_unreachable` / 取消保留 `AbortError`。
- `resolveTargetURL` 与 `mapGatewayBody` 的边界同旧文档（保留 `models` 备用模型、`stream_options`、`tools`、`response_format`；仅改 `model` 前缀、developer 角色、`max_completion_tokens`；非 JSON/无变化原样返回）。

---

## 8. 错误处理机制

### 8.1 分类

| 来源 | 分类与处理 |
| --- | --- |
| 模型列表认证失败（401；403 且 `code`/文案为 `invalid_api_key`、`api_key_not_available` 等） | `DtmaasError.kind="auth"` → `provider.models` 抛 `{ signIn:"expired" }`；网关 401/403 写 `X-Magpie-Sign-In: expired` |
| 模型列表其他失败（403 权限/Forbidden、429、408、5xx、网络、超时、格式） | 重试备用端点；全失败返回旧列表副本 + `magpie.fellBack: true` + `magpie.fellBackWhy`；403 非认证响应网关写 `kept` |
| 额度会话失效（401/403/10002/verifyUserSession/无权限） | `kind="console_session"` → `readUsage` 返回 `signIn:"expired"` 与重新登录取向；不泄露 Cookie |
| 额度其它失败（5xx/网络/超时/业务错误/格式） | `readUsage` 返回 error，`signIn:"kept"` |
| `userInfo` 有效但无 tenantId | `kind="console_identity"` → 错误提示；不计为会话过期 |
| 浏览器登录 | 启动/连接/超时/关闭/取消/无 Key → `callback` 返回 `{ type:"failed", error }`；始终清理浏览器/profile；不抛到宿主崩溃 |
| 网关 | 无 Key/401/认证类 403 → `expired`；模型权限 403、429、402 → `kept`；400/404/5xx 原状态无 signIn；网络/重定向 → 502 `upstream_unreachable`；取消 → `AbortError` |

### 8.2 浏览器登录错误矩阵

| 场景 | 失败消息/行为 |
| --- | --- |
| `browserPath` 指定不存在 | 「指定的浏览器可执行文件不存在：…（来自 browser_path 或 DTMAAS_BROWSER_PATH）…」 |
| 无 Chrome/Edge/Chromium/Brave | 「找不到可用的系统 Chromium 浏览器…」；方式三仍可用 |
| 缺 `WebSocket`（Node 20 等） | 「当前运行时没有 WebSocket，浏览器登录需要 Node.js 22+ 或 Bun；也可改用…」 |
| 15s 无 DevTools 端口 | 「浏览器启动超时…」；杀掉子进程、删 profile |
| `/json/version` 返回非回环 WS | 「浏览器返回的 DevTools 地址不是本机回环地址，已拒绝连接。」 |
| 用户关闭窗口 | 「浏览器登录窗口已关闭，登录未完成，请重新登录。」 |
| 轮询总超时 | 「浏览器登录超时：N 秒内未检测到有效的 DTMaaS 登录会话…已关闭登录窗口，请重新登录。」（非普通未登录错误时附最近原因） |
| 取消/被新登录替换 | `handle.promise` 以 `AbortError` 拒绝；`callback` 返回「登录已取消，已关闭系统浏览器登录窗口。」 |
| Cookie 校验 403/10002 | 视为尚未登录并继续轮询直到成功/超时；不把 403 当成账号 Key 失效 |
| 方式一未找到/全部 Key 验证失败 | 返回失败并提示确认控制台 Key 或改用方式二；保留脱敏后的最近原因 |
| 方式二空 Key/多行 | `authorize` 抛 `API Key 不能为空/必须是单行内容…`；不启动浏览器 |
| 任意失败 | 不写入 `plugin-auth.json`；错误经 `sanitizeMessage(secrets=[key,cookie])`，截断 500 字符 |

### 8.3 凭证与隐私规则

1. 不打印 Key/Cookie；错误文案脱敏 `sk-...`、Cookie 与输入 Key。
2. Cookie 仅发送给 `consoleBaseURL` 的登录/会话/额度/Key 列表请求；网关 `requestHeaders` 删除 `cookie`；推理与验证 Key 只发 Bearer。
3. DevTools 只连接 `ws://127.0.0.1|localhost|::1`；`--remote-debugging-address=127.0.0.1`；临时 profile 每次新建并在关闭后删除。
4. 公开模型市场请求不带认证头；`provider.models` 的模型目录、免费列表失败只降级不抛账号错误。
5. 网页登录页地址由 `consoleBaseURL` 决定并校验 `http(s)`；`normalizeBaseURL` 强制 https/回环例外、禁止 URL 账号密码、清空 query/hash。
6. 浏览器登录成功前不返回 success；方式一失败不会保存只有 Cookie 的半账号；失败不写盘。

---

## 9. 测试策略与验证记录

### 9.1 自动化测试

```powershell
cd D:\Agent\插件\packages\opencode-llm-providers
npm run check
# 真实浏览器 CDP 测试（需本机已装 Chromium；会打开并自动关闭一个测试窗口）
$env:DTMAAS_BROWSER_TEST="1"; npm run test:browser
```

测试文件与数量（共 90 项；默认 `npm test` 89 通过 + 1 跳过，设置 `DTMAAS_BROWSER_TEST=1` 后 90 全部通过）：

| 文件 | 数量 | 覆盖点 |
| --- | --- | --- |
| `test/helpers.mjs` | — | 假响应、`makePlugin`/`makeLoader`、`fakeBrowserLauncher`、`authWithConsole`、模型/目录样本 |
| `test/plugin.test.mjs` | 17 | 导出与包规范、`opencode2` 形状、`config`、`auth.options`、三种登录方法、仅 Key 校验、零输入浏览器登录+自动 Key 发现及 metadata、API Key+浏览器登录、无 Key 失败、启动错误/取消、新登录取消旧会话、选项优先级/热读取/浏览器选项范围、loader、fetch 缺失 |
| `test/browser.test.mjs` | 10 | 环境清理、Windows 浏览器命令解析、Chromium 查找顺序/显式路径/错误、参数与 Edge 兼容标志、Cookie 头域/过期/HttpOnly/同名去重/非法过滤、harvest 成功/关闭、无障碍重试与瞬时错误、超时、窗口关闭、启动失败/取消/外部 abort |
| `test/browser-real.test.mjs` | 1 | 真实 Chromium + 本地页面：CDP 读取 HttpOnly Cookie、`Browser.close`、profile 删除（需环境变量） |
| `test/console.test.mjs` | 7 | Key payload 形态、候选排序/过滤/去重、Token 端点请求头、自动选默认 Key 并验证、无效候选跳过与 BY_AMOUNT 回退、无 Key/403/验证失败脱敏、取消透传 |
| `test/models.test.mjs` | 22 | 分页/回退/目录/过滤/免费/归一化/provider.models 成功与回退（同旧版） |
| `test/quota.test.mjs` | 17 | 令牌/ Cookie 校验、overview 映射、会话失效→`signIn:"expired"`、传输失败保持 `kept`、脱敏、hook |
| `test/gateway.test.mjs` | 15 | URL 固定、头/体映射、流式、状态分类、取消、错误 |
| `test/integration.test.mjs` | 1 | 本地 HTTP 模拟浏览器登录：假浏览器会话 Cookie→userInfo/overview→控制台 Key 列表→Key 验证→额度→模型→流式/非流式网关→坏 Key 401→模型 503 回退 |

测试默认不访问真实 DTMaaS、不消耗 Credits；`browser-real.test.mjs` 仅启动本地页面/临时浏览器窗口（由 `DTMAAS_BROWSER_TEST=1` 显式开启）。

### 9.2 真实 Magpie 沙箱验证（Magpie 0.1.7042）

环境：隔离临时 `HOME` / `XDG_CONFIG_HOME` / `XDG_CACHE_HOME`；临时本地 HTTP 模拟控制台（`/console/apiKey` 返回 `Set-Cookie: sid=console-session; HttpOnly; Path=/` 与 `theme=dark`），并实现 `userInfo`、overview、`/api/v1/user-tokens/t-browser`、`/v1/models`、模型目录、聊天接口；真实 Chrome 159。

1. `magpie plugin add <本地目录>` 成功，`provides: ["dtmaas"]`。
2. `magpie plugin options <目录>` 显示三个开关及默认值。
3. 用 `magpie plugin options <目录> '{"base_url":"http://127.0.0.1:<port>/v1","console_base_url":"http://127.0.0.1:<port>","browser_login_timeout_ms":60000}'` 配置模拟控制台。
4. `printf '1\n' | magpie plugin login dtmaas`：显示三种登录方式；选择「1. 浏览器登录（自动获取 Cookie 与 API Key）」后，插件在真实 Magpie 宿主内拉起真实 Chrome；CLI 打印 instructions 后输出 `✓ signed in to 蚂蚁数科DTMaaS · its models are dtmaas/<model>`；登录窗口自动关闭。
5. 模拟控制台日志确认：`GET /console/apiKey` → `GET /onexapi/common/spi/userInfo`（带捕获 Cookie）→ `GET /api/v1/tenants/t-browser/credit/plan/overview` → `GET /api/v1/user-tokens/t-browser?tokenType=BY_CREDIT` → `GET /v1/models?limit=100`（Bearer 自动发现 Key）；`plugin-auth.json` 保存 `type:"api"`、自动 Key、`metadata.{tenantId,consoleCookie,email,loginMethod:"browser",apiKeyId,apiKeyName,apiKeyType}`。
6. `magpie quota dtmaas --json`：`Credits` 主窗口 `balance: 876.5432`、`balanceText: "876.54"`、`display` 正常，套餐/月度 `aside` 窗口存在。
7. `magpie provider models dtmaas`：`✓ 1 models from 蚂蚁数科DTMaaS · 1 new model`，显示 `dtmaas/demo-chat Demo Chat`；`magpie provider test dtmaas demo-chat` 返回 `✓ chat`。
8. 仅 Key 方式的旧行为（无 Cookie）仍由单元/沙箱前一轮验证：`magpie quota` 返回浏览器登录指引；错误矩阵由测试覆盖。

整个验证脚本与模拟服务器仅位于临时目录，不进入插件包。

---

## 10. 发布到 Magpie 插件市场

Magpie 的插件分发分为官方注册表与第三方插件：

- **官方 `registry.json`**：只收录 `magpie-community/plugins` 仓库 `packages/` 下由维护者自己维护的包，**不接受外部新包**；`@magpie-community/*` scope 也只能由维护者发布。
- **第三方（Unofficial）**：本插件使用独立包名 `opencode-dtmaas-auth`，通过 **公开 GitHub 仓库 + `magpie-plugin` topic** 与 **npm 发布**上架；Magpie 的 Plugins 页面会从 GitHub topic 与 npm 搜索索引展示（标注未由 Magpie 审核）。

发布清单与已执行步骤：

- [x] `npm run check` 通过；`DTMAAS_BROWSER_TEST=1 npm run test:browser` 在有 Chromium 的开发机通过。
- [x] `opencode2.mjs` 与 `magpie-community/plugins` 的 `scripts/opencode2.mjs` 字节一致；`main` 只导出函数；`index.mjs` 的 helper 均在 `_internal`。
- [x] `package.json`：`name: "opencode-dtmaas-auth"`、`version: "0.1.1"`、`license: "SEE LICENSE IN LICENSE"`（项目采用 MITNC-1.0，自定义 SPDX `LicenseRef-MITNC-1.0`；上游 `opencode2.mjs` 保留 MIT 许可）、`publishConfig.registry: "https://registry.npmjs.org/"`、`repository/homepage/bugs` 指向 <https://github.com/Stonezz879zz/opencode-dtmaas-auth>；`main`/`exports["."]`/`files` 包含 `opencode2.mjs`、`src/`、`docs/`、`README.md`、`LICENSE`；`magpie.summary` 每语言 ≤300 字节（当前 zh 152 字节、en 155 字节），`name` ≤80 字节，`icon` ≤1 MB。
- [x] README 明确：安装命令、三种登录方式、浏览器登录触发时机/成功失败判定/Cookie 获取路径（CDP、HttpOnly、临时 profile）/持久化（`plugin-auth.json`）/过期重新拉起逻辑、自动 Key 发现的内部接口依赖与降级方式、系统浏览器与 Node ≥22/Bun 要求。
- [x] 在插件根目录初始化 Git 仓库并提交完整源码（入口文件已提交，不依赖构建）。
- [x] 使用 `gh repo create Stonezz879zz/opencode-dtmaas-auth --public --source . --remote origin --push` 创建并推送公开仓库。
- [x] 添加 GitHub topic `magpie-plugin`（以及 `opencode`、`opencode-plugin`、`magpie`），供 Magpie Discover 的 Unofficial 索引发现。
- [x] 使用 npm 官方账号与 Granular Token（stage-only）执行 `npm stage publish` 上传 `opencode-dtmaas-auth@0.1.0`（stage id `dd6a1226-7d1f-4ccd-aab3-53554896c534`）；在 npmjs.com Staged Packages 完成 2FA 批准后，registry `dist-tags.latest` 已为 `0.1.0`。
- [x] `0.1.1`：显示名改为 `蚂蚁数科DTMaaS`、npm `description` 与 `magpie.summary.zh` 改为中文、`magpie.icon` / `auth.icon` 更换为新 SVG 图标；`npm stage publish` 上传（stage id `7d98e868-43d0-4395-a989-568f2beb3e97`）并经维护者 2FA 批准，`dist-tags.latest` 已为 `0.1.1`。
- [x] 发布后核验：`npm view opencode-dtmaas-auth version` 返回 `0.1.0`；<https://usemagpie.ai/p/opencode-dtmaas-auth> 与 <https://usemagpie.ai/p/github/Stonezz879zz/opencode-dtmaas-auth> 返回 HTTP 200；全新 Magpie 沙箱中 `magpie plugin add opencode-dtmaas-auth` 安装成功并识别 `provides: ["dtmaas"]`；`magpie plugin add github:Stonezz879zz/opencode-dtmaas-auth` 同样安装成功。
- [ ] 每次发布新版本：更新 `version` → `npm run check` → 提交并推送 GitHub → `npm publish`；GitHub topic 保持 `magpie-plugin`。

发布说明需注明：浏览器登录依赖本机 Chromium 与 CDP；自动 Key 发现依赖控制台 `user-tokens` 接口；Cookie 过期需重新登录；本包为第三方非官方插件。

---

## 11. 已知限制与后续扩展

1. **系统浏览器限制**：仅支持 Chromium 系（Chrome/Edge/Chromium/Brave）与提供全局 `WebSocket` 的运行时（Node ≥22/Bun）；Firefox/Safari 不支持 CDP Cookie 捕获。无浏览器/无桌面环境使用方式二/三。
2. **临时 profile 的取舍**：不复用日常浏览器会话（每次需在窗口内登录一次）；换取了不读取用户浏览器文件、不落盘浏览器 Cookie、支持多账号隔离。
3. **控制台内部接口稳定性**：`userInfo`、`credit/plan/overview`、`user-tokens`（`tokenValue` 字段）、公开模型市场均非官方承诺稳定的 OpenAPI；若 `user-tokens` 变化，方式一失败会引导使用方式二手动输入 Key。更新时修改 `src/console.mjs` / `src/quota.mjs` / `src/models.mjs` 并补测试。
4. **Key 自动发现策略**：只读现有 Key，不创建/重置/修改控制台 Key；`BY_CREDIT` 优先、默认 Key 优先；`CODING_PLAN` 跳过；若用户有多把不同用途的 Key，可选方式二明确指定。自动发现只验证 Key 有模型访问权限（`/v1/models`），不发送真实对话。
5. **Cookie 过期不自动续期**：`signIn:"expired"` 后需用户显式重新登录；后台不弹窗。若未来需要静默续期，可研究控制台刷新机制或本地助手，但当前不引入额外端口/服务。
6. **模型能力/价格**：公开目录缺省值、`tool_call: true`、成本 0（人民币阶梯价不换算）；见 README 已知限制。
7. **协议/推理**：统一 `@ai-sdk/openai-compatible`；`loader.fetch` 可转发 `/responses`、`/messages`，未声明对应 SDK/能力映射；响应原样透传。
8. **多账号**：`accountId = tenantId`；同一租户重新登录会覆盖该账号 metadata 并使用最新自动发现/输入的 Key。

---

## 12. 参考资料

- Magpie 插件开发文档：<https://usemagpie.ai/docs/zh/plugins>、<https://usemagpie.ai/docs/plugins>
- 社区插件仓库：<https://github.com/magpie-community/plugins>（`scripts/check.mjs`、`scripts/opencode2.mjs`、`registry.json`）
- 系统浏览器登录参考实现：
  - `@magpie-community/opencode-workbuddy-auth`（设备轮询）
  - `@magpie-community/opencode-trae-auth`（本地回环 OAuth 回调）
  - `@magpie-community/opencode-astudio-auth`（系统 Chromium + 临时 profile + CDP 捕获 Cookie）
- 工作区参考：`src/vendors/zhipu/`（原独立项目 `packages/zhipu` 已合入并删除）
- DTMaaS 相关社区实现：`@maodao/magpie-dtmaas`、`dsh-antdigital-credits`
- DTMaaS 官方文档：<https://maas.antdigital.com/dt-maas-docs>
  - 模型列表：<https://maas.antdigital.com/dt-maas-docs/get-model-list>
  - API Key：<https://maas.antdigital.com/dt-maas-docs/console/api-key>
  - Token Plan for Agent：<https://maas.antdigital.com/dt-maas-docs/token-plan-agent>
  - 平台 OpenAPI 用量查询（AK/SK）：<https://maas.antdigital.com/dt-maas-docs/platform-api/query-api-usage>
- DTMaaS 公开模型市场接口：<https://maas.antdigital.com/api/v1/model-service/public/page-list>
