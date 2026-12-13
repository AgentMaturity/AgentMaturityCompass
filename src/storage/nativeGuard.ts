/**
 * Native module guard — self-heals the better-sqlite3 ABI mismatch.
 *
 * On machines with more than one Node (e.g. Homebrew Node alongside a version
 * manager), the Node that `npm` used to build better-sqlite3 can differ from the
 * Node that runs `amc` (via the `#!/usr/bin/env node` shebang). The native
 * binding then fails to load with NODE_MODULE_VERSION xxx. This guard is
 * imported FIRST by the CLI, before anything touches the database, and rebuilds
 * better-sqlite3 for the Node that is actually running amc (process.execPath) —
 * so the fix always targets the correct ABI, whatever npm used.
 *
 * Normal runs pay ~no cost (a marker beside the binding records the ABI it loaded under). Opt out with
 * AMC_NO_AUTO_REBUILD=1. Skipped in CI and for explicit guide/help requests.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";

const requireFromHere = createRequire(import.meta.url);

function isAbiMismatch(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("NODE_MODULE_VERSION") || message.includes("compiled against a different Node");
}

/**
 * Returns "ok" if better-sqlite3's native binding loads, "abi" on an ABI
 * mismatch, "other" otherwise. The check runs in a child Node: once this
 * process has dlopen()ed a binding built for another ABI, the stale library
 * stays mapped, so a rebuild cannot be picked up in-process and the process
 * can crash on exit when the rebuild rewrites the mapped file. better-sqlite3
 * loads the addon lazily, so the child opens an in-memory database.
 */
function probe(): "ok" | "abi" | "other" {
  let entry: string;
  try {
    entry = requireFromHere.resolve("better-sqlite3");
  } catch {
    return "other";
  }
  const script = `const D = require(${JSON.stringify(entry)}); new D(":memory:").close();`;
  const result = spawnSync(process.execPath, ["-e", script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], timeout: 60_000
  });
  if (result.status === 0) return "ok";
  return isAbiMismatch(result.stderr ?? "") ? "abi" : "other";
}

/** The built binding and a marker next to it naming the Node ABI it last loaded under, so normal runs skip the child probe. */
function bindingPath(): string {
  return join(dirname(requireFromHere.resolve("better-sqlite3/package.json")), "build", "Release", "better_sqlite3.node");
}

