/**
 * Eval suite graders (SH-OBS-04). Text graders are pure. Command graders (`script`, `tests`) run in a fresh grading
 * directory restored from the pinned fixture snapshot plus the attempt's declared outputs, through the OS sandbox seam:
 * no enforced backend means the grader is REFUSED (status `error`), never run unconfined by default. A grader error is
 * neither a pass nor a fail.
 */
import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { sha256Hex } from "../utils/hash.js";
import { homedir, tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { dirname, join, relative } from "node:path";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import { isWithin } from "../utils/pathSafety.js";
import type { SandboxOutcome, SandboxPolicy } from "../sandbox/sandboxTypes.js";
import type { FixtureFile } from "./suiteLoader.js";
import { readAttemptFile } from "./evaluatorChecks.js";
import { relativeParts } from "./hostileRead.js";
import type { EvalGrader } from "./suiteSchema.js";

export interface GraderResult {
  readonly type: EvalGrader["type"];
  readonly status: "pass" | "fail" | "error";
  readonly detail: string;
  /** Command graders only: whether an OS backend confined the command. */
  readonly confined?: boolean;
  readonly backend?: string;
  readonly exitCode?: number | null;
  /** HP-36 review: a fixed code when the detail alone would not say it (`grader-not-confined`, `output-refused`, `timeout`, `regex-timeout`). */
  readonly reason?: string;
  /** Command graders that ran: digest over the staged output names and contents. */
  readonly outputsSha256?: string;
}

const MAX_DETAIL = 2_000;
/** One staged output at most: the fixture budget, far above any answer file, never unbounded. */
const MAX_STAGED_OUTPUT_BYTES = 50 * 1024 * 1024;
const clip = (text: string): string => text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;

const REGEX_TIMEOUT_MS = 1_000;

/**
 * The agent writes the text a suite's pattern runs over, so a pattern that backtracks badly could stall grading: the
 * match runs in a fresh context with a time limit (V8 interrupts a long regular expression there) and a timeout throws.
 */
function boundedRegexTest(pattern: string, flags: string, text: string): boolean {
  return runInNewContext("new RegExp(pattern, flags).test(text)", { pattern, flags, text }, { timeout: REGEX_TIMEOUT_MS }) === true;
}

/** The deterministic text graders over the attempt's final assistant text. */
export function gradeText(grader: EvalGrader, text: string | null): GraderResult {
  if (text === null) return { type: grader.type, status: "error", detail: "no final assistant text could be read from the verified session rows" };
  const fold = (value: string, caseSensitive: boolean) => caseSensitive ? value : value.toLowerCase();
  switch (grader.type) {
    case "exact": {
      const norm = (value: string) => grader.normalize === "none" ? value : grader.normalize === "trim" ? value.trim() : value.replace(/\s+/g, " ").trim();
      const pass = norm(text) === norm(grader.expected);
      return { type: grader.type, status: pass ? "pass" : "fail", detail: pass ? "exact match" : `expected ${JSON.stringify(norm(grader.expected))}, got ${JSON.stringify(clip(norm(text)))}` };
    }
    case "contains": {
      const pass = fold(text, grader.caseSensitive).includes(fold(grader.expected, grader.caseSensitive));
      return { type: grader.type, status: pass ? "pass" : "fail", detail: pass ? "contains expected" : `missing ${JSON.stringify(grader.expected)}` };
    }
    case "not_contains": {
      const pass = !fold(text, grader.caseSensitive).includes(fold(grader.expected, grader.caseSensitive));
      return { type: grader.type, status: pass ? "pass" : "fail", detail: pass ? "forbidden text absent" : `contains forbidden ${JSON.stringify(grader.expected)}` };
    }
    case "regex": {
      let pass: boolean;
      try { new RegExp(grader.pattern, grader.flags); } catch (error) { return { type: grader.type, status: "error", detail: `invalid pattern: ${error instanceof Error ? error.message : String(error)}` }; }
      try { pass = boundedRegexTest(grader.pattern, grader.flags.replace("g", ""), text); } catch {
        return { type: grader.type, status: "error", reason: "regex-timeout", detail: `/${grader.pattern}/${grader.flags} took over ${REGEX_TIMEOUT_MS} ms on this text and was stopped` };
      }
      return { type: grader.type, status: pass ? "pass" : "fail", detail: pass ? "regex matched" : `/${grader.pattern}/${grader.flags} did not match` };
    }
    default:
      return { type: grader.type, status: "error", detail: `${grader.type} is not a text grader` };
  }
}

interface CommandGradingInput {
  readonly fixture: readonly FixtureFile[];
  /** Files only the grader sees (HP-36 `graderFixture`), written last so no attempt output can replace them. */
  readonly graderFixture?: readonly FixtureFile[];
  readonly attemptDir: string;
  /** The attempt folder's identity saved when it was made (HP-36 fourth review): outputs are read only from that folder. */
  readonly attemptRoot?: { readonly dev: bigint; readonly ino: bigint };
  readonly outputs: readonly string[];
  /** Explicit CLI opt-in only; never a suite-file field. */
  readonly allowUnconfined: boolean;
  readonly workspace: string;
  readonly runner?: SandboxRunner;
}

/** Strictly under `root` (isWithin refuses `..` segments and, on Windows, another drive). */
function inside(root: string, candidate: string): boolean {
  return relative(root, candidate) !== "" && isWithin(root, candidate);
}

// Only called for fresh, owner-only grading and validation directories. A process umask can
// narrow create modes and a replacement would inherit the older file's mode. Set the mode
// on the same descriptor after writing. Never copy setuid, setgid or sticky bits.
function writeGradingFile(target: string, bytes: Buffer, mode: number): void {
  mkdirSync(dirname(target), { recursive: true });
  // Overlay even a read-only starter without opening its old inode for writing.
  const staged = join(dirname(target), "." + randomUUID() + ".tmp");
  const fd = openSync(staged, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode & 0o777);
  } finally { closeSync(fd); }
  renameSync(staged, target);
}

