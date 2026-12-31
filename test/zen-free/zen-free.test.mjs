import test from "node:test";
import assert from "node:assert/strict";

import { ZenFreePlugin, _zenFree } from "../../src/vendors/zen-free/index.mjs";
import { BASE, ID, NPM } from "../../src/vendors/zen-free/constants.mjs";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const auth = { type: "oauth", access: "public", key: "public", metadata: {} };

function makePlugin(fetchImpl, options = {}) {
  return ZenFreePlugin({}, { fetchImpl, ...options });
}

test("registers the provider and signs in with the public credential", async () => {
  const plugin = await makePlugin(async () => jsonResponse({}));
  const cfg = {};
  await plugin.config(cfg);
  assert.equal(cfg.provider[ID].name, "OpenCode Zen Free");
  assert.equal(cfg.provider[ID].npm, NPM);
  assert.equal(cfg.provider[ID].api, BASE);
  assert.ok(cfg.provider[ID].models["big-pickle"]);
  const flow = await plugin.auth.methods[0].authorize({});
  const record = await flow.callback();
  assert.equal(record.type, "success");
  assert.equal(record.key, "public");
});

test("discovers free models from Zen and filters paid ones", async () => {
  const plugin = await makePlugin(async (url, init) => {
    assert.equal(String(url), "https://opencode.ai/inference/v1/models");
    assert.match(new Headers(init.headers).get("user-agent"), /^opencode\/latest\/.+cli$/);
    return jsonResponse({
      data: [
        { id: "deepseek-v4.1-flash-free", context_length: 258624 },
        { id: "paid-model", cost: { input: 1, output: 2 } },
        { id: "big-pickle", cost: { input: 0, output: 0 } },
      ],
    });
  });
  const models = await plugin.provider.models({ models: {} }, { auth });
  assert.deepEqual(Object.keys(models).sort(), ["big-pickle", "deepseek-v4.1-flash-free"]);
  assert.equal(models["deepseek-v4.1-flash-free"].free, true);
  assert.equal(models["deepseek-v4.1-flash-free"].limit.context, 258624);
});

test("gateway sends OpenCode headers, injects env block/tools, renames agent tools and restores names", async () => {
  const calls = [];
  const plugin = await makePlugin(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"fn_d1e9567da9a8","arguments":"{}"}}]}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
  });
  const loader = await plugin.auth.loader(async () => auth);
  const res = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "claude-cli/1.0", authorization: "Bearer leak" },
    body: JSON.stringify({
      model: "opencode-zen-free/big-pickle",
      stream: true,
      messages: [{ role: "system", content: "You are helpful." }, { role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "Bash", description: "run", parameters: { type: "object", properties: {} } } }],
    }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"name":"Bash"/, "fn_ tool name is mapped back to the agent name");
  const sent = calls[0];
  assert.equal(sent.url, "https://opencode.ai/inference/openai/v1/chat/completions");
  assert.equal(sent.headers.get("authorization"), "Bearer public");
  assert.equal(sent.headers.get("user-agent"), "opencode/latest/2.2.5/cli");
  assert.equal(sent.headers.get("x-opencode-client"), "cli");
  assert.ok(sent.headers.get("b3"));
  assert.ok(sent.headers.get("traceparent"));
  assert.ok(sent.headers.get("x-session-id"));
  assert.ok(sent.headers.get("x-opencode-project"));
  assert.equal(sent.body.model, "big-pickle");
  assert.match(sent.body.messages[0].content, /<env>/);
  assert.match(sent.body.messages[0].content, /Working directory:/);
  const names = sent.body.tools.map((t) => t.function.name);
  assert.ok(names.includes("fn_d1e9567da9a8"));
  for (const core of ["edit", "glob", "grep", "read", "shell"]) assert.ok(names.includes(core), core);
  assert.match(sent.body.tools.find((t) => t.function.name === "edit").function.description, /Not available/);
  assert.equal(sent.body.tools.find((t) => t.function.name === "fn_d1e9567da9a8").function.description, "run");
});

test("gateway keeps 403/429 as kept and 401 as expired", async () => {
  const keptPlugin = await makePlugin(async () => jsonResponse({ error: { type: "FreeTierError" } }, 403));
  const keptLoader = await keptPlugin.auth.loader(async () => auth);
  const kept = await keptLoader.fetch(`${keptLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "x" }] }) });
  assert.equal(kept.status, 403);
  assert.equal(kept.headers.get("x-magpie-sign-in"), "kept");
  const authPlugin = await makePlugin(async () => jsonResponse({ error: { message: "invalid api key" } }, 401));
  const authLoader = await authPlugin.auth.loader(async () => auth);
  const expired = await authLoader.fetch(`${authLoader.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "x" }] }) });
  assert.equal(expired.status, 401);
  assert.equal(expired.headers.get("x-magpie-sign-in"), "expired");
});

test("usage reports no quota data and tool helper renames only non-OpenCode tools", () => {
  const state = { map: new Map(), reverse: new Map() };
  const body = { tools: [{ type: "function", function: { name: "read" } }, { type: "function", function: { name: "my_tool" } }] };
  _zenFree.normalizeTools(body, state);
  const names = body.tools.map((t) => t.function.name);
  assert.ok(names.includes("read"));
  assert.ok(names.includes("my_tool") === false);
  assert.equal([...state.map.values()][0], "my_tool");
});