function bindingStamp(): string | null {
  try {
    const info = statSync(bindingPath());
    return `${process.versions.modules}:${info.size}:${Math.trunc(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

const stampPath = (): string => join(dirname(bindingPath()), ".amc-abi-ok");

function knownGood(): boolean {
  const stamp = bindingStamp();
  if (stamp === null) return false;
  try {
    return readFileSync(stampPath(), "utf8").trim() === stamp;
  } catch {
    return false;
  }
}

function rememberGood(): void {
  const stamp = bindingStamp();
  if (stamp === null) return;
  try {
    writeFileSync(stampPath(), `${stamp}\n`);
  } catch {
    /* read-only install: the child probe simply runs again next time */
  }
}

/**
 * The project whose node_modules holds better-sqlite3, where `npm rebuild` must run. For a global install
 * that is the AMC package; in the desktop launchers' `npm install --prefix` runtime npm hoists
 * better-sqlite3 above the AMC package, so it is the runtime folder.
 */
function sqliteProjectRoot(): string {
  return resolve(dirname(requireFromHere.resolve("better-sqlite3/package.json")), "..", "..");
}

function rebuildForCurrentNode(): void {
  // Put the running Node's own bin dir first so `npm` (and its prebuild-install
  // step) target THIS Node's ABI, not whatever Node npm normally uses.
  const nodeDir = dirname(process.execPath);
  const env = { ...process.env, PATH: `${nodeDir}${delimiter}${process.env.PATH ?? ""}` };
  const options = { cwd: sqliteProjectRoot(), env, stdio: "ignore" as const };
  // Windows starts npm.cmd only through a shell (CVE-2024-27980); one command string avoids Node's DEP0190.
  if (process.platform === "win32") execFileSync("npm rebuild better-sqlite3", { ...options, shell: true });
  else execFileSync("npm", ["rebuild", "better-sqlite3"], options);
}

/** Only command shapes whose handlers cannot open a database may skip repair.
 * Do not search for --help anywhere: it can be a required option's value on
 * a real run, for example agent-loop run --model --help.
 */
function isReadOnlyCliRequest(argv: readonly string[]): boolean {
  const args = [...argv];
  while (args.length > 0) {
    if (args[0] === "--no-color" || args[0] === "--json") args.shift();
    else if (args[0] === "--agent" && args.length > 1) args.splice(0, 2);
    else if (args[0]?.startsWith("--agent=")) args.shift();
    else break;
  }
  if (args.some(arg => arg === "--help" || arg === "-h") &&
      args.every(arg => ["--help", "-h", "--all", "--no-color"].includes(arg))) return true;
  if (args[0] === "help" && args.slice(1).every(arg => !arg.startsWith("-") || ["--all", "--no-color"].includes(arg))) return true;
  const helpPath = args.slice(0, -1).join(" ");
  if (["--help", "-h"].includes(args.at(-1) ?? "") &&
      ["agent-loop", "agent-loop run", "agent-loop chat", "agent-loop verify", "credentials", "credentials list", "credentials describe", "credentials set", "credentials unset"].includes(helpPath)) return true;
  // Schema inspection must not probe or repair SQLite before the boot-free config handler.
  if (args[0] === "config" && args[1] === "validate") {
    let schema = false;
    for (let index = 2; index < args.length; index++) {
      const arg = args[index]!;
      if (["--json", "--no-color"].includes(arg)) continue;
      if (arg === "--schema") {
        schema = true;
        if (args[index + 1] && !args[index + 1]!.startsWith("-")) index++;
      } else if (arg.startsWith("--schema=")) schema = true;
      else return false;
    }
    return schema;
  }
  if (args[0] === "imports" && args[1] === "verify-profile") {
    let positional = 0;
    const values = ["--authorities", "--original", "--expected-digest"];
    for (let index = 2; index < args.length; index++) {
      const arg = args[index]!;
      if (["--json", "--no-color", "--help", "-h"].includes(arg)) continue;
      if (values.includes(arg)) { if (++index >= args.length) return false; continue; }
      if (values.some(option => arg.startsWith(`${option}=`))) continue;
      if (arg.startsWith("-") || ++positional > 1) return false;
    }
    return true;
  }
  if (args[0] !== "agent-loop" || args[1] !== "guide") return false;
  const valueOptions = ["--provider", "--model", "--credential", "--credentials-home", "--credentials-file", "--agent"];
  for (let index = 2; index < args.length; index++) {
    const arg = args[index]!;
    if (["--json", "--no-color", "--help", "-h"].includes(arg)) continue;
    if (valueOptions.includes(arg)) {
      if (++index >= args.length) return false;
      continue;
    }
    if (valueOptions.some(option => arg.startsWith(`${option}=`))) continue;
    return false;
  }
  return true;
}

/**
 * The provider hook forwarder must reach its own fail-closed deny within the hook timeout. An
 * unbounded rebuild or process.exit(1) here would run before that and let Claude Code run the
 * tool, so a native load failure is left to surface inside the forwarder, which denies it.
 */
function isHookForward(argv: readonly string[]): boolean {
  return argv[0] === "connect" && argv[1] === "hooks" && argv[2] === "forward";
}

function guard(): void {
  if (isReadOnlyCliRequest(process.argv.slice(2)) || isHookForward(process.argv.slice(2))) return;
  if (process.env.AMC_NO_AUTO_REBUILD === "1" || process.env.CI || process.env.CONTINUOUS_INTEGRATION) {
    return;
  }
  if (knownGood()) return;
  const first = probe();
  if (first === "ok") rememberGood();
  if (first !== "abi") {
    return; // loads fine (or a non-ABI error the real import will surface clearly)
  }

  process.stderr.write(`AMC: adapting the database engine to Node ${process.version} (one-time, ~10s)…\n`);
  try {
    rebuildForCurrentNode();
  } catch {
    /* fall through to the guidance below */
  }

  if (probe() === "ok") {
    rememberGood();
    process.stderr.write("AMC: database engine ready.\n");
    return;
  }

  process.stderr.write(
    [
      "",
      `AMC could not load its database engine under Node ${process.version}.`,
      "This happens when amc runs under a different Node than the one it was built with.",
      "Fix it with either:",
      `  1) cd "${sqliteProjectRoot()}" && npm rebuild better-sqlite3`,
      "  2) reinstall AMC with this Node active, the way you installed it (the desktop app reinstalls after you delete its runtime folder)",
      "",
    ].join("\n") + "\n",
  );
  process.exit(1);
}

guard();
