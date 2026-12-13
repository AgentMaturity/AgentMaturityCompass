/**
 * `amc pack test` runs the pack's own code, so it runs it the way eval suite graders run a suite's command (T-098): in a
 * child process started through the sandbox seam, in a fresh folder holding a copy of the pack, with the grader policy
 * (writes only to that folder, network denied, the operator's credential folders and the workspace's `.amc`
 * unreadable). The child's environment is the runner's short allow list, never the CLI's. Where no backend can enforce
 * the policy the test is refused with nothing run, unless the operator passed `--unsafe-unconfined-pack`.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import chalk from "chalk";
import { runGrader, secretReadDeny } from "../eval/suiteGraders.js";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import { shellSecretPaths } from "../sandbox/shellSecretPaths.js";
import type { SandboxOutcome, SandboxPolicy } from "../sandbox/sandboxTypes.js";
import { isWithin } from "../utils/pathSafety.js";

const PACK_TEST_TIMEOUT_MS = 120_000;
const MAX_RESULT_BYTES = 1024 * 1024;
/** Terminal controls other than tab and newline: a pack could otherwise fake or hide AMC's own lines when its text is printed. */
const TERMINAL_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const printable = (text: string): string => text.replace(TERMINAL_CONTROLS, "");

/**
 * Copied into the run folder and run by the child, never evaluated in AMC. The result goes to a file because a pack may
 * print to stdout; the file is the pack's own report and is read back as untrusted data.
 */
const PACK_TEST_BOOTSTRAP = String.raw`
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [entry, contextJson, resultPath] = process.argv.slice(2);
const report = (value) => writeFileSync(resultPath, JSON.stringify(value));
try {
  const loaded = await import(pathToFileURL(entry).href);
  const pack = loaded.default ?? loaded;
  if (typeof pack.execute !== "function") {
    report({ ok: false, error: "Pack must export an execute(context) function." });
    process.exitCode = 1;
  } else {
    report({ ok: true, result: await pack.execute(JSON.parse(contextJson)) });
  }
} catch (error) {
  report({ ok: false, error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
}
`;

export interface PackTestInput {
  readonly packDir: string;
  readonly entryPath: string;
  readonly agentId: string;
  readonly workspace: string;
  /** Only from the command line (`--unsafe-unconfined-pack`); never a pack or workspace setting. */
  readonly allowUnconfined: boolean;
  readonly runner?: SandboxRunner;
}

export type PackTestOutcome =
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "ran"; readonly confined: boolean; readonly backend: string; readonly result: unknown; readonly error?: string; readonly output: string };

function readResult(path: string): { ok: true; result: unknown } | { ok: false; error: string } {
  if (!existsSync(path)) return { ok: false, error: "the pack reported no result" };
  const info = lstatSync(path);
  // The pack controls the run folder; a link here could point the CLI at a file the pack itself could not read.
  if (!info.isFile()) return { ok: false, error: "the pack's result is not a plain file" };
  if (info.size > MAX_RESULT_BYTES) return { ok: false, error: `the pack's result is larger than ${MAX_RESULT_BYTES} bytes` };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { ok?: unknown; result?: unknown; error?: unknown };
    if (parsed.ok === true) return { ok: true, result: parsed.result };
    return { ok: false, error: typeof parsed.error === "string" ? parsed.error : "the pack failed" };
  } catch {
    return { ok: false, error: "the pack's result is not valid JSON" };
  }
}

/** Skips what the copy must not carry: the workspace's `.amc`, `.env`-style files, and anything inside AMC's secret paths. */
function copyable(input: PackTestInput): (source: string) => boolean {
  const pack = realOrSelf(input.packDir);
  // A store that holds the pack folder itself (a pack installed under .amc/packs) is not copied beyond the pack's own files.
  const denied = [...shellSecretPaths(), ...secretReadDeny(input.workspace)].map(realOrSelf).filter((path) => !isWithin(path, pack));
  return (source) => {
    const name = basename(source);
    if (name === ".amc" || name === ".envrc" || /^\.env(\..+)?$/.test(name)) return false;
    const real = realOrSelf(source);
    return !denied.some((path) => isWithin(path, real));
  };
}

