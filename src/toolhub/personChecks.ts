/**
 * "Run my checks" for the page Changes, `/checks` and `amc session checks`: the signed checks of the folder
 * (`tools.afterEdits.checks` in .amc/tools.yaml), started by a person. Each one goes through the fence under the rules of
 * the AI's own shell, and never reaches the network. AMC signs a row before a check starts and one with its result. The
 * rows name the person, the check, the result and digests of the command, of the files and of what the check printed.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { resolveVerifyOnStop } from "../agent/verifyOnStop.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { managedFloorDenial } from "../managed/managedFloor.js";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { bwrapBackend } from "../sandbox/bwrapBackend.js";
import { nativeShellSandboxPolicy } from "../sandbox/nativeSandboxPolicy.js";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import type { SandboxBackend, SandboxPolicy } from "../sandbox/sandboxTypes.js";
import { seatbeltNativeShell } from "../sandbox/seatbeltNativeShell.js";
import { rewindActor, type SignedInOwner } from "../session/sessionRewindApply.js";
import { sessionChanges } from "../session/sessionRewindChanges.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { fileExpectation } from "../tools/builtin/fileAcceptance.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { commandVerdict, findToolDefinition, loadVerifiedToolsConfigSnapshot } from "./toolhubValidators.js";

/** Its words are for the person. Nothing was started when it is thrown. */
export class CheckRefused extends Error {
  constructor(readonly code: "CHANGED" | "NOT_SIGNED" | "NO_SHELL" | "NOT_ALLOWED" | "NO_FENCE", message: string) { super(message); this.name = "CheckRefused"; }
}

/** The order in which checks run. When one fails, the ones of a later stage are left out, as after an answer. */
const STAGES = ["static", "runtime", "system"] as const;
const MOST_SHOWN = 20_000, MOST_READ = 4 * 1024 * 1024;

export interface PersonCheck { readonly id: string; readonly title: string; readonly command: string; readonly stage: number; readonly seconds: number }
export interface PersonChecks {
  readonly checks: readonly PersonCheck[];
  /** The signed rules that hold these checks. The yes names them. */
  readonly rules: string;
  /** Why none of them can start here, in words for the person. */
  readonly problem: string | null;
}

const NO_SHELL = "Checks are commands, and the rules of this folder allow none. An owner can allow them: add bash to .amc/tools.yaml, as docs/TOOLHUB.md shows, and type: amc tools sign";
const NOT_SIGNED = "The rules of this folder were changed and nobody signed them, so AMC starts no checks here. Look at .amc/tools.yaml. If it is right, sign it in a terminal: amc tools sign";
const ELSEWHERE = "The rules of this folder send commands to another computer. AMC does not do that from here. Ask the AI to run the checks.";

