import type { ProcessOutcome } from "../exec/processTypes.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { NATIVE_COMMAND_HOOK_LIMITS, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";

/**
 * What one finished hook process answered (SH-EXT-01, HP-28). A hook can only tighten:
 *
 * - DENY: exit 2 (first stderr line is the reason), `decision: deny|block`, `permissionDecision: deny`, PermissionRequest's
 *   `decision.behavior: deny`, `continue: false`, any authority AMC does not hand a hook (`updatedInput`,
 *   `additionalContext`, `systemMessage`, `updatedPermissions`), any other non-zero exit, a timeout, a cancellation,
 *   stdout over the capture limit, and (HP-28) stdout that starts like JSON but is not one JSON object.
 * - ASK: only on PermissionRequest, where it means "put the question to a person" (the question cannot be skipped). On
 *   PreToolUse and UserPromptSubmit `ask` keeps base behaviour and DENIES: no person is asked there, and a question a
 *   person could answer yes would let through a call base refused.
 * - ABSTAIN: exit 0 with nothing, plain text, or a JSON object without a decision. `allow` and `approve` are abstentions
 *   too, and are returned in `ignored` so the evidence row says the answer was not honoured.
 */
export type NativeCommandHookAnswer =
  | { readonly kind: "deny"; readonly reason: string }
  | { readonly kind: "ask" }
  | { readonly kind: "abstain"; readonly ignored: readonly string[] };

const FORBIDDEN_OUTPUT = ["updatedInput", "additionalContext", "systemMessage", "updatedPermissions"] as const;
const ASK_DENIED = "hook asked for a human decision; AMC's signed approval gate already decided this call";

export const safeHookText = (text: string): string => redactSecrets(text, () => "<AMC_REDACTED>").redacted.replace(/[\x00-\x1f\x7f]/g, " ").trim()
  .slice(0, NATIVE_COMMAND_HOOK_LIMITS.reasonBytes);
const deny = (reason: string): NativeCommandHookAnswer => ({ kind: "deny", reason });
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (...values: unknown[]): string => values.find((value): value is string => typeof value === "string") ?? "";

/** The process outcome before its stdout is read: every abnormal ending denies. */
function processRefusal(outcome: ProcessOutcome): string | undefined {
  if (outcome.terminatedBy === "timeout") return "hook timed out";
  if (outcome.terminatedBy === "cancel") return "hook cancelled";
  if (outcome.exitCode === 2) return safeHookText(outcome.stderr.text.split(/\r?\n/)[0] ?? "") || "hook denied (exit 2)";
  if (outcome.exitCode !== 0) return `hook exited ${outcome.exitCode ?? outcome.signal ?? "abnormally"}`;
  if (outcome.stdout.droppedBytes > 0) return `hook output exceeded ${NATIVE_COMMAND_HOOK_LIMITS.outputBytes} bytes; its decision could not be read`;
  return undefined;
}

/** Review L3: an answer hidden behind text or an invalid byte (`checking...\n{"decision":"deny"}`) is malformed, not plain text. */
const EMBEDDED_ANSWER = /[{[]\s*"(?:decision|permissionDecision|hookSpecificOutput|continue|reason)"/;
/** Plain text is null (ignored); text that opens like JSON must be one object, or it is "malformed". */
function parseOutput(stdout: string): Record<string, unknown> | null | "malformed" {
  if (stdout.includes("\uFFFD")) return "malformed";
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { return /^[[{]/.test(stdout) || EMBEDDED_ANSWER.test(stdout) ? "malformed" : null; }
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  return /^[[{]/.test(stdout) ? "malformed" : null;
}

/** A parsed JSON object, read for the one answer it gives. */
function answerOf(output: Record<string, unknown>, event: NativeCommandHookEvent): NativeCommandHookAnswer {
  const specific = record(output.hookSpecificOutput), permission = record(specific.decision);
  const forbidden = FORBIDDEN_OUTPUT.find(field => Object.hasOwn(output, field) || Object.hasOwn(specific, field) || Object.hasOwn(permission, field));
  if (forbidden !== undefined) return deny(`hook output asked for authority AMC does not grant (${forbidden})`);
  if (output.continue === false) return deny(safeHookText(text(output.stopReason)) || "hook asked to stop (continue: false)");
  // Review L2: every decision field is read and the strictest wins (deny, then ask, then none); allow is never honoured.
  const decisions = [output.decision, specific.permissionDecision, permission.behavior].filter((value): value is string => typeof value === "string");
  if (decisions.some(decision => decision === "deny" || decision === "block")) {
    return deny(safeHookText(text(output.reason, specific.permissionDecisionReason, permission.message)) || "hook denied");
  }
  if (decisions.includes("ask")) return event === "PermissionRequest" ? { kind: "ask" } : deny(ASK_DENIED);
  return { kind: "abstain", ignored: decisions.filter(decision => decision === "allow" || decision === "approve") };
}

export function hookAnswerOf(outcome: ProcessOutcome, event: NativeCommandHookEvent): NativeCommandHookAnswer {
  const refused = processRefusal(outcome);
  if (refused !== undefined) return deny(refused);
  const stdout = outcome.stdout.text.trim();
  if (stdout.length === 0) return { kind: "abstain", ignored: [] };
  const output = parseOutput(stdout);
  if (output === "malformed") return deny("hook printed JSON that is not one JSON object; its decision could not be read");
  return output === null ? { kind: "abstain", ignored: [] } : answerOf(output, event);
}
