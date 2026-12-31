// Raccoon model catalogue and usage/check-in helpers.

import { FALLBACK_MODELS, FREE_TAG, NPM } from "./constants.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

const DEFAULT_CONTEXT = 262_144;
const DEFAULT_OUTPUT = 65_536;

export function buildModel(spec, site) {
  const context = spec.context || DEFAULT_CONTEXT;
  const output = spec.output || Math.min(context, DEFAULT_OUTPUT);
  const vision = Boolean(spec.vision);
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning: Boolean(spec.reasoning),
    tool_call: spec.tool !== false,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: Boolean(spec.reasoning),
      attachment: vision,
      toolcall: spec.tool !== false,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: spec.reasoning ? { low: {}, high: {}, max: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: `${site}/api/web/llm/v2`, npm: NPM },
  };
  if (spec.multiplier === 0 || spec.free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  if (spec.multiplier > 0) model.rate = spec.multiplier;
  return model;
}

export function fallbackCatalog(site) {
  const models = {};
  for (const spec of FALLBACK_MODELS) models[spec.id] = buildModel(spec, site);
  return models;
}

export function rowsFromCatalog(payload) {
  const d = payload?.data ?? payload;
  if (Array.isArray(d?.categories)) {
    const rows = [];
    for (const category of d.categories) {
      if (category?.type && category.type !== "chat") continue;
      for (const model of Array.isArray(category?.models) ? category.models : []) {
        if (!isObject(model) || model.visible === false) continue;
        if (model.api_protocol && model.api_protocol !== "chat") continue;
        rows.push(model);
      }
    }
    return rows;
  }
  if (Array.isArray(d)) return d;
  if (Array.isArray(d?.models)) return d.models;
  if (Array.isArray(d?.list)) return d.list;
  if (Array.isArray(d?.model_list)) return d.model_list;
  return [];
}

export function normalizeCatalogRow(row, site) {
  if (!isObject(row)) return null;
  if (row.visible === false) return null;
  const protocol = String(row.api_protocol ?? row.model_type ?? row.type ?? row.category ?? "").toLowerCase();
  if (protocol && !/chat|llm|language|text/.test(protocol)) return null;
  const id = String(row.model_name ?? row.id ?? row.model_id ?? row.model ?? row.config_name ?? row.name ?? "").trim();
  if (!id) return null;
  const params = isObject(row.params) ? row.params : {};
  const context =
    toNumber(params.context_window ?? row.context_window ?? row.context_length ?? row.max_context_length ?? row.max_input_tokens) ||
    DEFAULT_CONTEXT;
  const output =
    toNumber(params.max_tokens ?? row.max_tokens ?? row.max_output_tokens ?? row.max_completion_tokens) ||
    Math.min(context, DEFAULT_OUTPUT);
  const tags = Array.isArray(row.tags) ? row.tags.map((t) => String(t).toLowerCase()) : [];
  const vision = Boolean(row.vision ?? row.support_vision ?? row.multimodal ?? tags.includes("vision"));
  const thinking = isObject(params.raccoon_thinking) ? params.raccoon_thinking : null;
  const reasoning = Boolean(row.reasoning ?? row.support_reasoning ?? row.thinking ?? (thinking?.supported === true) ?? tags.includes("reasoning"));
  const multiplierRaw = row.billing_effective_multiplier ?? row.billing_multiplier ?? row.multiplier ?? row.rate;
  const multiplier = multiplierRaw === undefined || multiplierRaw === null ? undefined : Number(multiplierRaw);
  return buildModel(
    {
      id,
      name: String(row.description ?? row.display_name ?? row.title ?? row.model_name ?? row.name ?? id),
      context,
      output,
      vision,
      reasoning,
      ...(Number.isFinite(multiplier) ? { multiplier } : {}),
    },
    site,
  );
}

