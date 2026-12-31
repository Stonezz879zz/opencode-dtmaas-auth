// Shared system-browser login infrastructure: launch an installed
// Chromium-family browser with a disposable profile and a loopback DevTools
// port, poll cookies through CDP (including HttpOnly), and always close the
// browser and delete the temporary profile.

import { execFileSync, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join, posix, win32 } from "node:path";

import { isObject, sanitizeMessage } from "./util.mjs";

export const DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS = 15_000;
export const DEFAULT_BROWSER_POLL_MS = 1_000;
const DEFAULT_BROWSER_LAUNCH_GUIDANCE = "请安装 Chrome / Edge / Chromium / Brave，或通过 browser_path 指定浏览器路径，也可改用仅 API Key 登录。";

const CLEAN_ENV_KEYS = [
  "__COMPAT_LAYER",
  "COMPAT_LAYER",
  "CHROME_HEADLESS",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
];

const WINDOWS_DEFAULT_BROWSER_SCRIPT = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$choice = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction SilentlyContinue
if ($choice.ProgId) {
  $command = Get-ItemProperty ('Registry::HKEY_CLASSES_ROOT\' + $choice.ProgId + '\shell\open\command') -ErrorAction SilentlyContinue
  if ($command -and $command.'(default)') { $command.'(default)' }
}
`;

export function cleanBrowserEnv(env = process.env) {
  const clean = { ...env };
  for (const key of CLEAN_ENV_KEYS) delete clean[key];
  return clean;
}

export function abortError(reason) {
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  const error = new Error("登录已取消");
  error.name = "AbortError";
  return error;
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal.reason);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal.reason));
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal.reason));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function plainSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseWindowsBrowserCommand(command) {
  const match = /^(?:"([^"]+\.exe)"|(.+?\.exe))(?:\s|$)/i.exec(String(command ?? "").trim());
  const candidate = (match?.[1] ?? match?.[2] ?? "").trim();
  return candidate && /^(chrome|msedge|chromium|brave)\.exe$/i.test(win32.basename(candidate))
    ? candidate
    : undefined;
}

function probeWindowsDefaultBrowser(env, platform) {
  if (platform !== "win32") return "";
  try {
    return execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_DEFAULT_BROWSER_SCRIPT],
      { encoding: "utf8", timeout: 5000, windowsHide: true, env, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return "";
  }
}

function resolveExplicitBrowser(raw, env, path) {
  let file = String(raw ?? "").trim().replace(/^"(.*)"$/, "$1").trim();
  if (!file) return "";
  if (/^~[\\/]/.test(file)) file = path.join(env.HOME || env.USERPROFILE || homedir(), file.slice(2));
  return path.resolve(file);
}

function installedBrowserPaths({ platform, env }) {
  if (platform === "win32") {
    const roots = [...new Set(
      [env.PROGRAMFILES, env.ProgramFiles, env["PROGRAMFILES(X86)"], env["ProgramFiles(x86)"], env.LOCALAPPDATA]
        .filter((value) => typeof value === "string" && value.trim()),
    )];
    const files = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["Chromium", "Application", "chrome.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
    ];
    return roots.flatMap((root) => files.map((parts) => win32.join(root, ...parts)));
  }
  if (platform === "darwin") {
    const roots = ["/Applications", env.HOME ? posix.join(env.HOME, "Applications") : ""].filter(Boolean);
    const apps = [
      ["Google Chrome", "Google Chrome"],
      ["Microsoft Edge", "Microsoft Edge"],
      ["Chromium", "Chromium"],
      ["Brave Browser", "Brave Browser"],
    ];
    return roots.flatMap((root) =>
      apps.map(([app, executable]) => posix.join(root, `${app}.app`, "Contents", "MacOS", executable)),
    );
  }
  return [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable",
    "/usr/bin/brave-browser",
    "/snap/bin/chromium",
    "/opt/google/chrome/chrome",
  ];
}

export function findBrowserExecutable({
  browserPath = "",
  env = process.env,
  platform = process.platform,
  exists = isFile,
  registeredCommand,
  envVars = ["MAGPIE_BROWSER_PATH", "MAGPIE_BROWSER"],
  guidance = DEFAULT_BROWSER_LAUNCH_GUIDANCE,
} = {}) {
  const path = platform === "win32" ? win32 : posix;
  let explicitRaw = typeof browserPath === "string" && browserPath.trim() ? browserPath.trim() : "";
  if (!explicitRaw) {
    for (const name of envVars) {
      if (typeof env?.[name] === "string" && env[name].trim()) {
        explicitRaw = env[name].trim();
        break;
      }
    }
  }
  if (explicitRaw) {
    const explicit = resolveExplicitBrowser(explicitRaw, env, path);
    if (exists(explicit)) return explicit;
    throw new Error(
      `指定的浏览器可执行文件不存在：${explicit}（来自 browser_path 或 ${envVars.join(" / ")}）。请检查路径，或留空让插件自动查找 Chrome / Edge。`,
    );
  }

  const candidates = [];
  if (platform === "win32") {
    const command = registeredCommand !== undefined ? registeredCommand : probeWindowsDefaultBrowser(env, platform);
    const registered = parseWindowsBrowserCommand(command);
    if (registered) candidates.push(registered);
  }
  candidates.push(...installedBrowserPaths({ platform, env }));

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (exists(candidate)) return candidate;
  }
  throw new Error(
    `找不到可用的系统 Chromium 浏览器（Chrome / Edge / Chromium / Brave）。${guidance}`,
  );
}

export function browserArgs({ executable, profileDir, loginUrl }) {
  if (!profileDir || typeof profileDir !== "string") throw new TypeError("browserArgs needs a profile directory");
  if (typeof loginUrl !== "string" || !/^https?:\/\//i.test(loginUrl)) {
    throw new TypeError("browserArgs needs an http(s) login URL");
  }
  const base = String(executable ?? "").split(/[\\/]+/).pop() ?? "";
  const edge = /^(msedge|microsoft[ -]edge)(?:\.exe)?$/i.test(base);
  return [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    "--window-size=1280,900",
    "--new-window",
    ...(edge ? ["--edge-skip-compat-layer-relaunch"] : []),
    loginUrl,
  ];
}

function isLoopbackWs(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

async function openCdp(wsUrl, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 10_000, signal } = {}) {
  if (typeof WebSocketImpl !== "function") {
    throw new Error("当前运行时没有 WebSocket，浏览器登录需要 Node.js 22+ 或 Bun；请改用仅 API Key 登录。");
  }
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocketImpl(wsUrl);
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let opened = false;
    let closed = false;
    let seq = 0;
    const pending = new Map();

    const failPending = (error) => {
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(error);
      }
      pending.clear();
    };
    const cleanupSignal = () => signal?.removeEventListener?.("abort", onAbort);
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupSignal();
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(error);
    };
    const onAbort = () => finishReject(abortError(signal.reason));
    const timer = setTimeout(() => finishReject(new Error("连接浏览器调试端口超时")), timeoutMs);

    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      opened = true;
      clearTimeout(timer);
      cleanupSignal();
      resolve({
        send(method, params = {}, { timeoutMs: commandTimeoutMs = 5000 } = {}) {
          return new Promise((resolveSend, rejectSend) => {
            if (!opened || closed) {
              rejectSend(new Error("浏览器调试连接已关闭"));
              return;
            }
            const id = ++seq;
            const timeout = setTimeout(() => {
              pending.delete(id);
              rejectSend(new Error(`浏览器调试命令超时：${method}`));
            }, commandTimeoutMs);
            pending.set(id, { resolve: resolveSend, reject: rejectSend, timer: timeout });
            try {
              ws.send(JSON.stringify({ id, method, params }));
            } catch (error) {
              clearTimeout(timeout);
              pending.delete(id);
              rejectSend(error);
            }
          });
        },
        close() {
          if (closed) return;
          closed = true;
          opened = false;
          failPending(new Error("浏览器调试连接已关闭"));
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
        isOpen() {
          return opened && !closed;
        },
      });
    });

    ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      if (!message?.id || !pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message || "浏览器调试命令失败"));
      else item.resolve(message.result ?? {});
    });

    ws.addEventListener("error", () => {
      opened = false;
      closed = true;
      failPending(new Error("浏览器调试连接错误"));
      if (!settled) finishReject(new Error("无法连接浏览器调试端口"));
    });

    ws.addEventListener("close", () => {
      opened = false;
      closed = true;
      failPending(new Error("浏览器调试连接已关闭"));
      if (!settled) finishReject(new Error("浏览器调试连接在建立前关闭"));
    });

    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export async function removeBrowserProfile(profileDir) {
  if (!profileDir) return;
  try {
    await rm(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    // best-effort cleanup; leftover locks are released with the browser process
  }
}

async function waitForDevTools({
  profileDir,
  executable,
  launchTimeoutMs,
  signal,
  spawnState,
  httpFetch,
  guidance,
}) {
  const deadline = Date.now() + launchTimeoutMs;
  const devtoolsFile = join(profileDir, "DevToolsActivePort");
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    if (spawnState.error) throw new Error(`无法启动系统浏览器（${executable}）：${spawnState.error.message}`);
    try {
      const text = await readFile(devtoolsFile, "utf8");
      const port = Number(String(text).split(/\r?\n/)[0]);
      if (port > 0) {
        const response = await httpFetch(`http://127.0.0.1:${port}/json/version`, {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        });
        if (response.ok) {
          const version = await response.json();
          if (typeof version?.webSocketDebuggerUrl === "string" && version.webSocketDebuggerUrl) {
            return { port, wsUrl: version.webSocketDebuggerUrl, version };
          }
        }
      }
    } catch (error) {
      if (error?.name === "AbortError" && signal?.aborted) throw abortError(signal.reason);
      // DevTools port not ready yet.
    }
    await sleep(120, signal);
  }
  throw new Error(
    `浏览器启动超时：${Math.round(launchTimeoutMs / 1000)} 秒内没有等到 DevTools 调试端口（${executable}）。请确认浏览器能正常启动后重试。${guidance}`,
  );
}

