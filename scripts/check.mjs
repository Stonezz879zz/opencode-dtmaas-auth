// 全量检查：语法检查（index/opencode/opencode2/src 下全部 .mjs）+ 全部 node:test 测试。
// 避免在 Windows 上拼接过长的命令行导致 “命令运行太长”。
import { spawnSync } from "node:child_process";
import { readdirSync, statSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(root);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

const syntaxFiles = ["index.mjs", "opencode.mjs", "opencode2.mjs", ...walk("src")].sort();
for (const file of syntaxFiles) {
  const res = spawnSync(process.execPath, ["--check", relative(root, file)], { stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`syntax check failed: ${file}`);
    process.exit(res.status ?? 1);
  }
}
console.log(`syntax ok: ${syntaxFiles.length} files`);

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const thanks = (pkg.scripts?.test ?? "").match(/test\/[a-z0-9-]+\/[a-z0-9.-]+\.test\.mjs/g) ?? [];
const testFiles = [...new Set(thanks)];
const res = spawnSync(process.execPath, ["--test", ...testFiles], { stdio: "inherit" });
process.exit(res.status ?? 1);
