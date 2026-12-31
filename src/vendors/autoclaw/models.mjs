// AutoClaw models, wallets usage and check-in card.

import { randomUUID } from "node:crypto";

import {
  FREE_TAG,
  MODEL_CONFIG_PATH,
  NPM,
  WALLETS_PATH,
  WALLETS_V1_PATH,
  CHECKIN_CARD_PATH,
  CHECKIN_CLAIM_PATH,
} from "./constants.mjs";
import { checkinHeaders } from "./auth.mjs";
import { isObject, toNumber } from "../../shared/util.mjs";

export function buildModel(spec, site) {
  const context = spec.context || 128_000;
  const output = spec.output || 32_000;
  const efforts = Array.isArray(spec.efforts)
    ? [...new Set(spec.efforts.map((e) => String(e).toLowerCase()).filter((e) => ["low", "medium", "high", "xhigh", "max"].includes(e)))]
    : ["low", "high", "max"];
  const reasoning = spec.reasoning !== false;
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning,
    tool_call: spec.tool !== false,
    attachment: Boolean(spec.vision),
    temperature: true,
    structured_output: false,
    modalities: { input: spec.vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: Boolean(spec.vision),
      toolcall: spec.tool !== false,
      input: { text: true, image: Boolean(spec.vision), audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: reasoning ? Object.fromEntries(efforts.map((e) => [e, {}])) : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: `${site.chatHost}/autoclaw-proxy/proxy/autoclaw`, npm: NPM },
  };
  if (spec.rate) model.rate = spec.rate;
  if (spec.free) {
    model.free = true;
    model.tag = FREE_TAG;
  }
  return model;
}

export function fallbackCatalog(site) {
  const models = {};
  for (const spec of site.models) models[spec.id] = buildModel(spec, site);
  return models;
}

export function rowsFromModelConfig(payload) {
  const d = payload?.data ?? payload;
  if (Array.isArray(d)) return d;
  if (Array.isArray(d?.models)) return d.models;
  if (Array.isArray(d?.list)) return d.list;
  if (Array.isArray(d?.model_list)) return d.model_list;
  return [];
}