/**
 * Launches a disposable Chromium window for login. The caller must close() it
 * (harvestBrowserLogin does this in a finally block).
 */
export async function launchSystemBrowser({
  loginUrl,
  browserPath = "",
  env = process.env,
  platform = process.platform,
  launchTimeoutMs = DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS,
  signal,
  registeredCommand,
  envVars = ["MAGPIE_BROWSER_PATH", "MAGPIE_BROWSER"],
  profilePrefix = "magpie-login-",
  guidance = DEFAULT_BROWSER_LAUNCH_GUIDANCE,
} = {}) {
  throwIfAborted(signal);
  if (typeof loginUrl !== "string" || !/^https?:\/\//i.test(loginUrl)) {
    throw new Error("浏览器登录页地址必须是 http(s) URL");
  }
  const executable = findBrowserExecutable({ browserPath, env, platform, registeredCommand, envVars, guidance });
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("当前运行时没有 WebSocket，浏览器登录需要 Node.js 22+ 或 Bun；请改用仅 API Key 登录。");
  }

  const profileDir = await mkdtemp(join(tmpdir(), profilePrefix));
  let child = null;
  let cdp = null;
  const spawnState = { error: null };

  try {
    const args = browserArgs({ executable, profileDir, loginUrl });
    try {
      child = spawn(executable, args, {
        env: cleanBrowserEnv(env),
        stdio: "ignore",
        detached: false,
        windowsHide: false,
      });
      child.once("error", (error) => {
        spawnState.error = error;
      });
    } catch (error) {
      throw new Error(`无法启动系统浏览器（${executable}）：${error?.message ?? error}`);
    }

    const devtools = await waitForDevTools({
      profileDir,
      executable,
      launchTimeoutMs,
      signal,
      spawnState,
      httpFetch: globalThis.fetch,
      guidance,
    });
    if (!isLoopbackWs(devtools.wsUrl)) {
      throw new Error("浏览器返回的 DevTools 地址不是本机回环地址，已拒绝连接。");
    }
    cdp = await openCdp(devtools.wsUrl, { timeoutMs: 10_000, signal });
  } catch (error) {
    try {
      cdp?.close?.();
    } catch {
      // ignore
    }
    try {
      if (child && child.exitCode === null) child.kill();
    } catch {
      // ignore
    }
    await removeBrowserProfile(profileDir);
    throw error;
  }

  let closing = null;
  let closed = false;
  const close = () => {
    if (closing) return closing;
    closed = true;
    closing = (async () => {
      try {
        await cdp.send("Browser.close", {}, { timeoutMs: 2000 });
      } catch {
        try {
          if (child && child.exitCode === null) child.kill();
        } catch {
          // ignore
        }
      }
      try {
        cdp.close();
      } catch {
        // ignore
      }
      await plainSleep(80);
      try {
        if (child && child.exitCode === null) child.kill();
      } catch {
        // ignore
      }
      await removeBrowserProfile(profileDir);
    })();
    return closing;
  };

  return {
    loginUrl,
    executable,
    profileDir,
    async cookies() {
      if (closed || !cdp.isOpen()) return [];
      const result = await cdp.send("Storage.getCookies", {}, { timeoutMs: 8000 });
      return Array.isArray(result?.cookies) ? result.cookies : [];
    },
    isAlive() {
      return !closed && cdp.isOpen();
    },
    close,
  };
}

