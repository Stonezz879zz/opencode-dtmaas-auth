// WorkBuddy models, credits usage and daily check-in.

import { meterCall, planOf, signHeaders, keyOf } from "./auth.mjs";

const toInt = (v) => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export function buildModel(spec, site) {
  const context = toInt(spec.context) || 128_000;
  const output = toInt(spec.output) || Math.min(context, 32_000);
  const vision = Boolean(spec.vision);
  const reasoning = spec.reasoning !== false;
  const tool = spec.tool !== false;
  const model = {
    id: spec.id,
    name: spec.name || spec.id,
    limit: { context, output },
    reasoning,
    tool_call: tool,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: vision,
      toolcall: tool,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    variants: reasoning ? { low: {}, high: {}, max: {} } : {},
    reasoning_options: [],
    status: "active",
    api: { id: spec.id, url: `${site.endpoint}/v2`, npm: "@ai-sdk/openai-compatible" },
  };
  return model;
}

export function fallbackCatalog(site) {
  const models = {};
  for (const spec of site.models) models[spec.id] = buildModel(spec, site);
  return models;
}

function pluckModelRows(payload) {
  const d = payload?.data ?? payload;
  if (Array.isArray(d)) return d;
  for (const key of ["models", "model_list", "list", "ModelList"]) {
    if (Array.isArray(d?.[key])) return d[key];
  }
  if (Array.isArray(d?.config?.models)) return d.config.models;
  return [];
}

// /v3/config 里的 models 数组同时混有对话模型、代码补全（codewise-* / completion-gf）、
// 图像（hunyuan-image-*）、视频（kling-video-* / minimax-video-*）与内部实验模型；
// 真正可用于 /v2/chat/completions 的对话模型由 agents 里 name 为 cli 的 agent.models 给出。
const NON_CHAT_ID = /^(codewise-|completion-)|(?:^|[-_])(image|video|embedding|tts|asr|rerank)(?:[-_]|$)|^wb-lite$/i;

export function isChatModelRow(id, row) {
  if (!id) return false;
  if (NON_CHAT_ID.test(id)) return false;
  const type = String(row?.modelType ?? row?.type ?? "").toLowerCase();
  if (["image", "video", "embedding", "tts", "asr", "rerank", "completion"].includes(type)) return false;
  return true;
}

/** 解析 /v3/config：优先取 cli agent 的 models 列表，补上企业自定义 custom:* 模型。 */
export function parseConfigModels(payload, site) {
  const cfg = payload?.data ?? payload ?? {};
  const rows = pluckModelRows(payload);
  const byId = new Map();
  for (const row of rows) {
    const id = String(typeof row === "string" ? row : row?.id ?? row?.model ?? row?.modelId ?? "").trim();
    if (!id || byId.has(id)) continue;
    byId.set(id, typeof row === "string" ? { id } : row);
  }
  const agents = Array.isArray(cfg?.agents) ? cfg.agents : [];
  const cli = agents.find((a) => a && typeof a === "object" && String(a.name ?? "").toLowerCase() === "cli");
  const cliIds = (Array.isArray(cli?.models) ? cli.models : [])
    .map((id) => (typeof id === "string" ? id.trim() : ""))
    .filter(Boolean);

  const ids = [];
  const push = (id) => {
    if (!id || ids.includes(id)) return;
    if (!isChatModelRow(id, byId.get(id))) return;
    ids.push(id);
  };
  if (cliIds.length) {
    for (const id of cliIds) push(id);
  }
  // 企业账号自定义模型（custom:<name>|<name>），配置不是通过 cli agent 暴露的
  for (const id of byId.keys()) {
    if (id.startsWith("custom:")) push(id);
  }
  // 没有 cli agent 列表时（企业配置可能只带自定义模型或本地开关），退回全部对话行
  if (!ids.length) {
    for (const id of byId.keys()) push(id);
  }

  const models = {};
  for (const id of ids) {
    const row = byId.get(id) ?? {};
    const spec = site.models.find((m) => m.id === id);
    const reasoning =
      row.supportsReasoning === true || row.onlyReasoning === true || (row.reasoning && typeof row.reasoning === "object")
        ? true
        : row.supportsReasoning === false || row.onlyReasoning === false
          ? false
          : spec
            ? spec.reasoning !== false
            : true;
    const tool = row.supportsToolCall === undefined ? (row.tool === undefined ? true : row.tool !== false) : row.supportsToolCall === true;
    const vision = row.supportsImages === undefined ? (row.vision === undefined ? false : row.vision === true) : row.supportsImages === true;
    const name = String(row.name ?? row.displayName ?? spec?.name ?? id).trim() || id;
    models[id] = buildModel(
      {
        id,
        name,
        context: toInt(row.maxInputTokens) || toInt(row.context_length) || spec?.context,
        output: toInt(row.maxOutputTokens) || spec?.output,
        vision,
        tool,
        reasoning,
      },
      site,
    );
  }
  uniquifyNames(models);
  return models;
}

