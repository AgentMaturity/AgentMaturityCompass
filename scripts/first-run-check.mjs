#!/usr/bin/env node
/** Run only the documented, allowlisted developer-build quickstart. Never execute Markdown as shell. */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { installPackedConsumer, isolatedInstallEnvironment } from "./packed-install-check.mjs";
import { verifyPackedRun } from "./packed-evidence-verification.mjs";

const read = path => readFileSync(path, "utf8");
const start = read("docs/START_HERE.md");
const steps = start.match(/<!-- first-run:begin -->\n```sh\n([^]*?)\n```\n<!-- first-run:end -->/)?.[1].split("\n") ?? [];
const next = command => {
  if (steps.shift() !== command) throw Error("Start page and first-run check disagree on " + command);
};
for (const name of ["GETTING_STARTED", "QUICKSTART", "FIRST_FIVE_MINUTES", "SOLO_DEV_QUICKSTART"]) {
  if (!read("docs/" + name + ".md").split("\n").slice(0, 5).join("\n").includes("(START_HERE.md#first-recorded-action)")) {
    throw Error(name + " must direct new users to the same first run");
  }
}
const root = mkdtempSync(join(tmpdir(), "amc-first-run-"));
const home = join(root, "home"), consumer = join(root, "install"), workspace = join(root, "workspace");
for (const dir of [home, consumer, workspace]) mkdirSync(dir);
const env = isolatedInstallEnvironment({ PATH: process.env.PATH, ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) }, home);
env.AMC_VAULT_PASSPHRASE = randomUUID();
writeFileSync(env.npm_config_userconfig, "");
writeFileSync(env.npm_config_globalconfig, "");
const pkg = JSON.parse(read("package.json"));
const archive = process.argv[2] ? resolve(process.argv[2]) : join(root, JSON.parse(execFileSync("npm",
  ["pack", "--ignore-scripts", "--offline", "--json", "--pack-destination", root], { encoding: "utf8", maxBuffer: 8_000_000 }))[0].filename);
next('npm install --prefix "$AMC_INSTALL" --no-audit --no-fund --omit=dev "$AMC_ARCHIVE"');
if (!installPackedConsumer(archive, consumer, env, pkg.name)) throw Error("Installation failed");
next('export PATH="$AMC_INSTALL/node_modules/.bin:$PATH"');
const bin = join(consumer, "node_modules", ".bin", "amc");
const invoke = args => execFileSync(bin, args, { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 90_000 });
const init = ["init", "--minimal"];
next("amc " + init.join(" "));
invoke(init);
next("amc firewall enable");
invoke(["firewall", "enable"]);
const fingerprint = 'require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(".amc/keys/monitor_ed25519.pub")).digest("hex")';
next(`pin=$(node -p '${fingerprint}')`);
const pin = execFileSync("node", ["-p", fingerprint], { cwd: workspace, env, encoding: "utf8" }).trim();
if (!/^[a-f0-9]{64}$/.test(pin)) throw Error("Monitor fingerprint missing");
next('amc agent-loop run "Check recording" --provider stub --tools echo --max-steps 2 --max-tokens 512 --json > "$AMC_INSTALL/run.json"');
const raw = invoke(["agent-loop", "run", "Check recording", "--provider", "stub", "--tools", "echo", "--max-steps", "2", "--max-tokens", "512", "--json"]);
writeFileSync(join(consumer,"run.json"), raw, {mode: 0o600});
next("session=$(node -p 'require(process.argv[1]).sessionId' \"$AMC_INSTALL/run.json\")");
const summary = JSON.parse(raw);
const session = execFileSync("node", ["-p", "require(process.argv[1]).sessionId", join(consumer, "run.json")],
  { cwd: workspace, env, encoding: "utf8" }).trim();
if (session !== summary.sessionId) throw Error("Could not select recorded session");
const ok = verifyPackedRun({ summary, expectMonitor: pin, runCommand: (_label, args) => {
  const documented = args.map(arg => arg === summary.sessionId ? '"$session"' : arg === pin ? '"$pin"' : arg);
  next("amc " + documented.join(" "));
  return { ok: true, stdout: invoke(args) };
}});
if (!ok || steps.length) throw Error("Expected a complete tool turn and verified, reconstructed requests");
console.log(JSON.stringify({ version: pkg.version, archiveSha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
  sessionId: summary.sessionId, monitor: pin, toolCalls: summary.toolCalls, requests: summary.requests, provider: "stub", verified: true, workspace }));
