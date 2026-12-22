// Console API-key discovery for zero-input browser login.
//
// After the browser session cookie is captured and validated, the console's
// user-token list is read with that cookie to find an active Token Plan for
// Agent (BY_CREDIT) or pay-as-you-go (BY_AMOUNT) API key for model requests.
// This endpoint is an internal console API used by the maas.antdigital.com
// API Key page; every candidate is verified against the public model list
// before it is saved, and login fails with guidance if none can be used.

import { fetchJson, isObject, sanitizeMessage } from "./http.mjs";
import { listAccessibleModels } from "./models.mjs";
import { consoleHeaders, unwrapConsole } from "./quota.mjs";

const API_KEY_FIELDS = ["tokenValue", "apiKey", "apiKeyValue", "key", "token"];
const DEFAULT_TOKEN_TYPES = ["BY_CREDIT", "BY_AMOUNT"];

function tokenActive(token) {
  if (token.disabled === true || token.enabled === false) return false;
  for (const field of ["userEnable", "systemEnable"]) {
    const value = token[field];
    if (typeof value === "string" && value.trim() && value.trim().toUpperCase() !== "ENABLED") {
      return false;
    }
  }
  const status = token.status;
  if (status === undefined || status === null || status === "") return true;
  const normalized = String(status).trim().toUpperCase();
  return ["1", "ENABLED", "ACTIVE", "NORMAL", "VALID", "OK"].includes(normalized);
}

function tokenApiKey(token) {
  for (const field of API_KEY_FIELDS) {
    const value = token[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function tokenIsDefault(token) {
  for (const field of ["isDefault", "default", "isDefaultToken", "defaultToken"]) {
    const value = token[field];
    if (value === true || value === 1 || value === "1") return true;
    if (typeof value === "string" && value.trim().toLowerCase() === "true") return true;
  }
  return false;
}

function tokenTypeRank(tokenType, hint) {
  const type = String(tokenType || hint || "").trim().toUpperCase();
  if (/CODING_PLAN|CODINGPLAN/.test(type)) return null;
  if (/BY_CREDIT|TOKEN_PLAN|TOKENPLAN|CREDIT/.test(type)) return 0;
  if (/BY_AMOUNT|PAY_AS_YOU_GO|POSTPAID|AMOUNT/.test(type)) return 10;
  return 20;
}

export function tokenItemsFromPayload(payload) {
  const extract = (value, depth) => {
    if (Array.isArray(value)) return value.filter(isObject);
    if (!isObject(value) || depth > 2) return [];
    for (const key of ["list", "items", "records", "rows", "tokens", "userTokens", "apiKeys", "data"]) {
      if (!(key in value)) continue;
      const found = extract(value[key], depth + 1);
      if (found.length) return found;
    }
    return [];
  };
  return extract(payload, 0);
}

/**
 * Filters and ranks console API-key records:
 *  - only enabled records with a non-empty, whitespace-free key value;
 *  - BY_CREDIT (Token Plan for Agent) before BY_AMOUNT before unknown types;
 *  - default keys before non-default keys of the same type;
 *  - CODING_PLAN keys are skipped (they use a different product/endpoint).
 */
export function rankApiKeyCandidates(tokens, { tokenTypeHint = "" } = {}) {
  const best = new Map();
  const list = Array.isArray(tokens) ? tokens : [];
  list.forEach((token, index) => {
    if (!isObject(token) || !tokenActive(token)) return;
    const key = tokenApiKey(token);
    if (!key || /\s/.test(key) || key.length > 4096) return;

    const explicitType = token.tokenType ?? token.apiKeyType;
    const hintType = String(tokenTypeHint || "").trim().toUpperCase();
    const rawType = String(explicitType ?? hintType ?? "").trim().toUpperCase() || hintType;
    const base = tokenTypeRank(rawType, hintType);
    if (base === null) return;

    const isDefault = tokenIsDefault(token);
    const candidate = {
      key,
      tokenId: String(token.tokenId ?? token.id ?? token.uniqueId ?? "").trim(),
      tokenName: String(token.tokenName ?? token.name ?? "").trim().slice(0, 120),
      tokenType: rawType,
      isDefault,
      score: base + (isDefault ? 0 : 1),
      index,
    };
    const previous = best.get(key);
    if (
      !previous ||
      candidate.score < previous.score ||
      (candidate.score === previous.score && candidate.index < previous.index)
    ) {
      best.set(key, candidate);
    }
  });

  return [...best.values()]
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ score: _score, index: _index, ...candidate }) => candidate);
}

export async function listConsoleApiKeys({
  cookie,
  tenantId,
  consoleBaseURL,
  tokenType,
  fetchImpl,
  timeoutMs,
  signal,
}) {
  const base = String(consoleBaseURL).replace(/\/+$/, "");
  const url = new URL(`${base}/api/v1/user-tokens/${encodeURIComponent(tenantId)}`);
  if (tokenType) url.searchParams.set("tokenType", tokenType);
  url.searchParams.set("pageNum", "1");
  url.searchParams.set("pageSize", "100");
  const { json } = await fetchJson(fetchImpl, url.href, {
    headers: consoleHeaders(cookie, base),
    timeoutMs,
    signal,
    secrets: [cookie],
  });
  return tokenItemsFromPayload(unwrapConsole(json));
}

/**
 * Finds and verifies an active console API key for model requests.
 * Never returns or logs a key in an error message.
 */
export async function fetchActiveConsoleApiKey({
  cookie,
  tenantId,
  consoleBaseURL,
  apiBaseURL,
  fetchImpl,
  timeoutMs = 20_000,
  signal,
  tokenTypes = DEFAULT_TOKEN_TYPES,
} = {}) {
  const errors = [];
  const tried = new Set();
  const secrets = [cookie];

  for (const tokenType of tokenTypes) {
    let tokens;
    try {
      tokens = await listConsoleApiKeys({
        cookie,
        tenantId,
        consoleBaseURL,
        tokenType,
        fetchImpl,
        timeoutMs,
        signal,
      });
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      errors.push(`读取 ${tokenType} Key 列表失败：${sanitizeMessage(error?.message ?? error, secrets)}`);
      continue;
    }

    const candidates = rankApiKeyCandidates(tokens, { tokenTypeHint: tokenType }).filter(
      (candidate) => !tried.has(candidate.key),
    );
    for (const candidate of candidates.slice(0, 12)) {
      tried.add(candidate.key);
      try {
        await listAccessibleModels(candidate.key, apiBaseURL, { fetchImpl, timeoutMs, signal });
        return {
          ok: true,
          key: candidate.key,
          tokenId: candidate.tokenId,
          tokenName: candidate.tokenName,
          tokenType: candidate.tokenType || tokenType,
          source: "console",
        };
      } catch (error) {
        if (error?.name === "AbortError" || signal?.aborted) throw error;
        errors.push(
          `验证候选 API Key 失败：${sanitizeMessage(error?.message ?? error, [candidate.key, cookie])}`,
        );
      }
    }
  }

  const detail = errors.length
    ? `最近原因：${errors[errors.length - 1]}`
    : "控制台没有返回已启用的 BY_CREDIT / BY_AMOUNT API Key";
  return {
    ok: false,
    error:
      `浏览器会话已登录，但没能自动获取可用的 DTMaaS API Key（${detail}）。` +
      "请在 maas.antdigital.com 控制台「API Key」页面确认存在已启用的 Key，或改用「API Key + 浏览器登录（自动获取 Cookie）」登录。",
  };
}
