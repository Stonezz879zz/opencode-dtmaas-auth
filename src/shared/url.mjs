// URL validation and gateway target pinning shared by vendor plugins.

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

/**
 * Validates a vendor/console/OAuth URL. HTTPS is required except for loopback
 * hosts (local mock servers and tests). Credentials, query strings and
 * fragments are rejected or stripped so keys can never leak into URLs.
 */
export function normalizeBaseURL(value, label, fallback) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return normalizeBaseURL(fallback, label, fallback);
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
 * Maps any URL a host/SDK hands the loader onto the configured vendor base.
 * Scheme, host and base path always come from `baseURL`, so an API key can
 * never be forwarded to a caller-supplied origin.
 */
export function resolveTargetURL(input, baseURL, { extraPrefixes = [] } = {}) {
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
    const prefixes = [basePath, ...extraPrefixes]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const prefix of prefixes) {
      if (relative === prefix || relative.startsWith(`${prefix}/`)) {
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
