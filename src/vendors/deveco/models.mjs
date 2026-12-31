// DevEco Code model catalogue from /codeGenie/modelConfig.

import { NPM } from "./constants.mjs";

const MODALITIES = new Set(["text", "audio", "image", "video", "pdf"]);

function efforts(raw) {
  if (typeof raw !== "string") return { levels: [] };
  try {
    const parsed = JSON.parse(raw);
    const items = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string" && s) : []);
    if (Array.isArray(parsed)) return { levels: items(parsed) };
    const levels = items(parsed?.level);
    return { levels, default: levels.includes(parsed?.default) ? parsed.default : undefined };
  } catch {
    return { levels: [] };
  }
}

export function modelsOf(body, studio) {
  if (body?.code !== 200 || !Array.isArray(body?.body?.inner_models)) {
    throw new Error("DevEco Code 未返回模型列表");
  }
  const groups = body.body.inner_models;
  const map = groups.findLast?.((g) => g?.task_default_model_map)?.task_default_model_map ?? {};
  const left = new Set(String(map.blacklist ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const rows = {};
  for (const group of groups) {
    for (const c of Array.isArray(group?.model_configs) ? group.model_configs : []) {
      const id = typeof c?.model_id === "string" ? c.model_id : "";
      if (!id || left.has(id) || rows[id]) continue;
      const reasoning = c.thinking_mode === "on";
      const tools = c.tool_call_mode === "tool_calls";
      const input = (Array.isArray(c.input_modalities) ? c.input_modalities : []).filter((m) => MODALITIES.has(m));
      const inputs = input.length ? input : ["text"];
      const outputNum = typeof c.output === "number" ? c.output : parseInt(c.output, 10);
      const e = efforts(c.reasoning_effort);
      const variants = reasoning && e.levels.length ? Object.fromEntries(e.levels.map((l) => [l, { reasoningEffort: l }])) : {};
      rows[id] = {
        id,
        providerID: "deveco",
        name: id,
        ...(group.group_name_cn || group.group_name ? { family: group.group_name_cn || group.group_name } : {}),
        api: { id, url: `${studio}/sse/codeGenie/maas/v2`, npm: NPM },
        status: "active",
        headers: {},
        options: reasoning && e.default ? { reasoningEffort: e.default } : {},
        limit: { context: Number(c.context_window) || 32768, output: Number.isFinite(outputNum) && outputNum > 0 ? outputNum : 8192 },
        reasoning,
        tool_call: tools,
        attachment: inputs.includes("image"),
        temperature: true,
        modalities: { input: inputs, output: ["text"] },
        capabilities: {
          temperature: true,
          reasoning,
          toolcall: tools,
          attachment: inputs.includes("image"),
          input: Object.fromEntries(inputs.map((m) => [m, true])),
          output: { text: true },
        },
        cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        release_date: "",
        variants,
      };
    }
  }
  return rows;
}

export function fallbackCatalog() {
  return {};
}