export async function listModels({ token, site, fetchImpl, timeoutMs = 20_000, signal }) {
  const res = await fetchImpl(`${site.catalogHost}${MODEL_CONFIG_PATH}`, {
    headers: checkinHeaders(token, site.cn),
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("AutoClaw 登录已失效"), { signIn: "expired" });
  if (!res.ok) throw new Error(`AutoClaw 模型目录 HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  const models = {};
  for (const row of rowsFromModelConfig(payload)) {
    if (!isObject(row)) continue;
    const id = String(row.routeModelId ?? row.id ?? row.model ?? "").trim();
    if (!id) continue;
    const factor = toNumber(row.creditCostFactor);
    const inputs = Array.isArray(row.input) ? row.input.map((v) => String(v).toLowerCase()) : [];
    const efforts = Array.isArray(row.reasoningLevel)
      ? row.reasoningLevel
      : Array.isArray(row.reasoningLevels)
        ? row.reasoningLevels
        : undefined;
    const context =
      toNumber(row.contextWindow ?? row.contextLength ?? row.context_length ?? row.maxInputTokens ?? row.max_input_tokens) || 128_000;
    const output = toNumber(row.maxTokens ?? row.maxOutputTokens ?? row.max_output_tokens) || 32_000;
    models[id] = buildModel(
      {
        id,
        name: String(row.name ?? row.displayName ?? row.label ?? id),
        context,
        output,
        reasoning: row.reasoning !== false,
        ...(Array.isArray(efforts) ? { efforts } : {}),
        vision: Boolean(inputs.includes("image") || row.vision || row.supportVision || row.visionInput),
        ...(factor && factor > 0 ? { rate: factor } : {}),
      },
      site,
    );
  }
  if (!Object.keys(models).length) throw new Error("AutoClaw 模型目录为空");
  return models;
}

async function requestHosts(hosts, path, options, { token, cn, fetchImpl, timeoutMs = 20_000, method = "GET", body, extraHeaders } = {}) {
  let lastError;
  for (const host of hosts) {
    try {
      const res = await fetchImpl(`${host}${path}`, {
        method,
        headers: { ...checkinHeaders(token, cn), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      const text = await res.text().catch(() => "");
      let env = null;
      try {
        env = text ? JSON.parse(text) : null;
      } catch {
        env = null;
      }
      if (res.status === 401 || res.status === 403 || Number(env?.code) === 410000) {
        lastError = Object.assign(new Error(env?.message || "AutoClaw 登录已失效"), { signIn: "expired", fatal: true });
        continue;
      }
      if (!isObject(env) || typeof env.code !== "number") {
        lastError = new Error(`AutoClaw HTTP ${res.status}`);
        continue;
      }
      return { env, status: res.status };
    } catch (error) {
      if (error?.fatal) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error("AutoClaw 请求失败");
}

export async function readUsage({ token, site, fetchImpl, timeoutMs = 20_000, signal }) {
  try {
    const requests = { token, cn: site.cn, fetchImpl, timeoutMs };
    let total;
    let wallets = [];
    let detail = "";
    try {
      const v2 = await requestHosts(site.walletHosts, WALLETS_PATH, {}, requests);
      if (v2.env.code !== 0) throw Object.assign(new Error(v2.env.message || `AutoClaw 钱包错误（${v2.env.code}）`), { signIn: "kept" });
      const data = v2.env.data ?? {};
      total = toNumber(data.total_balance);
      if (Array.isArray(data.wallets)) wallets = data.wallets;
    } catch (error) {
      if (error?.signIn === "expired") throw error;
      detail = error?.message ?? String(error);
    }
    if (total === undefined) {
      const v1 = await requestHosts(site.walletHosts, WALLETS_V1_PATH, {}, requests);
      if (v1.env.code !== 0) throw Object.assign(new Error(v1.env.message || `AutoClaw 钱包错误（${v1.env.code}）`), { signIn: "kept" });
      total = toNumber(v1.env.data?.total_balance);
      if (total === undefined) throw new Error(detail || "AutoClaw 钱包未返回 total_balance");
    }
    const parts = [];
    for (const wallet of wallets) {
      if (!isObject(wallet)) continue;
      const label = String(wallet.wallet_name ?? wallet.name ?? wallet.wallet_type ?? "").trim();
      const balance = toNumber(wallet.balance ?? wallet.total_balance);
      if (label && balance !== undefined) parts.push(`${label} ${Math.floor(balance)}`);
    }
    const rounded = Math.floor(total);
    const text = `${rounded.toLocaleString("en-US")} 积分${parts.length ? `（${parts.join(" · ")}）` : ""}`;
    return {
      plan: site.name,
      balance: text,
      windows: [
        {
          name: "积分余额",
          balance: rounded,
          display: `${rounded.toLocaleString("en-US")} 积分`,
          unit: "积分",
        },
      ],
      signIn: "kept",
    };
  } catch (error) {
    return {
      windows: [],
      error: `AutoClaw 积分读取失败：${error?.message ?? error}`,
      signIn: error?.signIn === "expired" ? "expired" : "kept",
    };
  }
}

export async function checkinCard({ token, site, fetchImpl, timeoutMs = 20_000 }) {
  const opts = { token, cn: site.cn, fetchImpl, timeoutMs };
  try {
    let read;
    try {
      read = await requestHosts(site.checkinHosts, CHECKIN_CARD_PATH, {}, opts);
    } catch (error) {
      return { outcome: "failed", message: `AutoClaw 连续签到卡片失败：${error?.message ?? error}`, ...(error?.signIn ? { signIn: error.signIn } : {}) };
    }
    const env = read.env;
    if (env.code !== 0) {
      if (env.code === 650301) return { outcome: "ineligible", message: `连续签到不可领${env.message ? `（${env.message}）` : ""}` };
      if (env.code === 650304) return { outcome: "done" };
      return { outcome: "failed", message: `连续签到卡片读取失败：${env.message || "未知错误"}（${env.code}）` };
    }
    const card = isObject(env.data) ? env.data : null;
    if (!card || typeof card.biz_date !== "string" || !card.biz_date) return { outcome: "failed", message: "连续签到卡片无法解析" };
    if (card.claim_status === "claimed") {
      const credit = toNumber(card.claimed_amount);
      const streak = toNumber(card.daily?.streak?.current_streak_days);
      return { outcome: "done", ...(credit !== undefined ? { credit } : {}), ...(streak ? { streak } : {}) };
    }
    if (card.card_visible !== true) return { outcome: "inactive" };
    if (card.claim_status === "processing") return { outcome: "failed", message: "连续签到奖励发放中，稍后再查" };
    let claimed;
    try {
      claimed = await requestHosts(site.checkinHosts, CHECKIN_CLAIM_PATH, {}, { ...opts, method: "POST", body: { client_request_id: randomUUID() } });
    } catch (error) {
      return { outcome: "failed", message: `AutoClaw 连续签到领取失败：${error?.message ?? error}`, ...(error?.signIn ? { signIn: error.signIn } : {}) };
    }
    if (claimed.env.code !== 0) {
      if (claimed.env.code === 650304) {
        let again = null;
        try {
          again = await requestHosts(site.checkinHosts, CHECKIN_CARD_PATH, {}, opts);
        } catch {
          again = null;
        }
        const data = again?.env?.code === 0 ? again.env.data ?? {} : {};
        const credit = toNumber(data.claimed_amount);
        const streak = toNumber(data.daily?.streak?.current_streak_days);
        return { outcome: "done", ...(credit !== undefined ? { credit } : {}), ...(streak ? { streak } : {}) };
      }
      if (claimed.env.code === 650301) return { outcome: "ineligible", message: `连续签到不可领${claimed.env.message ? `（${claimed.env.message}）` : ""}` };
      return { outcome: "failed", message: `连续签到领取失败：${claimed.env.message || "未知错误"}（${claimed.env.code}）` };
    }
    const d = isObject(claimed.env.data) ? claimed.env.data : {};
    const items = Array.isArray(d.items) ? d.items.filter((x) => isObject(x)) : [];
    const amount = toNumber(d.claimed_amount);
    const streak = toNumber(d.streak?.current_streak_days ?? d.streak) ?? toNumber(card.daily?.streak?.projected_current_streak_days);
    if (d.result === "partial_success") {
      return { outcome: "failed", ...(amount !== undefined ? { credit: amount } : {}), ...(streak ? { streak } : {}), message: `连续签到部分到账${amount ? ` +${amount}` : ""}，其余稍后重试` };
    }
    if (d.result !== "success") return { outcome: "failed", message: `连续签到领取失败（${String(d.result ?? "无结果")}）` };
    if (items.length > 0 && items.every((x) => x.replayed === true)) {
      return { outcome: "done", ...(amount !== undefined ? { credit: amount } : {}), ...(streak ? { streak } : {}) };
    }
    return {
      outcome: "claimed",
      ...(amount !== undefined ? { credit: amount } : {}),
      ...(streak ? { streak } : {}),
      message: `连续签到${amount ? ` +${amount}` : ""}${streak ? ` · 连签 ${streak} 天` : ""}`,
    };
  } catch (error) {
    return { outcome: "failed", message: `AutoClaw 签到失败：${error?.message ?? error}` };
  }
}