/**
 * Filters a CDP cookie array to cookies applicable to baseURL: drops expired,
 * empty, invalid and foreign-domain cookies; more specific domain/path wins.
 */
export function cookiesForHost(cookies, baseURL, { now = Date.now() } = {}) {
  let host = "";
  try {
    host = new URL(baseURL).hostname.toLowerCase();
  } catch {
    return [];
  }
  if (!host) return [];
  const applicable = (Array.isArray(cookies) ? cookies : []).filter((cookie) => {
    if (!isObject(cookie)) return false;
    const name = typeof cookie.name === "string" ? cookie.name.trim() : "";
    const value = typeof cookie.value === "string" ? cookie.value : "";
    if (!name || /[\s;=,]/.test(name) || !value || /[\r\n;]/.test(value)) return false;
    const domain = String(cookie.domain ?? "").replace(/^\./, "").trim().toLowerCase();
    if (!domain) return false;
    if (!(host === domain || host.endsWith(`.${domain}`))) return false;
    const expires = Number(cookie.expires);
    if (Number.isFinite(expires) && expires > 0 && expires * 1000 <= now) return false;
    return true;
  });
  const exactHost = (cookie) => {
    const raw = String(cookie.domain ?? "").trim().toLowerCase();
    return raw === host ? 1 : 0;
  };
  applicable.sort((a, b) => {
    const exactDelta = exactHost(b) - exactHost(a);
    if (exactDelta !== 0) return exactDelta;
    const domainA = String(a.domain ?? "").replace(/^\./, "").length;
    const domainB = String(b.domain ?? "").replace(/^\./, "").length;
    if (domainA !== domainB) return domainB - domainA;
    return String(b.path ?? "/").length - String(a.path ?? "/").length;
  });
  const seen = new Set();
  const out = [];
  for (const cookie of applicable) {
    const name = cookie.name.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(cookie);
  }
  return out;
}

