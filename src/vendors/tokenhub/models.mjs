// TokenHub data-plane model list (/v1/models or /plan/v3/models), optional
// control-plane enrichment and OpenCode/Magpie model shaping.

import {
  DEFAULT_MODEL_LIMIT,
  MODEL_TAGS,
  NPM,
  USER_AGENT,
} from "./constants.mjs";
import {
  isKnownNonChat,
  lookupModelSpec,
  parseTokenCount,
  reasoningHeuristic,
} from "./catalog.mjs";
import { fetchJson, isObject, toNumber } from "./http.mjs";

export function apiHeaders(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
}

export function modelsUrl(baseURL) {
  return `${String(baseURL).replace(/\/+$/, "")}/models`;
}

/**
 * GET {baseURL}/models — OpenAI-compatible list:
 *   { object: "list", data: [{ id, object, name, created, status }] }
 * 401 and TokenHub 401xxx business codes are surfaced as kind "auth".
 */
export async function fetchApiModels(apiKey, baseURL, { fetchImpl, timeoutMs, signal } = {}) {
  const { json } = await fetchJson(fetchImpl, modelsUrl(baseURL), {
    headers: apiHeaders(apiKey),
    timeoutMs,
    signal,
    secrets: [apiKey],
  });
  if (!isObject(json) || !Array.isArray(json.data)) {
    const error = new Error("TokenHub /models 返回格式异常（缺少 data 数组）");
    error.kind = "format";
    throw error;
  }
  return json.data;
}

/** Builds a lowercase-id -> DescribeModelList item lookup. */
export function cloudModelMap(cloudModels) {
  const map = new Map();
  for (const model of Array.isArray(cloudModels) ? cloudModels : []) {
    if (!isObject(model)) continue;
    const id = String(model.ModelId ?? "").trim().toLowerCase();
    if (id && !map.has(id)) map.set(id, model);
  }
  return map;
}

function positiveLimit(...values) {
  for (const value of values) {
    const number = parseTokenCount(value) ?? toNumber(value);
    if (number !== undefined && number > 0) return Math.round(number);
  }
  return undefined;
}

function dateFromValue(value) {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "";
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    if (/^\d{10,13}$/.test(text)) return dateFromValue(Number(text));
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
    return "";
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const date = new Date(value > 1e12 ? value : value * 1000);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }
  return "";
}

function cloudTagText(cloudInfo) {
  if (!isObject(cloudInfo)) return "";
  const tags = Array.isArray(cloudInfo.Tags) ? cloudInfo.Tags.map(String) : [];
  return `${tags.join(" ")} ${cloudInfo.ModelType ?? ""} ${cloudInfo.Description ?? ""}`.toLowerCase();
}

function cloudSuggestsVision(cloudInfo) {
  if (!isObject(cloudInfo)) return false;
  const text = cloudTagText(cloudInfo);
  return /图片理解|多模态理解|视觉理解|image understanding|vision input|图片、视频|image input/.test(text);
}

function cloudSuggestsReasoning(cloudInfo) {
  if (!isObject(cloudInfo)) return false;
  const text = cloudTagText(cloudInfo);
  return /深度思考|思考|thinking|reasoning/.test(text);
}

function modelStatusOf(apiModel) {
  return String(apiModel?.status ?? "online").trim().toLowerCase();
}

function tagFor({ status, baseTag }) {
  if (status === "pre-offline") return MODEL_TAGS.preOffline;
  return baseTag || "";
}

/**
 * Turns one /models item into an OpenCode/Magpie provider model.
 * Static catalog + control-plane DescribeModelList + /models fields are merged
 * conservatively; unknown models keep the provider's live list entry.
 */
