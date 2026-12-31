// Local usage ledger for MegaSeek.
//
// MegaSeek only reports the daily allowance in x-quota-* response headers on
// chat responses (GET /v1/models carries none), so usage() cannot read the
// spend remotely. Every response the loader sees is recorded here, on disk
// under Magpie's config directory: the header snapshot plus that request's
// own usage.total_tokens when the body reports it.
//
// One entry per account, keyed by a hash of the API key (the key itself is
// never written here), rolled over by UTC day.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { BASE_DAILY_TOKENS, nextUtcMidnight, resetInstant } from "./quota.mjs";

export function ledgerPath(options = {}) {
  if (options.stateFile) return options.stateFile;
  if (process.env.MEGASEEK_USAGE_FILE) return process.env.MEGASEEK_USAGE_FILE;
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(config, "magpie", "megaseek-usage.json");
}

export function accountId(key) {
  return createHash("sha256").update(String(key)).digest("hex").slice(0, 16);
}

function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function readAll(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(path, data) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // A ledger that cannot be written must never break a chat request;
    // usage falls back to the in-process window.
  }
}

// Several magpie processes can share this file; a mkdir lock keeps one
// account's read-modify-write from dropping another's update. A stale lock
// older than 5s is reclaimed; bookkeeping never blocks a chat for long.
function withLock(path, fn) {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  const deadline = Date.now() + 500;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 5_000) {
          rmSync(lock, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) return fn();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Record one response. `headers` is the response's Headers (quota snapshot
 * when present), `totalTokens` this request's own usage when the body gave
 * one. Either may be missing; when both are missing nothing is recorded.
 */
export function recordResponse(path, key, headers, totalTokens, now = Date.now()) {
  if (!key || !path) return null;
  const get = (name) => (typeof headers?.get === "function" ? headers.get(name) : undefined);
  const usedBefore = num(get("x-quota-used"));
  const limit = num(get("x-quota-limit"));
  const total = num(totalTokens);
  if (usedBefore === null && total === null) return null;

  return withLock(path, () => recordLocked(path, key, usedBefore, limit, total, headers, now));
}

function recordLocked(path, key, usedBefore, limit, total, headers, now) {
  const all = readAll(path);
  const id = accountId(key);
  const day = utcDay(now);
  const prev = all[id]?.day === day ? all[id] : null;

  let used;
  if (usedBefore !== null) {
    // The header is exact but lags this request; add its own usage.
    used = usedBefore + (total ?? 0);
  } else {
    // No snapshot: count locally from whatever today already holds.
    used = (prev?.used ?? 0) + (total ?? 0);
  }
  // Concurrent requests may report snapshots out of order; today's spend
  // never goes backwards.
  if (prev && prev.used > used) used = prev.used;

  const get = (name) => (typeof headers?.get === "function" ? headers.get(name) : undefined);
  const resetRaw = get("x-quota-reset");
  const entry = {
    day,
    used,
    limit: limit ?? prev?.limit ?? BASE_DAILY_TOKENS,
    resetsAt: resetRaw
      ? resetInstant(resetRaw, now).toISOString()
      : (prev?.resetsAt ?? nextUtcMidnight(now).toISOString()),
    updatedAt: new Date(now).toISOString(),
  };
  all[id] = entry;
  // Yesterday's entries are dead weight; drop them on the way through.
  for (const [other, value] of Object.entries(all)) {
    if (value?.day !== day) delete all[other];
  }
  writeAll(path, all);
  return entry;
}

export function readEntry(path, key, now = Date.now()) {
  if (!key || !path) return null;
  const entry = readAll(path)[accountId(key)];
  if (!entry || entry.day !== utcDay(now)) return null;
  if (Date.parse(entry.resetsAt) <= now) return null;
  return entry;
}

/**
 * This request's own token usage from a response body, without holding the
 * response up: JSON bodies carry usage.total_tokens, streams carry it in a
 * final chunk. Reads a clone; resolves null when the body says nothing.
 */
export async function usageOfResponse(res) {
  try {
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("application/json")) {
      const body = await res.clone().json();
      return num(body?.usage?.total_tokens);
    }
    if (type.includes("text/event-stream")) {
      let total = null;
      let buffer = "";
      const decoder = new TextDecoder();
      const scan = (line) => {
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        try {
          const found = num(JSON.parse(payload)?.usage?.total_tokens);
          if (found !== null) total = found;
        } catch {
          /* a partial or non-JSON chunk */
        }
      };
      for await (const chunk of res.clone().body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf("\n")) >= 0) {
          scan(buffer.slice(0, at));
          buffer = buffer.slice(at + 1);
        }
      }
      scan(buffer);
      return total;
    }
  } catch {
    /* an unreadable body records nothing */
  }
  return null;
}
