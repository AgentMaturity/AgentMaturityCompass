import { assertTrialDispatchAuthority } from "../experiments/trialDispatchAuthority.js";
import type { EffectState } from "../actions/receiptStates.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { digestField, type OutputDigest } from "../dataflow/tokenizer.js";
import { workspaceErrorText } from "../utils/answerJson.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { DefiniteFailureError, ReviewedFileChanged, type ToolBodyResult, type ToolDenial, type ToolExecution, type ToolOutcome } from "./toolTypes.js";

// Pure outcome helpers of ToolPipeline, split out to keep toolPipeline.ts under its line cap.

/** Undeclared effects of these classes are `outcome_unknown`: the effect is too costly to assume either way. */
const EFFECT_MUST_BE_DECLARED: ReadonlySet<string> = new Set(["FINANCIAL", "DATA_EXPORT", "IDENTITY"]);

export type EffectVerdict =
  | { readonly state: "completed"; readonly effect: EffectState | null; readonly reasonCode: string }
  | { readonly state: "outcome_unknown"; readonly reasonCode: string };

/** Effect classification (P1-03) for a body that returned, or one that threw. */
export function effectVerdict(actionClass: string, settled: { readonly result: ToolBodyResult } | { readonly error: unknown }): EffectVerdict {
  if ("error" in settled) {
    if (settled.error instanceof ReviewedFileChanged) return { state: "completed", effect: "not_applied", reasonCode: "reviewed_file_changed" };
    return settled.error instanceof DefiniteFailureError ? { state: "completed", effect: "not_applied", reasonCode: "definite_failure" }
      : { state: "outcome_unknown", reasonCode: "body_threw_ambiguous" };
  }
  const effect: unknown = settled.result.effect;
  if (effect === "applied" || effect === "not_applied") return { state: "completed", effect, reasonCode: `effect_declared:${effect}` };
  if (effect === "unknown") return { state: "outcome_unknown", reasonCode: "effect_declared_unknown" };
  // A declaration nobody defined is not a declaration: fail toward unknown, never toward "applied".
  if (effect !== undefined) return { state: "outcome_unknown", reasonCode: "effect_declaration_invalid" };
  return EFFECT_MUST_BE_DECLARED.has(actionClass) ? { state: "outcome_unknown", reasonCode: "effect_not_declared" }
    : { state: "completed", effect: null, reasonCode: "completed" };
}

const fileTools = new Set(["ls", "glob", "grep", "fs.read", "fs.write", "fs.edit", "apply_patch"]);

/** Normalize both thrown errors and worker replies before filters, recording or delivery. Keep partial write reports. */
export function fileFailure<T extends ToolBodyResult | ToolOutcome>(execution: ToolExecution, result: T, error?: unknown): T {
  if (result.ok || !fileTools.has(execution.name)) return result;
  const output = workspaceErrorText(execution.workspace, result.output);
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? /^(E[A-Z0-9]+): /.exec(output)?.[1];
  if (!code || !/^E[A-Z0-9_]+$/.test(code)) return { ...result, output };
  const arg = execution.arguments.path;
  const name = typeof arg === "string" ? workspaceErrorText(execution.workspace, arg) : "the requested path";
  const action = ["ls", "glob", "grep", "fs.read"].includes(execution.name) ? "read" : "change";
  const message = code === "ENOENT" ? `There is no file or folder named ${name}.`
    : code === "EACCES" || code === "EPERM" ? `AMC cannot ${action} ${name}. Check its permissions.` : output;
  return { ...result, output: message };
}

export function thrownOutcome(error: unknown): ToolOutcome {
  // A thrown tool is a failed call, not a denied one. Reporting it as a
  // denial would credit policy with stopping something policy allowed.
  return { ok: false, exitCode: null, timedOut: false, denied: null, output: error instanceof Error ? error.message : String(error), bytes: 0 };
}

/** A call cancelled before its body ran: not a denial (policy did not refuse it) and not a body failure. */
export function notDispatched(): ToolOutcome {
  const output = "[amc] not dispatched: the call was cancelled before its body ran";
  return { ok: false, exitCode: null, timedOut: false, denied: null, output, bytes: Buffer.byteLength(output, "utf8") };
}

export function denialOutcome(denied: ToolDenial): ToolOutcome {
  return {
    ok: false,
    // Not an exit code. A call that never ran has no exit status, and using a
    // sentinel here would make "denied" indistinguishable from "the tool
    // exited 126" in six-month-old evidence.
    exitCode: null,
    timedOut: false,
    denied,
    output: "",
    bytes: 0
  };
}

/** A missing guard keeps existing behavior; malformed or throwing guards never grant an effect. */
export function effectGuardDenial(beforeEffect: (() => string | null) | undefined): ToolDenial | null {
  try { assertTrialDispatchAuthority(); }
  catch { return {stage:"guard",guardLabel:"trial-coordinator",reason:"The trial operator no longer has dispatch authority."}; }
  if (beforeEffect === undefined) return null;
  let reason: unknown;
  try { reason = beforeEffect(); }
  catch { reason = "Trusted effect guard could not be verified."; }
  return reason === null ? null : { stage: "guard", guardLabel: "trusted-before-effect",
    reason: typeof reason === "string" ? reason : "Trusted effect guard returned no valid decision." };
}

/** A drift or integrity freeze holding this call's class, as ToolHub refuses it. A freeze that cannot be read denies. */
export function unboundFreezeDenial(execution: Pick<ToolExecution, "workspace" | "agentId" | "actionClass">): string | null {
  try {
    const freeze = activeFreezeStatus(execution.workspace, execution.agentId);
    return freeze.active && (freeze.actionClasses as readonly string[]).includes(execution.actionClass)
      ? `action_class_frozen: incidents ${freeze.incidentIds.join(", ")}` : null;
  } catch (error) {
    return `action_class_frozen: the freeze state could not be read: ${String(error)}`;
  }
}

/**
 * What a receipt binds about an outcome: its facts and the output's digest, never the output. The digest's form is part
 * of the bound object: `outputSha256` (plain, as before) or, in a workspace that opted in to protected-data redaction
 * (P2-02), `outputDigest: { kind: "hmac-sha256", value }`, keyed so a short output (an SSN, a card number) cannot be
 * brute-forced from it. The call's `stdout` evidence row carries the same field, so a verifier knows which form to check.
 */
export function outcomeDigest(outcome: DigestedOutcome): string {
  return sha256Hex(canonicalize({ ok: outcome.ok, exitCode: outcome.exitCode, timedOut: outcome.timedOut, bytes: outcome.bytes,
    ...digestField("output", outcome.outputDigest) }));
}
export type DigestedOutcome = ToolOutcome & { readonly outputDigest: OutputDigest };

/** Bracket an approval wait for the caller's clock. The bracket closes however the wait ends. */
export async function waitingOnApproval<T>(execution: ToolExecution, wait: () => Promise<T>): Promise<T> {
  execution.onApprovalWait?.(true);
  try {
    return await wait();
  } finally {
    execution.onApprovalWait?.(false);
  }
}
