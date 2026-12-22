// Reads Magpie/OpenCode plugin options at call time so provider switches edited
// in the host apply on the next hook call without rebuilding the plugin factory.

import { isObject } from "./util.mjs";

export function collectProviderOptions(input, explicitOptions, { providerId, optionKeys = [] } = {}) {
  const raw = {};
  if (!providerId) return raw;
  const magpie = input?.magpie;

  for (const source of [magpie?.options, magpie?.option]) {
    if (isObject(source)) Object.assign(raw, source);
  }

  // Newer Magpie: input.magpie.options(providerID) -> object.
  if (typeof magpie?.options === "function") {
    try {
      const all = magpie.options(providerId);
      if (isObject(all)) Object.assign(raw, all);
    } catch {
      // Host APIs vary between versions; fall through to other readers.
    }
  }

  // Newer Magpie: input.magpie.option(providerID, key) -> boolean switch.
  if (typeof magpie?.option === "function") {
    for (const key of optionKeys) {
      try {
        const value = magpie.option(providerId, key);
        if (typeof value === "boolean") raw[key] = value;
      } catch {
        // Ignore unsupported host shape.
      }
    }
    try {
      const all = magpie.option(providerId);
      if (isObject(all)) Object.assign(raw, all);
    } catch {
      // Ignore.
    }
  }

  // OpenCode / older Magpie: the plugin function's second argument.
  if (isObject(explicitOptions)) Object.assign(raw, explicitOptions);
  return raw;
}
