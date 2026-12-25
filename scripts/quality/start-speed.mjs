#!/usr/bin/env node
/**
 * How long the commands take that people type most, from the start of the program to its end.
 *   node scripts/quality/start-speed.mjs [-n 7] [start file …]
 * Give two start files (an installed AMC and dist/cli.js of a build) to compare them in the same minute. Each command runs
 * in an empty folder with an empty home folder, the best of n runs counts, and "work" is processor time, which a busy
 * computer changes less than the clock.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const COMMANDS = ["--version", "help", "help run", "chat --help", "ask --help", "settings list", "sessions list", "models list", "rules", "status", "doctor"];
const args = process.argv.slice(2), n = args[0] === "-n" ? Number(args.splice(0, 2)[1]) : 7;
if (!Number.isInteger(n) || n < 1) throw new Error("-n takes a whole number from 1 on.");
const entries = (args.length > 0 ? args : ["dist/amc.js"]).map(entry => resolve(entry));
const folder = mkdtempSync(join(tmpdir(), "amc-start-speed-"));
const env = { PATH: process.env.PATH, HOME: folder, USERPROFILE: folder, SystemRoot: process.env.SystemRoot, AMC_NO_AUTO_REBUILD: "1", AMC_VAULT_REMEMBER: "0", NO_COLOR: "1" };
// The system's own `time` tells the processor time of one program. Windows has none, so only the clock counts there.
const timed = process.platform !== "win32";

function best(entry, words) {
  let clock = Infinity, work = Infinity;
  for (let i = 0; i < n; i++) {
    const command = [process.execPath, entry, ...words], started = performance.now();
    const run = spawnSync(timed ? "/usr/bin/time" : command[0], timed ? ["-p", ...command] : command.slice(1), { cwd: folder, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (run.error) throw run.error;
    if (run.stderr.includes("unknown command")) throw new Error(`amc ${words.join(" ")} does not exist in ${entry}.`);
    clock = Math.min(clock, performance.now() - started);
    const spent = [...run.stderr.matchAll(/^(?:user|sys) +([\d.]+)$/gm)].slice(-2).reduce((sum, found) => sum + Number(found[1]), 0);
    if (timed) work = Math.min(work, spent * 1000);
  }
  return `${String(Math.round(clock)).padStart(5)} ms${timed ? `, work ${String(Math.round(work)).padStart(5)} ms` : ""}`;
}

try {
  for (const entry of entries) console.log(`${entries.indexOf(entry) + 1}: ${entry}`);
  for (const command of COMMANDS) console.log(`amc ${command}`.padEnd(20), entries.map((entry, at) => `${at + 1}: ${best(entry, command.split(" "))}`).join("   |   "));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