/** 同名模型（如 hy4.1-flash 与 hy4.1-flash-paid 都叫 Hy4.1 flash）追加 id 后缀区分。 */
function uniquifyNames(models) {
  const groups = new Map();
  for (const model of Object.values(models)) {
    const name = model.name;
    const list = groups.get(name) ?? [];
    list.push(model);
    groups.set(name, list);
  }
  for (const [name, list] of groups) {
    if (list.length < 2) continue;
    const base = list.find((b) => list.every((m) => m === b || m.id.startsWith(`${b.id}-`))) ?? list[0];
    for (const m of list) {
      if (m === base) continue;
      const rest = m.id.startsWith(`${base.id}-`) ? m.id.slice(base.id.length + 1) : m.id;
      m.name = `${name} (${rest.toUpperCase()})`;
    }
  }
}

export async function fetchConfigModels({ site, auth, fetchImpl, timeoutMs = 15_000, signal }) {
  const res = await fetchImpl(`${site.endpoint}/v3/config`, {
    headers: { ...signHeaders(site, auth), Accept: "application/json" },
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("WorkBuddy 登录已失效"), { signIn: "expired" });
  if (!res.ok) throw new Error(`WorkBuddy /v3/config HTTP ${res.status}`);
  const payload = await res.json().catch(() => null);
  const models = parseConfigModels(payload, site);
  if (!Object.keys(models).length) throw new Error("WorkBuddy /v3/config 未返回模型列表");
  return models;
}

const capacity = (v) => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round = (n) => Math.round(n * 100) / 100;
const compact = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));

function creditWindow(name, { used, total }) {
  return { name, used: (100 * used) / total, display: `${compact(used)} / ${compact(total)}`, amount: round(used), limit: round(total), unit: "credits" };
}

export function usageFromSummary(sum, site) {
  const out = { plan: planOf(sum), windows: [] };
  if (typeof sum?.SubscriptionPackageName === "string" && sum.SubscriptionPackageName.trim()) out.plan = sum.SubscriptionPackageName.trim();
  if (!sum || typeof sum !== "object") return out;
  const plan = { total: 0, used: 0 };
  const extra = { total: 0, used: 0 };
  let prepaid = 0;
  let bags = 0;
  const groups = (Array.isArray(sum.CreditGroups) ? sum.CreditGroups : []).filter((g) => g?.CycleTotalCapacity !== null && g?.CycleTotalCapacity !== undefined && g?.CycleTotalCapacity !== "");
  for (const group of groups) {
    const target = group.Kind === "plan_base" ? plan : extra;
    target.total += capacity(group.CycleTotalCapacity);
    target.used += capacity(group.CycleUsedCapacity);
  }
  if (!groups.length) {
    for (const p of Array.isArray(sum.Packages) ? sum.Packages : []) {
      if (p?.CycleTotalCapacity !== null && p?.CycleTotalCapacity !== undefined && p?.CycleTotalCapacity !== "") {
        plan.total += capacity(p.CycleTotalCapacity);
        plan.used += capacity(p.CycleUsedCapacity);
      } else if (p?.CycleRemainCapacity !== null && p?.CycleRemainCapacity !== undefined && p?.CycleRemainCapacity !== "") {
        prepaid += capacity(p.CycleRemainCapacity);
        bags += 1;
      }
    }
  } else {
    for (const p of Array.isArray(sum.Packages) ? sum.Packages : []) {
      if (p?.CycleTotalCapacity === null || p?.CycleTotalCapacity === undefined || p?.CycleTotalCapacity === "") {
        if (p?.CycleRemainCapacity !== null && p?.CycleRemainCapacity !== undefined && p?.CycleRemainCapacity !== "") {
          prepaid += capacity(p.CycleRemainCapacity);
          bags += 1;
        }
      }
    }
  }
  if (plan.total > 0 && extra.total > 0) {
    const planWindow = creditWindow("Credits", plan);
    const extraWindow = creditWindow("Extra credits", extra);
    const totalWindow = creditWindow("Total credits", { used: plan.used + extra.used, total: plan.total + extra.total });
    planWindow.aside = true;
    extraWindow.aside = true;
    out.windows.push(planWindow, extraWindow, totalWindow);
  } else {
    const total = plan.total + extra.total;
    const used = plan.used + extra.used;
    if (total > 0) out.windows.push(creditWindow("Credits", { used, total }));
  }
  if (bags > 0) {
    out.windows.push({ name: "Prepaid credits", balance: round(prepaid), display: `${compact(round(prepaid))} credits`, unit: "credits" });
  }
  return out;
}

