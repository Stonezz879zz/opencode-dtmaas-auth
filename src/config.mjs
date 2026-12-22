// Plugin options, URL normalization and gateway URL mapping.

import {
  BASE,
  DEFAULT_BROWSER_LOGIN_TIMEOUT_MS,
  DEFAULT_BROWSER_POLL_MS,
  DEFAULT_OPTIONS,
  DEFAULT_TIMEOUT_MS,
  ID,
  MAX_BROWSER_LOGIN_TIMEOUT_MS,
  MAX_BROWSER_POLL_MS,
  MAX_TIMEOUT_MS,
  MIN_BROWSER_LOGIN_TIMEOUT_MS,
  MIN_BROWSER_POLL_MS,
  MIN_TIMEOUT_MS,
  ANTHROPIC_MODEL_PATH,
  CONSOLE_BASE,
  OPENAI_MODEL_PATH,
} from "./constants.mjs";
import { isObject, toNumber } from "./http.mjs";

const OPTION_ALIASES = Object.freeze({
  baseURL: ["baseURL", "baseUrl", "base_url"],
  consoleBaseURL: ["consoleBaseURL", "consoleBaseUrl", "console_base_url"],
  timeoutMs: ["timeoutMs", "timeout_ms"],
  includeFreeTag: ["includeFreeTag", "include_free_tag"],
  usePublicCatalog: ["usePublicCatalog", "use_public_catalog"],
  includeNonChat: ["includeNonChat", "include_non_chat"],
  browserPath: ["browserPath", "browser_path"],
  browserLoginTimeoutMs: ["browserLoginTimeoutMs", "browser_login_timeout_ms"],
  browserPollMs: ["browserPollMs", "browser_poll_ms"],
});

function firstDefined(raw, names) {
  for (const name of names) {
    if (raw && raw[name] !== undefined) return raw[name];
  }
  return undefined;
}

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

