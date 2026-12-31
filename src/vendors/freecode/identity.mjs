// Machine identity for freecode.sh: per-account device fingerprint and
// installation id, derived from a per-account salt so every account keeps its
// own device (upstream rate-limits per device).

import { createHash, randomBytes } from "node:crypto";
import os from "node:os";

const IDENTITY_VERSION = 1;

export function sha256Base64Url(text) {
  return createHash("sha256").update(text).digest("base64url");
}

export function nodeArch() {
  if (process.arch === "x64") return "x64";
  if (process.arch === "ia32") return "ia32";
  if (process.arch === "arm64") return "arm64";
  return process.arch;
}

export function nodePlatform() {
  return process.platform === "win32" ? "win32" : process.platform;
}

export function deviceLabel(platform = nodePlatform()) {
  switch (platform) {
    case "win32": return "Free Code on Windows";
    case "darwin": return "Free Code on macOS";
    case "linux": return "Free Code on Linux";
    default: return "Free Code";
  }
}

export function hostTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function newSalt() {
  return randomBytes(16).toString("hex");
}

export function saltSuffix(salt) {
  return createHash("sha256").update(`freecode:device-salt-host:v1\0${salt}`).digest().subarray(0, 3).toString("hex");
}

export function deriveUUID(salt, kind, base) {
  const sum = createHash("sha256").update(`freecode:device-salt:v1\0${kind}\0${salt}\0${base}`).digest();
  const b = Buffer.from(sum.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function installIdForSalt(salt) {
  const sum = createHash("sha256").update(`freecode:install-id:v1\0${salt}`).digest("hex");
  return `h1_${sum}`;
}

function baseSnapshot() {
  const cpus = (() => {
    try {
      return os.cpus() || [];
    } catch {
      return [];
    }
  })();
  const macs = [];
  for (const list of Object.values(os.networkInterfaces() || {})) {
    for (const item of list || []) {
      if (item && item.mac && item.mac !== "00:00:00:00:00:00") macs.push(item.mac);
    }
  }
  macs.sort();
  const total = os.totalmem();
  const gib = total > 0 ? Math.max(1, Math.round(Math.log2(total / (1 << 30)))) : 1;
  const cpu = cpus[0]?.model || "";
  const manufacturer = /intel/i.test(cpu) ? "Intel" : /amd/i.test(cpu) ? "AMD" : /apple/i.test(cpu) ? "Apple Inc." : "";
  return {
    cpu: { brand: cpus[0]?.model || "", cores: cpus.length || 1, manufacturer, physicalCores: cpus.length || 1 },
    machineId: "",
    network: { interfaceCount: macs.length, macAddresses: macs.slice(0, 8) },
    os: { arch: nodeArch(), distro: os.type ? os.type() : "", hostname: os.hostname() || "", platform: nodePlatform() },
    runtime: {
      arch: nodeArch(),
      cpuCount: cpus.length || 1,
      memoryBucketGiB: 2 ** gib,
      nodeVersion: process.version || "v22.0.0",
      platform: nodePlatform(),
      shell: nodePlatform() === "win32" ? "cmd.exe" : "bash",
    },
    system: { manufacturer: "", model: "", serial: "", uuid: "" },
  };
}

function deriveSnapshot(base, salt) {
  const snapshot = { ...base, os: { ...base.os }, system: { ...base.system } };
  snapshot.machineId = deriveUUID(salt, "machine", "freecode");
  snapshot.system.uuid = deriveUUID(salt, "uuid", "freecode");
  snapshot.os.hostname = `${snapshot.os.hostname || "freecode"}-${saltSuffix(salt)}`;
  return snapshot;
}

function componentHash(kind, value) {
  if (!value || value === "{}") return "";
  return sha256Base64Url(`freecode:machine-component:v${IDENTITY_VERSION}:${kind}\0${value}`);
}

export function computeIdentity(snapshot) {
  let strong = 0;
  if (snapshot.machineId) strong += 1;
  if (snapshot.system.uuid) strong += 1;
  const quality = strong > 0 ? "strong" : snapshot.network.macAddresses.length > 0 ? "medium" : "weak";
  const components = {};
  const add = (kind, value) => {
    const hash = componentHash(kind, value);
    if (hash) components[kind] = hash;
  };
  add("os_machine", snapshot.machineId);
  add("hardware_uuid", snapshot.system.uuid);
  add("hostname", snapshot.os.hostname);
  const shape = componentHash(
    "system_shape",
    JSON.stringify({
      arch: snapshot.os.arch,
      cpu: snapshot.cpu,
      distro: snapshot.os.distro,
      manufacturer: snapshot.system.manufacturer,
      memoryBucketGiB: snapshot.runtime.memoryBucketGiB,
      model: snapshot.system.model,
      platform: snapshot.os.platform,
    }),
  );
  if (shape) components.system_shape = shape;
  const macs = [];
  for (const mac of snapshot.network.macAddresses.slice(0, 8)) {
    const hash = componentHash("mac", mac);
    if (hash) macs.push(hash);
  }
  if (macs.length) components.mac = macs;
  const fingerprint = sha256Base64Url(`freecode:machine-fingerprint:v${IDENTITY_VERSION}\0${JSON.stringify(snapshot)}`);
  return { version: IDENTITY_VERSION, fingerprint, quality, components };
}

export function encodeIdentity(identity) {
  return Buffer.from(
    JSON.stringify({ v: identity.version, f: identity.fingerprint, q: identity.quality, c: identity.components }),
  ).toString("base64url");
}

export function detectIdentity(salt = "") {
  const base = baseSnapshot();
  const derived = salt ? deriveSnapshot(base, salt) : base;
  return computeIdentity(derived);
}