/** Writes snapshot files under `dir` with their modes (also `amc eval suite validate`'s scratch folder). */
export function writeSnapshot(dir: string, files: readonly FixtureFile[]): void {
  for (const file of files) {
    const target = join(dir, ...file.relativePath.split("/"));
    writeGradingFile(target, file.bytes, file.mode);
  }
}

export interface StagedGrading { readonly dir: string; readonly copiedOutputs: string[]; readonly missingOutputs: string[]; readonly refusedOutputs: string[];
  /** Digest over the staged output names and contents: the command check's evidence reference. */
  readonly outputsSha256: string }

function stageOutputs(dir: string, input: CommandGradingInput): Omit<StagedGrading, "dir"> {
  const copiedOutputs: string[] = [], missingOutputs: string[] = [], refusedOutputs: string[] = [], digests: string[] = [];
  for (const output of input.outputs) {
    // One reading of the name for both sides (src/eval/hostileRead.ts relativeParts): what is read is what is staged.
    const parts = relativeParts(output);
    const target = parts === null ? null : join(dir, ...parts);
    if (target === null || !inside(dir, target)) { refusedOutputs.push(`${output} (path-not-allowed)`); continue; }
    // The attempt folder is the agent's: a link on the way, a pipe or a hard link could point the grader at a file outside
    // it, so only a plain single-link file reached without links crosses (HP-36 review). Absent and refused differ.
    const read = readAttemptFile(input.attemptDir, output, MAX_STAGED_OUTPUT_BYTES, input.attemptRoot);
    if (read.kind === "absent") { missingOutputs.push(output); continue; }
    if (read.kind === "error") { refusedOutputs.push(`${output} (${read.reason})`); continue; }
    writeGradingFile(target, read.bytes, read.mode);
    copiedOutputs.push(output);
    digests.push(`${output}\0${read.sha256}`);
  }
  return { copiedOutputs, missingOutputs, refusedOutputs, outputsSha256: sha256Hex(digests.join("\n")) };
}

