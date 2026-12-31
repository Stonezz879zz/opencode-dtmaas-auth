// WPS 灵犀 model catalogue: live plans endpoint and the built-in snapshot.

import { BASE, DEFAULT_MODELS, NPM, PLANS_PATH } from "./constants.mjs";
import { basicHeaders } from "./auth.mjs";

export function isChatModelId(id) {
  return typeof id === "string" && id.trim().length > 0 && !["auto", "plan_pro", "plan_max"].includes(id.trim());
}

export function variantsOf(reasoningOrEfforts) {
  if (Array.isArray(reasoningOrEfforts)) {
    const levels = [...new Set(reasoningOrEfforts
      .map((level) => String(level ?? "").trim().toLowerCase())
      .filter((level) => ["low", "medium", "high", "max"].includes(level)))];
    if (levels.length) return Object.fromEntries(levels.map((level) => [level, {}]));
  }
  return reasoningOrEfforts ? { low: {}, high: {}, max: {} } : {};
}

export function rateOf(multiplier) {
  const text = String(multiplier ?? "").replace(/[~≈～〜∼]/g, "").replace(/\s+/g, "").toLowerCase();
  const match = /^x?([0-9]*\.?[0-9]+)x?$/.exec(text);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function configModels() {
  return Object.fromEntries(
    DEFAULT_MODELS.map((m) => [
      m.id,
      {
        name: m.name,
        ...(rateOf(m.multiplier) ? { rate: rateOf(m.multiplier) } : {}),
        limit: { context: m.context, output: 65536 },
        tool_call: true,
        ...(m.reasoning ? { reasoning: true, variants: variantsOf(m.reasoning) } : {}),
      },
    ]),
  );
}

export function modelOf(provider, m) {
  const isReasoning = Boolean(m.reasoning || (m.reasoning_efforts && m.reasoning_efforts.length > 0));
  const rate = rateOf(m.multiplier);
  const vision = Boolean(m.support_multimodal ?? m.vision);
  const context = m.max_context_tokens || m.context || 1048576;
  const output = m.max_new_tokens || m.maxOutput || 65536;
  return {
    id: m.id || m.key,
    providerID: provider?.id || "wps-lingxi",
    name: m.name || m.id,
    ...(rate ? { rate } : {}),
    api: { id: m.id || m.key, url: `${BASE}/api`, npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context, output },
    reasoning: isReasoning,
    attachment: vision,
    temperature: true,
    structured_output: false,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    interleaved: false,
    capabilities: {
      temperature: true,
      reasoning: isReasoning,
      attachment: vision,
      toolcall: true,
      input: { text: true, image: vision, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    tool_call: true,
    reasoning_options: [],
    variants: variantsOf(m.reasoning_efforts ?? (isReasoning ? ["low", "high", "max"] : undefined)),
  };
}

export async function fetchModelPlans(cookie, base = BASE, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  try {
    const res = await fetchImpl(`${base}${PLANS_PATH}`, {
      headers: basicHeaders(cookie, base),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const json = await res.json().catch(() => null);
    const data = json?.data || {};
    if (!Array.isArray(data.models)) return [];
    const list = [];
    for (const m of data.models) {
      if (!isChatModelId(m?.key)) continue;
      list.push({
        id: m.key,
        name: m.name || m.key,
        desc: m.desc || m.intro || "",
        multiplier: m.multiplier || "",
        max_context_tokens: m.max_context_tokens || 1048576,
        max_new_tokens: m.max_new_tokens,
        support_multimodal: Boolean(m.support_multimodal),
        reasoning_efforts: Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts : [],
        reasoning: Boolean(m.reasoning_efforts && m.reasoning_efforts.length),
      });
    }
    return list;
  } catch {
    return [];
  }
}
