// TokenHub control-plane calls (Tencent Cloud API, TC3-signed): API key
// discovery/plaintext, personal Token Plan packages and shared key, usage
// ranking and model catalog enrichment.

import {
  API_KEY_PAGE_SIZE,
  CLOUD_MODEL_PAGE_SIZE,
  CLOUD_PLATFORM,
  MAX_API_KEY_PAGES,
  MAX_CLOUD_MODEL_PAGES,
  MAX_KEY_CANDIDATES,
  PERSONAL_PLAN_SERIES,
  USER_AGENT,
} from "./constants.mjs";
import { fetchJson, isObject, sanitizeMessage, toNumber } from "./http.mjs";
import { cloudApiCall, fetchTencentAccountIdentity } from "../../shared/tencent/tc3.mjs";

function cloudCall(ctx, action, params = {}, overrides = {}) {
  return cloudApiCall({
    fetchImpl: ctx.fetchImpl,
    endpoint: overrides.endpoint ?? ctx.apiEndpoint,
    action,
    params,
    credentials: ctx.cloud,
    version: overrides.version ?? ctx.apiVersion,
    region: overrides.region ?? ctx.apiRegion,
    service: overrides.service ?? "tokenhub",
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
    now: ctx.now,
    secrets: ctx.secrets ?? [],
    userAgent: USER_AGENT,
  });
}

export async function fetchAccountIdentity(ctx) {
  return fetchTencentAccountIdentity({
    fetchImpl: ctx.fetchImpl,
    endpoint: ctx.camEndpoint,
    credentials: ctx.cloud,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
    now: ctx.now,
    secrets: ctx.secrets ?? [],
    userAgent: USER_AGENT,
  });
}

export async function listCloudApiKeys(ctx) {
  const keys = [];
  for (let page = 0; page < MAX_API_KEY_PAGES; page++) {
    const offset = page * API_KEY_PAGE_SIZE;
    const resp = await cloudCall(ctx, "DescribeApiKeyList", {
      Platform: CLOUD_PLATFORM,
      Limit: API_KEY_PAGE_SIZE,
      Offset: offset,
    });
    const pageKeys = Array.isArray(resp.ApiKeySet) ? resp.ApiKeySet : [];
    keys.push(...pageKeys.filter(isObject));
    const total = toNumber(resp.TotalCount);
    if (pageKeys.length < API_KEY_PAGE_SIZE) break;
    if (total !== undefined && keys.length >= total) break;
  }
  return keys;
}

/** DescribeApiKey returns the plaintext key (the list endpoint only masks it). */
export async function describeCloudApiKey(ctx, { apiKeyId, apiKey } = {}) {
  const params = { Platform: CLOUD_PLATFORM };
  if (apiKeyId) params.ApiKeyId = apiKeyId;
  else if (apiKey) params.ApiKey = apiKey;
  else return null;
  const resp = await cloudCall(ctx, "DescribeApiKey", params);
  return isObject(resp.ApiKeyInfo) ? resp.ApiKeyInfo : resp;
}

export async function describeTokenPlanPersonalPackage(ctx, productType) {
  return cloudCall(ctx, "DescribeTokenPlanPersonalPackage", { ProductType: productType });
}

/** One shared personal Token Plan API key per account (common + Hy share it). */
export async function describeTokenPlanPersonalSharedKey(ctx) {
  return cloudCall(ctx, "DescribeTokenPlanPersonalApiKey", {});
}

export async function describeTokenPlanPersonalSharedKeySecret(ctx, apiKeyId) {
  return cloudCall(ctx, "DescribeTokenPlanPersonalApiKeySecret", { ApiKeyId: apiKeyId });
}

export async function describeTokenPlanPersonalModelList(ctx, productType) {
  const resp = await cloudCall(ctx, "DescribeTokenPlanPersonalModelList", { ProductType: productType });
  return Array.isArray(resp.Models) ? resp.Models.filter(isObject) : [];
}

export async function describeUsageRank(ctx, { startTime, endTime } = {}) {
  return cloudCall(ctx, "DescribeUsageRankList", {
    Dimension: "model",
    MetricType: "tokens",
    StartTime: startTime,
    EndTime: endTime,
    Period: 86400,
  });
}