/** What the signed rules say now. The rules are the only place where AMC takes a command from. */
export function personChecks(workspace: string): PersonChecks {
  const { setting, plan } = resolveVerifyOnStop(workspace, false, undefined), { config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (setting === "config-unverified" || config === null) return { checks: [], rules: "", problem: NOT_SIGNED };
  const shell = findToolDefinition(config, "bash");
  return { checks: (plan?.checks ?? []).map(({ id, title, command, timeoutMs, layer }) => ({ id, title, command, stage: STAGES.indexOf(layer ?? "runtime"), seconds: Math.ceil(timeoutMs / 1_000) })),
    rules: plan?.configSha256 ?? "", problem: shell === null ? NO_SHELL : shell.nativeSandbox?.remote === undefined ? null : ELSEWHERE };
}

export interface CheckResult {
  readonly id: string;
  /** passed, failed, slow (AMC stopped it), stopped (by the person), or not run at all. */
  readonly result: "passed" | "failed" | "slow" | "stopped" | "not-run";
  readonly exitCode: number | null;
  /** The end of what it printed, without keys. */
  readonly text: string;
  readonly cut: boolean;
  /** The line of the signed rules that says how to repair it. */
  readonly fix: string | null;
  /** The signed row. Null when AMC could not write it. */
  readonly record: string | null;
}

/** Stands for the files that this chat changed, as they are now. */
function filesNow(workspace: string, sessionId: string): { readonly files: number; readonly state: string } {
  const paths = sessionChanges(workspace, sessionId, { lines: 1 }).files.map(({ path }) => path).sort();
  const marks = paths.map((path) => {
    try {
      const full = join(workspace, path), info = lstatSync(full);
      return `${path}\0${info.isFile() && info.size <= MOST_READ ? sha256Hex(readFileBounded(full, MOST_READ)) : `${info.size} ${info.mtimeMs}`}`;
    } catch { return `${path}\0gone`; }
  });
  return { files: paths.length, state: sha256Hex(marks.join("\n")) };
}

export interface CheckPlace { readonly workspace: string; /** The chat in the record. */ readonly sessionId: string; readonly signal?: AbortSignal; /** For tests. */ readonly backend?: SandboxBackend }

/** One check. `rules` is the list that the person saw: with other rules nothing starts. The press is the yes for this signed command and for nothing else. */
export async function runPersonCheck({ workspace, sessionId, signal, backend = process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend() }: CheckPlace,
  { id, rules }: { readonly id: string; readonly rules: string }, owner?: SignedInOwner): Promise<CheckResult> {
  if (getMode(workspace) === "agent") throw new CheckRefused("NOT_ALLOWED", "This folder is in agent mode, so nobody starts checks here.");
  const { plan } = resolveVerifyOnStop(workspace, false, undefined), check = plan?.checks.find((one) => one.id === id), { problem } = personChecks(workspace);
  if (problem !== null) throw new CheckRefused(problem === NOT_SIGNED ? "NOT_SIGNED" : "NO_SHELL", problem);
  if (plan?.configSha256 !== rules || check === undefined) throw new CheckRefused("CHANGED", "The checks changed while you were reading. Open them again.");
  if (fileExpectation(check.command) !== null) throw new CheckRefused("NOT_ALLOWED", "This check compares one file. AMC runs it only after an answer of the AI.");
  const { config } = loadVerifiedToolsConfigSnapshot(workspace), shell = config === null ? null : findToolDefinition(config, "bash");
  if (shell === null) throw new CheckRefused("NO_SHELL", NO_SHELL);
  if (!commandVerdict(shell, { command: check.command, timeoutMs: check.timeoutMs }).ok || managedFloorDenial(loadManagedState(), { name: "bash", definition: shell, declaredClass: "WRITE_HIGH", requestedMode: "EXECUTE" }) !== undefined)
    throw new CheckRefused("NOT_ALLOWED", "The rules of this folder do not allow this command, so AMC did not start it.");
  // The same folders and closed files as the shell of the AI. The hosts that the AI may reach stay out.
  let policy: SandboxPolicy;
  try { const { allowHosts: _, ...own } = nativeShellSandboxPolicy(workspace, check.timeoutMs, signal, undefined, rules); policy = own; } catch {
    throw new CheckRefused("NOT_ALLOWED", "AMC cannot build the fence that the rules of this folder ask for, so it did not start the check. Look at bash in .amc/tools.yaml.");
  }
  const by = rewindActor(owner), before = filesNow(workspace, sessionId);
  const row = (auditType: string, more: Record<string, unknown>): string => appendOpsAuditEvent({ workspace, auditType, subjectId: sessionId,
    payload: { by, username: by.user, check: id, commandSha256: sha256Hex(check.command), rulesSha256: rules, ...before, ...more } }).eventId;
  const startedEventId = row("CHECK_STARTED_BY_PERSON", {});
  const outcome = await new SandboxRunner({ backends: [backend] }).run(["/bin/sh", "-c", check.command], workspace, policy);
  const { redacted } = redactSecrets([outcome.stdout, outcome.stderr].filter(Boolean).join("\n"), () => "…");
  const known = outcome.confined && outcome.failure === null && outcome.exitCode !== null;
  const result = outcome.cancelled ? "stopped" : outcome.timedOut ? "slow" : !known ? "not-run" : outcome.exitCode === 0 ? "passed" : "failed";
  let record: string | null = null;
  try { record = row("CHECK_RUN_BY_PERSON", { startedEventId, result, exitCode: outcome.exitCode, outputSha256: sha256Hex(redacted), filesMoved: filesNow(workspace, sessionId).state !== before.state }); }
  catch { /* The first row names the person and the check. The answer says that this row is missing. */ }
  if (outcome.failure?.kind === "unavailable") throw new CheckRefused("NO_FENCE", "AMC runs checks only inside its fence, and there is none on this computer.");
  return { id, result, exitCode: outcome.exitCode, text: redacted.slice(-MOST_SHOWN), cut: redacted.length > MOST_SHOWN || (outcome.droppedBytes ?? 0) > 0,
    fix: result === "failed" ? check.fix ?? null : null, record };
}