function realOrSelf(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

function refusal(outcome: SandboxOutcome): PackTestOutcome {
  const reason = outcome.failure!.reason.replace(/[;.]?\s*nothing was run\.?$/i, "");
  return { kind: "refused", message: `AMC cannot confine pack code here: ${reason}. Nothing was run. Pass --unsafe-unconfined-pack to run it without confinement, with your full user rights and network access.` };
}

export async function runPackTest(input: PackTestInput): Promise<PackTestOutcome> {
  const runDir = mkdtempSync(join(realpathSync(tmpdir()), "amc-pack-test-"));
  try {
    const policy: SandboxPolicy = {
      writableRoots: [runDir], timeoutMs: PACK_TEST_TIMEOUT_MS, network: "deny", maxProcesses: 64, readDeny: secretReadDeny(input.workspace)
    };
    const runner = input.runner ?? new SandboxRunner({ allowUnconfined: input.allowUnconfined });
    // With no backend, or Seatbelt (which cannot keep a folder unreadable), the runner refuses this policy and launches
    // nothing; ask it before copying the pack, so a refusal is never replaced by a copy error or preceded by a wasted copy.
    const selected = runner.select();
    if (!input.allowUnconfined && (selected === null || selected.kind === "seatbelt")) {
      const preflight = await runner.run([process.execPath, "-e", ""], runDir, policy);
      if (preflight.failure?.kind === "unavailable") return refusal(preflight);
    }
    const stagedPack = join(runDir, "pack");
    // A pack folder can be the workspace itself; its .amc, .env files and any AMC credential store must not travel into the readable copy.
    cpSync(input.packDir, stagedPack, { recursive: true, filter: copyable(input) });
    writeFileSync(join(runDir, "bootstrap.mjs"), PACK_TEST_BOOTSTRAP, { mode: 0o400 });
    // Bubblewrap mounts only the run folder and system runtime paths, so a Node installed under the home folder is copied in.
    let node = process.execPath;
    if (selected?.kind === "bwrap") {
      node = join(runDir, "node");
      copyFileSync(realpathSync(process.execPath), node);
      chmodSync(node, 0o500);
    }
    const resultPath = join(runDir, "result.json");
    const context = JSON.stringify({ agentId: input.agentId, workspace: input.workspace, mode: "sandbox" });
    const command = [node, join(runDir, "bootstrap.mjs"), join(stagedPack, relative(input.packDir, input.entryPath)), context, resultPath];
    const { outcome, unconfinedByOptIn } = await runGrader(command, runDir, policy, { allowUnconfined: input.allowUnconfined, runner });
    if (outcome.failure?.kind === "unavailable" && !unconfinedByOptIn) return refusal(outcome);
    const output = printable(`${outcome.stdout}${outcome.stderr}`).trim();
    const base = { kind: "ran", confined: outcome.confined, backend: outcome.backend, output } as const;
    // The backend may fail before or after it started the pack; its own reason says which, so the run fails without claiming either.
    if (outcome.failure !== null && !unconfinedByOptIn) return { ...base, confined: false, result: null, error: `the sandbox backend failed: ${outcome.failure.reason}` };
    if (outcome.timedOut) return { ...base, result: null, error: `the pack did not finish within ${PACK_TEST_TIMEOUT_MS / 1000} seconds` };
    const read = readResult(resultPath);
    return read.ok ? { ...base, result: read.result } : { ...base, result: null, error: printable(read.error) };
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}

/** The one line that says how the pack ran. "Sandbox mode" is said only when a backend confined it. */
export function packTestModeLine(outcome: Extract<PackTestOutcome, { kind: "ran" }>): string {
  return outcome.confined
    ? `Sandbox mode: the pack ran confined (${outcome.backend}): no network, writes only to a scratch folder, AMC's secret folders unreadable. No artifacts signed or persisted.`
    : "The pack was not confined (--unsafe-unconfined-pack): it had your full user rights and network access; only its environment was limited. No artifacts signed or persisted.";
}

/** `--json` output: AMC's own confinement fields beside the pack's result, where the pack cannot set them. */
export function packTestJson(outcome: Extract<PackTestOutcome, { kind: "ran" }>): string {
  return JSON.stringify({ confined: outcome.confined, backend: outcome.backend, result: outcome.result }, null, 2);
}

/** Prints a refusal or a failed run for `amc pack test` and says whether there was one. */
export function printPackTestProblem(outcome: PackTestOutcome): boolean {
  if (outcome.kind === "refused") {
    console.error(chalk.red(outcome.message));
    return true;
  }
  if (outcome.error === undefined) return false;
  if (outcome.output) console.error(chalk.gray(outcome.output));
  console.error(chalk.red(`Pack execution failed: ${outcome.error}`));
  console.log(chalk.gray("  See: docs/ASSURANCE_LAB.md for pack structure"));
  return true;
}