export function normalizeBaseURL(value, label = "DTMaaS API 地址", fallback = BASE) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    const fallbackURL = typeof fallback === "string" && fallback.trim() ? fallback.trim() : BASE;
    return normalizeBaseURL(fallbackURL, label, BASE);
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label}不是有效的 URL`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new Error(`${label}必须使用 https（本机回环测试地址除外）`);
  }
  if (url.username || url.password) throw new Error(`${label}不能包含账号或密码`);
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.href.replace(/\/+$/, "");
}

export function normalizeOptions(raw = {}) {
  const baseURL = normalizeBaseURL(firstDefined(raw, OPTION_ALIASES.baseURL), "DTMaaS API 地址", DEFAULT_OPTIONS.baseURL);
  const consoleBaseURL = normalizeBaseURL(
    firstDefined(raw, OPTION_ALIASES.consoleBaseURL),
    "DTMaaS 控制台地址",
    DEFAULT_OPTIONS.consoleBaseURL,
  );

  let timeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.timeoutMs));
  if (timeoutMs === undefined) timeoutMs = DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));

  let browserLoginTimeoutMs = toNumber(firstDefined(raw, OPTION_ALIASES.browserLoginTimeoutMs));
  if (browserLoginTimeoutMs === undefined) browserLoginTimeoutMs = DEFAULT_BROWSER_LOGIN_TIMEOUT_MS;
  browserLoginTimeoutMs = Math.min(
    MAX_BROWSER_LOGIN_TIMEOUT_MS,
    Math.max(MIN_BROWSER_LOGIN_TIMEOUT_MS, Math.round(browserLoginTimeoutMs)),
  );

  let browserPollMs = toNumber(firstDefined(raw, OPTION_ALIASES.browserPollMs));
  if (browserPollMs === undefined) browserPollMs = DEFAULT_BROWSER_POLL_MS;
  browserPollMs = Math.min(MAX_BROWSER_POLL_MS, Math.max(MIN_BROWSER_POLL_MS, Math.round(browserPollMs)));

  const browserPathValue = firstDefined(raw, OPTION_ALIASES.browserPath);
  const browserPath = typeof browserPathValue === "string" ? browserPathValue.trim() : "";

  const bool = (key, fallback) => {
    const value = firstDefined(raw, OPTION_ALIASES[key]);
    return typeof value === "boolean" ? value : fallback;
  };

  return {
    baseURL,
    consoleBaseURL,
    timeoutMs,
    includeFreeTag: bool("includeFreeTag", DEFAULT_OPTIONS.includeFreeTag),
    usePublicCatalog: bool("usePublicCatalog", DEFAULT_OPTIONS.usePublicCatalog),
    includeNonChat: bool("includeNonChat", DEFAULT_OPTIONS.includeNonChat),
    browserPath,
    browserLoginTimeoutMs,
    browserPollMs,
  };
}

/**
 * Reads Magpie/OpenCode plugin options at call time so provider switches edited
 * in the UI apply on the next hook call without rebuilding the plugin factory.
 */
export function collectRawOptions(input, explicitOptions) {
  const raw = {};
  const magpie = input?.magpie;

  for (const source of [magpie?.options, magpie?.option]) {
    if (isObject(source)) Object.assign(raw, source);
  }

  // Newer Magpie: input.magpie.options(providerID) -> object.
  if (typeof magpie?.options === "function") {
    try {
      const all = magpie.options(ID);
      if (isObject(all)) Object.assign(raw, all);
    } catch {
      // Host APIs vary between versions; fall through to other readers.
    }
  }

  // Newer Magpie: input.magpie.option(providerID, key) -> boolean switch.
  if (typeof magpie?.option === "function") {
    for (const key of ["include_free_tag", "use_public_catalog", "include_non_chat"]) {
      try {
        const value = magpie.option(ID, key);
        if (typeof value === "boolean") raw[key] = value;
      } catch {
        // Ignore unsupported host shape.
      }
    }
    try {
      const all = magpie.option(ID);
      if (isObject(all)) Object.assign(raw, all);
    } catch {
      // Ignore.
    }
  }

  // OpenCode / older Magpie: the plugin function's second argument.
  if (isObject(explicitOptions)) Object.assign(raw, explicitOptions);
  return raw;
}

export function resolveOptions(input, explicitOptions) {
  return normalizeOptions(collectRawOptions(input, explicitOptions));
}

export function baseURLOf(auth, options) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const override = metadata.baseURL ?? metadata.apiBaseURL;
  if (typeof override === "string" && override.trim()) return normalizeBaseURL(override, "DTMaaS API 地址");
  return options.baseURL;
}

export function consoleBaseURLOf(auth, options) {
  const metadata = isObject(auth?.metadata) ? auth.metadata : {};
  const override = metadata.consoleBaseURL;
  if (typeof override === "string" && override.trim()) return normalizeBaseURL(override, "DTMaaS 控制台地址");
  return options.consoleBaseURL;
}

/**
 * Returns the model-list endpoints to try, in order.
 * /v1/models (Anthropic-compatible) carries limits and display names and is
 * cursor-paginated; /compatible-mode/v1/models (OpenAI-compatible) returns
 * the complete list in one response and is the fallback.
 */
export function modelEndpoints(baseURL) {
  const base = new URL(normalizeBaseURL(baseURL, "DTMaaS API 地址"));
  const path = base.pathname.replace(/\/+$/, "");
  const origin = base.origin;
  const result = [];

  const compatibleSuffix = "/compatible-mode/v1";
  if (path.endsWith(compatibleSuffix)) {
    const prefix = path.slice(0, -compatibleSuffix.length);
    result.push({ kind: "openai", url: `${origin}${path}/models` });
    if (prefix || path !== ANTHROPIC_MODEL_PATH) {
      // A compatible-mode base can still reach the Anthropic-style list on the
      // same host; keep it as a read-only fallback for richer metadata.
      result.push({ kind: "anthropic", url: `${origin}${prefix}${ANTHROPIC_MODEL_PATH}`, paginated: true });
    }
  } else {
    result.push({ kind: "anthropic", url: `${origin}${path}/models`, paginated: true });
    const openaiPath = path.endsWith("/v1")
      ? `${path.slice(0, -3)}${compatibleSuffix}/models`
      : `${path}${compatibleSuffix}/models`;
    result.push({ kind: "openai", url: `${origin}${openaiPath}` });
  }

  const seen = new Set();
  return result.filter((entry) => {
    if (seen.has(entry.url)) return false;
    seen.add(entry.url);
    return true;
  });
}

export { OPENAI_MODEL_PATH };

const ENDPOINT_SUFFIXES = [
  "/chat/completions",
  "/completions",
  "/models",
  "/embeddings",
  "/images/generations",
  "/audio/speech",
  "/audio/transcriptions",
  "/audio/translations",
  "/responses",
  "/messages",
];

export function endpointSuffix(path) {
  const clean = String(path ?? "").replace(/\/+$/, "");
  return ENDPOINT_SUFFIXES.find((endpoint) => clean === endpoint || clean.endsWith(endpoint)) ?? "";
}

function urlOf(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input.url === "string") return input.url;
  return "";
}

/**
 * Maps any URL a host/SDK hands the loader onto the configured DTMaaS API base.
 * The scheme, host and base path always come from `baseURL`, so an API key can
 * never be forwarded to a caller-supplied origin.
 */
export function resolveTargetURL(input, baseURL) {
  const base = new URL(baseURL);
  const basePath = base.pathname.replace(/\/+$/, "");
  let incoming;
  try {
    incoming = new URL(urlOf(input), base.href);
  } catch {
    return null;
  }

  let path = incoming.pathname.replace(/\/+$/, "") || "/";

  if (!(incoming.origin === base.origin && basePath && (path === basePath || path.startsWith(`${basePath}/`)))) {
    let relative = path;
    for (const prefix of [basePath, "/compatible-mode/v1", "/api/paas/v4", "/v1"]) {
      if (prefix && (relative === prefix || relative.startsWith(`${prefix}/`))) {
        relative = relative.slice(prefix.length);
        break;
      }
    }
    const endpoint = endpointSuffix(relative);
    if (endpoint) relative = endpoint;
    if (!relative || relative === "/") relative = "";
    if (relative && !relative.startsWith("/")) relative = `/${relative}`;
    path = `${basePath}${relative}` || "/";
  }

  const target = new URL(base.href);
  target.pathname = path;
  target.search = incoming.search;
  target.hash = "";
  return target.href;
}