export async function listCloudModels(ctx) {
  const models = [];
  for (let page = 0; page < MAX_CLOUD_MODEL_PAGES; page++) {
    const offset = page * CLOUD_MODEL_PAGE_SIZE;
    const resp = await cloudCall(ctx, "DescribeModelList", {
      Limit: CLOUD_MODEL_PAGE_SIZE,
      Offset: offset,
    });
    const pageModels = Array.isArray(resp.ModelSet) ? resp.ModelSet : [];
    models.push(...pageModels.filter(isObject));
    const total = toNumber(resp.TotalCount);
    if (pageModels.length < CLOUD_MODEL_PAGE_SIZE) break;
    if (total !== undefined && models.length >= total) break;
  }
  return models;
}

/**
 * Verifies an API key against the data-plane model list of its base URL
 * (/v1/models for standard keys, /plan/v3/models for Token Plan keys).
 */
export async function verifyKeyAtBase(baseURL, apiKey, { fetchImpl, timeoutMs, signal } = {}) {
  const url = `${String(baseURL).replace(/\/+$/, "")}/models`;
  const { json } = await fetchJson(fetchImpl, url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (!isObject(json) || !Array.isArray(json.data)) {
    const error = new Error("模型列表响应缺少 data 数组");
    error.kind = "format";
    throw error;
  }
  return json.data;
}

/**
 * Orders API-key candidates so keys named for this plugin/CLI are tried first,
 * then all-scope keys, then newest keys. Names never grant extra trust: every
 * candidate is still verified against /v1/models before it is saved.
 */
export function rankApiKeyCandidates(keys) {
  const priority = (key) => {
    const name = String(key?.Name ?? "").toLowerCase();
    if (/magpie|opencode/.test(name)) return 0;
    if (name === "thcli-key" || name.includes("thcli")) return 1;
    if (name.includes("default")) return 2;
    return 3;
  };
  return (Array.isArray(keys) ? keys : [])
    .map((key, index) => ({ key, index }))
    .sort((a, b) => {
      const p = priority(a.key) - priority(b.key);
      if (p) return p;
      const aAll = String(a.key?.BindType ?? "").toLowerCase() === "all" ? 0 : 1;
      const bAll = String(b.key?.BindType ?? "").toLowerCase() === "all" ? 0 : 1;
      if (aAll !== bAll) return aAll - bAll;
      const created = String(b.key?.CreateTime ?? "").localeCompare(String(a.key?.CreateTime ?? ""));
      if (created) return created;
      return a.index - b.index;
    })
    .map((entry) => entry.key);
}

function usablyEnabled(key) {
  const status = String(key?.Status ?? "").toLowerCase();
  const quotaStatus = String(key?.QuotaStatus ?? "").toLowerCase();
  return status === "enable" && quotaStatus !== "inactive";
}

/**
 * Finds an active API key for the signed-in account:
 *   1. personal Token Plan shared key (when preferPlanKey and a package is active)
 *   2. standard TokenHub API keys (DescribeApiKeyList -> DescribeApiKey plaintext)
 * Every candidate is verified against its data-plane /models before acceptance.
 */
export async function discoverApiKey({ ctx, options, identity }) {
  const notes = [];
  const secrets = ctx.secrets ?? [];

  if (options.preferPlanKey) {
    for (const series of PERSONAL_PLAN_SERIES) {
      try {
        const pkg = await describeTokenPlanPersonalPackage(ctx, series.productType);
        const status = String(pkg?.PackageStatus ?? "").toLowerCase();
        if (status !== "active") {
          notes.push(`${series.label}: ${status || "unpurchased"}`);
          continue;
        }
        let shared;
        try {
          shared = await describeTokenPlanPersonalSharedKey(ctx);
        } catch (error) {
          notes.push(`${series.label} 共享 Key 查询失败：${error?.message ?? error}`);
          break;
        }
        if (!shared?.ApiKeyId) {
          notes.push(`${series.label}: 尚未生成共享 API Key`);
          break;
        }
        const keyStatus = String(shared.Status ?? shared.ApiKeyStatus ?? "").toLowerCase();
        if (keyStatus && keyStatus !== "enable") {
          notes.push(`${series.label}: 共享 Key 状态为 ${keyStatus}`);
          break;
        }
        const secretResp = await describeTokenPlanPersonalSharedKeySecret(ctx, shared.ApiKeyId);
        const secret = String(secretResp?.ApiKey ?? "").trim();
        if (!secret || /\s/.test(secret)) {
          notes.push(`${series.label}: 共享 Key 没有返回可用明文`);
          break;
        }
        await verifyKeyAtBase(options.planBaseURL, secret, {
          fetchImpl: ctx.fetchImpl,
          timeoutMs: ctx.timeoutMs,
          signal: ctx.signal,
        });
        return {
          ok: true,
          key: secret,
          apiKeyId: String(shared.ApiKeyId),
          apiKeyName: String(shared.Name ?? `${series.label} 共享 Key`),
          apiKeyType: "personal_plan",
          series: series.key,
          uin: String(shared.Uin ?? identity?.uin ?? ""),
          appId: String(shared.AppId ?? identity?.appId ?? ""),
        };
      } catch (error) {
        notes.push(`${series.label}: ${sanitizeMessage(error?.message ?? error, secrets)}`);
      }
    }
  }

  let keys;
  try {
    keys = await listCloudApiKeys(ctx);
  } catch (error) {
    return {
      ok: false,
      error:
        `读取 TokenHub API Key 列表失败：${sanitizeMessage(error?.message ?? error, secrets)}。` +
        "请确认账号已开通 TokenHub，或改用“浏览器登录 + 手动 API Key”。",
      notes,
    };
  }

  const candidates = rankApiKeyCandidates(keys)
    .filter((key) => key.ApiKeyId && usablyEnabled(key))
    .slice(0, MAX_KEY_CANDIDATES);

  if (!candidates.length) {
    return {
      ok: false,
      error:
        "未在 TokenHub 控制台找到已启用且未耗尽的 API Key。请先在控制台 › TokenHub › API Key 管理创建/启用 Key，" +
        "或改用“浏览器登录 + 手动 API Key”。",
      notes,
    };
  }

  const failures = [];
  for (const candidate of candidates) {
    let plain = "";
    try {
      const detail = await describeCloudApiKey(ctx, { apiKeyId: candidate.ApiKeyId });
      plain = String(detail?.ApiKey ?? "").trim();
      if (!plain || /\s/.test(plain) || plain.includes("*")) {
        failures.push(`${candidate.Name || candidate.ApiKeyId}: 未能读取明文 Key`);
        continue;
      }
      if (String(detail?.Status ?? candidate.Status ?? "").toLowerCase() !== "enable") {
        failures.push(`${candidate.Name || candidate.ApiKeyId}: 已禁用`);
        continue;
      }
      if (String(detail?.QuotaStatus ?? candidate.QuotaStatus ?? "").toLowerCase() === "inactive") {
        failures.push(`${candidate.Name || candidate.ApiKeyId}: 额度已耗尽`);
        continue;
      }
      await verifyKeyAtBase(options.baseURL, plain, {
        fetchImpl: ctx.fetchImpl,
        timeoutMs: ctx.timeoutMs,
        signal: ctx.signal,
      });
      return {
        ok: true,
        key: plain,
        apiKeyId: String(detail.ApiKeyId ?? candidate.ApiKeyId),
        apiKeyName: String(detail.Name ?? candidate.Name ?? ""),
        apiKeyType: "api_key",
        uin: String(detail.Uin ?? candidate.Uin ?? identity?.uin ?? ""),
        appId: String(detail.AppId ?? candidate.AppId ?? identity?.appId ?? ""),
      };
    } catch (error) {
      failures.push(
        `${candidate.Name || candidate.ApiKeyId}: ${sanitizeMessage(error?.message ?? error, [...secrets, plain])}`,
      );
    }
  }

  const detail = failures.slice(0, 3).join("；");
  return {
    ok: false,
    error:
      `找到 ${candidates.length} 个启用的 API Key，但均无法通过 /v1/models 验证` +
      `${detail ? `（${detail}）` : ""}。请确认 Key 与站点/地域匹配，或改用“浏览器登录 + 手动 API Key”。`,
    notes,
  };
}