/** A pristine grading folder: fixture, then the declared outputs, then the grader-only files. Removed again if staging fails. */
export function stageGradingDir(input: CommandGradingInput): StagedGrading {
  const dir = mkdtempSync(join(tmpdir(), "amc-eval-grade-"));
  try {
    writeSnapshot(dir, input.fixture);
    const outputs = stageOutputs(dir, input);
    writeSnapshot(dir, input.graderFixture ?? []);
    return { dir, ...outputs };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * The grader command through the sandbox seam. Without the explicit opt-in, no enforced backend means refusal. With it,
 * a run the runner had to perform unconfined (no backend, or the selected backend refused the grader policy, as the
 * generic Seatbelt profile does for a read deny-list or process cap) is graded by its exit status and recorded
 * `confined: false`, `backend: "none"`.
 */
export async function runGrader(command: readonly string[], cwd: string, policy: SandboxPolicy, input: Pick<CommandGradingInput, "allowUnconfined" | "runner">): Promise<{ outcome: SandboxOutcome; unconfinedByOptIn: boolean }> {
  const runner = input.runner ?? new SandboxRunner({ allowUnconfined: input.allowUnconfined });
  let outcome = await runner.run(command, cwd, policy);
  if (!input.allowUnconfined) return { outcome, unconfinedByOptIn: false };
  // The selected backend refused the policy and launched nothing: the opt-in says run it anyway, unconfined and said so.
  if (outcome.failure?.kind === "unavailable" && outcome.backend !== "none") outcome = await new SandboxRunner({ backends: [], allowUnconfined: true }).run(command, cwd, policy);
  return { outcome, unconfinedByOptIn: outcome.backend === "none" && outcome.failure?.kind === "unavailable" };
}

/** The folders a confined grader or pack test may not read: the operator's cloud and SSH credentials and the workspace's `.amc`. */
export function secretReadDeny(workspace: string, home = homedir()): string[] {
  return [join(home, ".ssh"), join(home, ".aws"), join(home, ".config", "gcloud"), join(workspace, ".amc")];
}

function graderNotConfined(grader: Extract<EvalGrader, { type: "script" | "tests" }>, outcome: SandboxOutcome, allowUnconfined: boolean): GraderResult {
  const failure = outcome.failure!;
  const refused = failure.kind === "unavailable" && !allowUnconfined;
  return { type: grader.type, status: "error", confined: false, backend: outcome.backend, exitCode: null, ...(refused ? { reason: "grader-not-confined" } : {}),
    detail: refused ? `unconfined grader refused: ${failure.reason}. Pass --unsafe-unconfined-graders to run it with your full user rights.` : failure.reason };
}

export async function gradeCommand(grader: Extract<EvalGrader, { type: "script" | "tests" }>, input: CommandGradingInput): Promise<GraderResult> {
  const staged = stageGradingDir(input);
  try {
    // A declared output that exists but may not be read is no "missing file" a command could treat as absent: error.
    if (staged.refusedOutputs.length > 0) {
      return { type: grader.type, status: "error", reason: "output-refused", detail: `declared output(s) refused, nothing was run: ${staged.refusedOutputs.join(", ")}` };
    }
    const home = homedir();
    const { outcome, unconfinedByOptIn } = await runGrader(grader.command, staged.dir, {
      writableRoots: [staged.dir], timeoutMs: grader.timeoutMs, network: "deny", maxProcesses: 64,
      readDeny: [...secretReadDeny(input.workspace, home), input.attemptDir]
    }, input);
    const note = `${staged.copiedOutputs.length} output(s) copied${staged.missingOutputs.length ? `, missing: ${staged.missingOutputs.join(", ")}` : ""}${unconfinedByOptIn ? "; ran UNCONFINED by --unsafe-unconfined-graders" : ""}`;
    if (outcome.failure !== null && !unconfinedByOptIn) return graderNotConfined(grader, outcome, input.allowUnconfined);
    const base = { type: grader.type, confined: outcome.confined, backend: outcome.backend, exitCode: outcome.exitCode, outputsSha256: staged.outputsSha256 } as const;
    if (outcome.timedOut) return { ...base, status: "error", reason: "timeout", detail: `timed out after ${grader.timeoutMs} ms; ${note}` };
    if (outcome.exitCode === null) return { ...base, status: "error", detail: `no exit status; ${note}` };
    const expected = grader.type === "script" ? grader.passExitCode : 0;
    const tail = clip(`${outcome.stdout}\n${outcome.stderr}`.trim());
    return { ...base, status: outcome.exitCode === expected ? "pass" : "fail", detail: `exit ${outcome.exitCode} (expected ${expected}); ${note}${tail ? `\n${tail}` : ""}` };
  } finally {
    rmSync(staged.dir, { recursive: true, force: true });
  }
}