export function normalizeModel(
  apiModel,
  { cloudInfo, baseURL, baseTag = "", options = {} } = {},
) {
  if (!isObject(apiModel)) return null;
  const id = String(apiModel.id ?? "").trim();
  if (!id) return null;
  const status = modelStatusOf(apiModel);
  if (["offline", "maintenance", "discontinued", "disabled"].includes(status)) return null;
  if (status === "pre-offline" && !options.includePreOffline) return null;
  if (!options.includeNonChat && isKnownNonChat(id, cloudInfo)) return null;

  const spec = lookupModelSpec(id);
  const cloudSpec = isObject(cloudInfo?.ModelSpec) ? cloudInfo.ModelSpec : {};

  const context =
    positiveLimit(cloudSpec.ContextLength, spec?.context) ?? DEFAULT_MODEL_LIMIT.context;
  const output =
    positiveLimit(cloudSpec.MaxOutputToken, spec?.output) ?? DEFAULT_MODEL_LIMIT.output;

  const apiName = String(apiModel.name ?? apiModel.display_name ?? "").trim();
  const cloudName = String(cloudInfo?.DisplayName ?? cloudInfo?.ModelName ?? "").trim();
  const specName = String(spec?.name ?? "").trim();
  const name = cloudName || (apiName && apiName !== id ? apiName : specName || apiName || id);

  const vision = Boolean(spec?.vision) || cloudSuggestsVision(cloudInfo);
  let reasoning = typeof spec?.reasoning === "boolean" ? spec.reasoning : reasoningHeuristic(id);
  if (cloudSuggestsReasoning(cloudInfo)) reasoning = true;

  const input = vision ? ["text", "image"] : ["text"];
  const attachment = vision;
  const toolCall = spec?.tool !== false;
  const temperature = true;
  const structured = Boolean(spec?.structured);

  const model = {
    id,
    name,
    limit: { context, output },
    reasoning,
    tool_call: toolCall,
    attachment,
    temperature,
    structured_output: structured,
    modalities: { input, output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature,
      reasoning,
      attachment,
      toolcall: toolCall,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: {
      input: 0,
      output: 0,
      cache_read: 0,
      cache_write: 0,
      cache: { read: 0, write: 0 },
    },
    release_date: dateFromValue(cloudInfo?.ReleaseAt) || dateFromValue(apiModel.created) || "",
    variants: {},
    reasoning_options: [],
    status: "active",
    api: { id, url: baseURL, npm: NPM },
  };

  const tag = tagFor({
    status,
    baseTag: baseTag || (/^deepseek\//i.test(id) ? MODEL_TAGS.direct : ""),
  });
  if (tag) model.tag = tag;
  return model;
}

export function buildProviderModels(
  apiModels,
  { cloudCatalog = null, baseURL, options = {}, baseTag = "" } = {},
) {
  const result = {};
  const seen = new Set();
  for (const apiModel of Array.isArray(apiModels) ? apiModels : []) {
    if (!isObject(apiModel)) continue;
    const id = String(apiModel.id ?? "").trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const cloudInfo = cloudCatalog?.get(key);
    const model = normalizeModel(apiModel, {
      cloudInfo,
      baseURL,
      baseTag,
      options,
    });
    if (model) result[model.id] = model;
  }
  return result;
}

/**
 * Full model-list pipeline for one account: live /models call (+ optional
 * control-plane enrichment / Token Plan personal model-list fallback).
 * Access/auth failures abort; enrichment failures are ignored.
 */
export async function listModelsForAccount(
  apiKey,
  {
    baseURL,
    apiKeyType = "api_key",
    options,
    fetchImpl,
    signal,
    loadCloudCatalog,
    loadPlanModels,
  },
) {
  const cloudPromise = Promise.resolve()
    .then(() => (typeof loadCloudCatalog === "function" ? loadCloudCatalog() : null))
    .catch(() => null);

  let apiModels;
  try {
    apiModels = await fetchApiModels(apiKey, baseURL, {
      fetchImpl,
      timeoutMs: options.timeoutMs,
      signal,
    });
  } catch (error) {
    if (error?.kind === "auth") throw error;
    if (apiKeyType === "personal_plan" && typeof loadPlanModels === "function") {
      const fallback = await Promise.resolve()
        .then(() => loadPlanModels())
        .catch(() => null);
      if (Array.isArray(fallback) && fallback.length) {
        apiModels = fallback.map((item) => ({
          id: String(item.ModelId ?? item.id ?? "").trim(),
          name: String(item.DisplayName ?? item.name ?? "").trim(),
          status: "online",
        }));
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }

  const cloudModels = await cloudPromise;
  const cloudCatalog = cloudModels instanceof Map ? cloudModels : cloudModelMap(cloudModels);
  const baseTag = apiKeyType === "personal_plan" ? MODEL_TAGS.plan : "";

  return {
    models: buildProviderModels(apiModels, { cloudCatalog, baseURL, options, baseTag }),
    accessibleCount: Array.isArray(apiModels) ? apiModels.length : 0,
    enrichedCount: cloudCatalog.size,
  };
}