export function cookieHeaderFromCookies(cookies, baseURL, { now = Date.now() } = {}) {
  return cookiesForHost(cookies, baseURL, { now })
    .map((cookie) => `${cookie.name.trim()}=${cookie.value}`)
    .join("; ");
}

export function cookieValueOf(cookies, name, baseURL) {
  const applicable = baseURL ? cookiesForHost(cookies, baseURL) : Array.isArray(cookies) ? cookies : [];
  const found = applicable.find((cookie) => cookie?.name === name && cookie?.value);
  return found ? String(found.value) : "";
}

function defaultIsAlive(session) {
  return !session || typeof session.isAlive !== "function" || session.isAlive();
}

async function harvestSession({
  session,
  cookieURL,
  timeoutMs,
  pollMs,
  retryMs,
  signal,
  validate,
  label,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastHeader = "";
  let lastAttemptAt = 0;
  let lastError = null;
  for (;;) {
    throwIfAborted(signal);
    if (Date.now() >= deadline) {
      const seconds = Math.max(1, Math.round(timeoutMs / 1000));
      const detail = lastError ? `（最近状态：${sanitizeMessage(lastError?.message ?? lastError, [], 180)}）` : "";
      throw new Error(
        `浏览器登录超时：${seconds} 秒内未检测到有效的${label}登录 Cookie${detail}，已关闭登录窗口，请重新登录。`,
      );
    }
    if (!defaultIsAlive(session)) {
      throw new Error("浏览器登录窗口已关闭，登录未完成，请重新登录。");
    }
    let cookies = [];
    try {
      cookies = await session.cookies();
    } catch (error) {
      if (signal?.aborted) throw abortError(signal.reason);
      if (!defaultIsAlive(session)) {
        throw new Error("浏览器登录窗口已关闭，登录未完成，请重新登录。");
      }
      lastError = error;
      cookies = [];
    }
    throwIfAborted(signal);
    const header = cookieHeaderFromCookies(cookies, cookieURL);
    const now = Date.now();
    const shouldTry = header && (header !== lastHeader || now - lastAttemptAt >= retryMs);
    if (shouldTry) {
      lastHeader = header;
      lastAttemptAt = now;
      try {
        const verified = await validate({ cookies, cookieHeader: header });
        if (verified?.type === "success") return { ...verified, cookieHeader: verified.cookieHeader ?? header };
        lastError = new Error(verified?.error || `${label}登录校验失败`);
      } catch (error) {
        if ((error?.name === "AbortError" || error?.code === "ABORT_ERR") && signal?.aborted) throw error;
        lastError = error;
      }
    }
    await sleep(pollMs, signal);
  }
}

/**
 * One-shot browser cookie login: launches the browser, polls cookies until
 * validate() returns { type: "success", ... }, then always closes the browser
 * and deletes the disposable profile.
 */
export async function harvestBrowserLogin({
  loginUrl,
  cookieURL,
  timeoutMs = 300_000,
  pollMs = DEFAULT_BROWSER_POLL_MS,
  retryMs = 3_000,
  signal,
  validate,
  label = "账号",
  browserLauncher = launchSystemBrowser,
  browserPath = "",
  env = process.env,
  platform = process.platform,
  launcherOptions = {},
} = {}) {
  if (typeof validate !== "function") throw new Error("harvestBrowserLogin needs a validate function");
  if (typeof browserLauncher !== "function") throw new Error("harvestBrowserLogin needs a browser launcher");
  const controller = new AbortController();
  const onAbort = () => {
    if (!controller.signal.aborted) controller.abort(abortError(signal?.reason));
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener?.("abort", onAbort, { once: true });
  let session = null;
  try {
    throwIfAborted(controller.signal);
    session = await browserLauncher({
      loginUrl,
      browserPath,
      env,
      platform,
      signal: controller.signal,
      ...launcherOptions,
    });
    if (controller.signal.aborted) {
      try {
        await session?.close?.();
      } catch {
        // best-effort cleanup after cancellation during launch
      }
      throw abortError(controller.signal.reason);
    }
    if (!session || typeof session.cookies !== "function" || typeof session.close !== "function") {
      throw new Error("浏览器登录启动器没有返回有效的会话");
    }
    try {
      return await harvestSession({
        session,
        cookieURL: cookieURL || loginUrl,
        timeoutMs,
        pollMs,
        retryMs,
        signal: controller.signal,
        validate,
        label,
      });
    } finally {
      try {
        await session.close();
      } catch {
        // best-effort close; profile cleanup is retried inside close()
      }
    }
  } finally {
    signal?.removeEventListener?.("abort", onAbort);
  }
}

/**
 * Starts a browser login immediately and returns a handle compatible with
 * Magpie's async OAuth flow:
 *   { promise, cancel(), close(), get settled() }
 * The browser is closed when the promise settles.
 */
export function startBrowserLoginFlow(options) {
  const controller = new AbortController();
  let settled = false;
  const promise = harvestBrowserLogin({ ...options, signal: controller.signal }).finally(() => {
    settled = true;
  });
  promise.catch(() => {});
  return {
    promise,
    cancel(reason) {
      if (!controller.signal.aborted) controller.abort(abortError(reason));
    },
    close() {
      if (!controller.signal.aborted) controller.abort(abortError(new Error("登录窗口已关闭")));
    },
    get settled() {
      return settled;
    },
  };
}