export async function listModels({ token, site, fetchImpl, timeoutMs = 20_000, signal }) {
  const res = await fetchImpl(`${site}/api/web/llm/v2/model_catalog`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (res.status === 401) throw Object.assign(new Error("小浣熊登录已过期"), { signIn: "expired" });
  if (!res.ok) throw new Error(`小浣熊模型目录 HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  const models = {};
  for (const row of rowsFromCatalog(payload)) {
    const model = normalizeCatalogRow(row, site);
    if (model && !models[model.id]) models[model.id] = model;
  }
  if (!Object.keys(models).length) throw new Error("小浣熊模型目录为空");
  return models;
}

export async function fetchJson({ url, token, fetchImpl, timeoutMs = 20_000, headers = {}, signal, method = "GET", body }) {
  const res = await fetchImpl(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const text = await res.text().catch(() => "");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

export function isExpiredResponse(status, json) {
  const code = String(json?.code ?? json?.error?.code ?? "");
  return status === 401 || code === "200003" || code === "401";
}

function unwrap(json) {
  const data = json && typeof json === "object" && json.data && typeof json.data === "object" ? json.data : json;
  return data && typeof data === "object" ? data : {};
}

function maskPhone(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (text.includes("*")) return text;
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7) return text;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

export async function readAccount({ token, site, fetchImpl, timeoutMs = 20_000, signal }) {
  // Account profile (phone) — optional for display.
  let phone = "";
  try {
    const profile = await fetchJson({ url: `${site}/api/web/auth/v1/user_info`, token, fetchImpl, timeoutMs, signal });
    if (profile.ok) {
      const data = unwrap(profile.json);
      phone = maskPhone(String(data.phone ?? data.mobile ?? data.masked_phone ?? ""));
    }
  } catch {
    phone = "";
  }
  // Balance: /points/v1/balance, falling back to setting_info.
  let avail;
  let daily = null;
  let balanceExpired = false;
  try {
    const balance = await fetchJson({ url: `${site}/api/web/points/v1/balance`, token, fetchImpl, timeoutMs, signal });
    if (isExpiredResponse(balance.status, balance.json)) balanceExpired = true;
    else if (balance.ok && Number(balance.json?.code ?? 0) === 0) {
      const data = unwrap(balance.json);
      const n = Number(data.available_points ?? data.availablePoints);
      if (Number.isFinite(n)) {
        avail = Math.floor(n);
        const d = Number(data.daily_points ?? data.dailyPoints);
        daily = Number.isFinite(d) ? Math.floor(d) : null;
      }
    }
  } catch {
    /* fall through */
  }
  let setting = null;
  if (avail === undefined && !balanceExpired) {
    const info = await fetchJson({
      url: `${site}/api/web/office/v3/setting_info`,
      token,
      fetchImpl,
      timeoutMs,
      signal,
      headers: { "X-Client-Platform": "desktop-windows", "X-Client-Version": "v1.0.0", "X-Raccoon-Language": "zh" },
    });
    if (isExpiredResponse(info.status, info.json)) balanceExpired = true;
    else if (info.ok) {
      setting = unwrap(info.json);
      const n = Number(setting.available_points ?? setting.availablePoints);
      if (Number.isFinite(n)) avail = Math.floor(n);
    }
  }
  if (balanceExpired) return { error: "小浣熊登录已过期，请重新登录", signIn: "expired" };
  if (avail === undefined) return { error: "读取小浣熊积分失败", signIn: "kept" };
  const windows = [];
  windows.push({
    name: "Credits",
    remaining: avail,
    display: `${avail.toLocaleString("en-US")} 积分`,
    unit: "积分",
  });
  if (daily !== null) {
    windows.push({
      name: "Daily pool",
      remaining: daily,
      display: `每日池 ${daily.toLocaleString("en-US")} 积分 · 每日发放（7 天有效）`,
      aside: true,
      unit: "积分",
    });
  }
  const planName = setting?.subscription?.plan_name ?? setting?.plan_name ?? setting?.vip_type ?? "";
  return {
    plan: planName ? `商汤小浣熊 · ${planName}` : "商汤小浣熊",
    ...(phone ? { user: phone } : {}),
    balance: `${avail.toLocaleString("en-US")} 积分`,
    windows,
    signIn: "kept",
    _setting: setting,
  };
}

export function beijingDay(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export function dailyClaimOf(info) {
  const body = isObject(info?.data) ? info.data : info;
  const claim = body?.daily_point_claim;
  if (!claim || typeof claim !== "object" || claim.enabled !== true) return "";
  return claim.status === "claimable" || claim.status === "claimed" ? claim.status : "";
}

export async function runCheckin({ token, site, fetchImpl, timeoutMs = 20_000 }) {
  try {
    const info = await fetchJson({
      url: `${site}/api/web/office/v3/setting_info`,
      token,
      fetchImpl,
      timeoutMs,
      headers: { "X-Client-Platform": "desktop-windows", "X-Client-Version": "v1.0.0", "X-Raccoon-Language": "zh" },
    });
    if (isExpiredResponse(info.status, info.json)) {
      return { outcome: "failed", message: "小浣熊登录已过期，请重新登录", signIn: "expired" };
    }
    if (!info.ok) return { outcome: "failed", message: `读取小浣熊设置失败（HTTP ${info.status}）` };
    const claim = dailyClaimOf(info.json);
    if (claim === "claimed") return { outcome: "done", message: "今日每日积分已领取" };
    if (claim === "claimable") {
      return {
        outcome: "ineligible",
        message: "今日每日积分需要验证码手动领取：请在今天 24:00 前到小浣熊客户端或网页版（https://xiaohuanxiong.com/work）「资源用量 › 积分明细」点「每日积分领取」完成验证",
      };
    }
    return { outcome: "inactive", message: "该账号每日积分不由插件自动发放（每日积分需在小浣熊内领取）" };
  } catch (error) {
    return { outcome: "failed", message: `签到失败：${error?.message ?? error}` };
  }
}