export async function readUsage({ site, auth, fetchImpl, timeoutMs = 20_000 }) {
  if (keyOf(auth)) {
    return {
      plan: site.name,
      windows: [],
      error: "API Key 账号不读取积分：WorkBuddy 未向 API Key 开放积分接口；如需查看积分与签到，请用粘贴令牌（access/refresh token）登录。",
      signIn: "kept",
    };
  }
  try {
    const sum = await meterCall({ site, auth, path: "/billing/meter/get-user-resource-summary", fetchImpl, timeoutMs });
    return { ...usageFromSummary(sum, site), signIn: "kept" };
  } catch (error) {
    return {
      windows: [],
      error: `WorkBuddy 积分读取失败：${error?.message ?? error}`,
      signIn: error?.signIn === "expired" ? "expired" : "kept",
    };
  }
}

export async function checkin({ site, auth, fetchImpl, timeoutMs = 20_000 }) {
  if (keyOf(auth)) return { outcome: "ineligible", message: "API Key 账号无法签到：WorkBuddy 签到需要账号令牌（粘贴 access/refresh token 登录）" };
  try {
    let status;
    try {
      status = await meterCall({ site, auth, path: "/v2/billing/meter/checkin-activity-status", fetchImpl, timeoutMs });
    } catch (error) {
      if (error?.code === 1001 || error?.code === 10001) return { outcome: "done" };
      if (error?.status) return { outcome: "failed", message: error.message, ...(error?.signIn ? { signIn: error.signIn } : {}) };
      throw error;
    }
    if (!status?.active) return { outcome: "inactive", message: "WorkBuddy 签到活动当前未开启" };
    if (status.today_checked_in ?? status.todayCheckedIn) {
      const credit = Number(status.today_credit ?? status.daily_credit);
      return { outcome: "done", ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}) };
    }
    try {
      const got = await meterCall({ site, auth, path: "/v2/billing/meter/daily-checkin", fetchImpl, timeoutMs });
      const credit = Number(got?.credit);
      const streak = Number(got?.streak_days);
      return {
        outcome: "claimed",
        ...(Number.isFinite(credit) && credit > 0 ? { credit } : {}),
        ...(Number.isFinite(streak) && streak > 0 ? { streak } : {}),
        ...(got?.message ? { message: String(got.message) } : {}),
      };
    } catch (error) {
      if (error?.code === 1001 || error?.code === 10001) return { outcome: "done" };
      if (error?.code === 1002) return { outcome: "ineligible", message: error.message };
      if (error?.code === 1003) return { outcome: "inactive", message: error.message };
      if (error?.status === 401) return { outcome: "ineligible", message: `${site.name} 签到需要在官方客户端内完成` };
      return { outcome: "failed", message: `WorkBuddy 签到失败：${error?.message ?? error}`, ...(error?.signIn ? { signIn: error.signIn } : {}) };
    }
  } catch (error) {
    return { outcome: "failed", message: `WorkBuddy 签到失败：${error?.message ?? error}` };
  }
}
