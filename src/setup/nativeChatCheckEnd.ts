import chalk from "chalk";
import type { NativeValidationCheckResult } from "../agent/nativeValidation.js";
import { describeTurnCheck, needsCheckWarning, onlyUnchecked, READ_ONLY_TOOLS, workspaceCheckFailed } from "../agent/turnVerification.js";
import { INTEGRITY_FAILED } from "../execution/executionContract.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { onlyLooks } from "../rules/onlyLooks.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { NativeChatChildSummary } from "./nativeChatResult.js";
import { callArguments } from "./nativeInteractiveResults.js";

/** One line for steps whose end nobody knows. */
export const NOT_EVERY_STEP = "Not every step ran, or AMC does not know how it ended. /show all lists the steps, /inspect shows the record.";

interface Outcome { readonly code: number | null; readonly truncated: boolean; readonly cancelRequested: boolean }
interface CheckEnd {
  /** What stands under the answer about the checks of the folder. */
  readonly lines: readonly string[];
  /** The answer came to its normal end, and a check of the folder is all that did not pass. The code for scripts says so, and nothing else is wrong. */
  readonly alone: boolean;
  /** Beside the check, AMC does not know of every step how it ended. */
  readonly unsettled: boolean;
}

const named = (checks: readonly NativeValidationCheckResult[]): string => checks.map(({ title }) => escapeTerminalControls(title)).join(", ");

/** The answer changed something, and nobody set up a check. A command that only looks changes nothing. In doubt it did. */
export function changedUnchecked(workspace: string, { sessionId, turnChecks }: NativeChatChildSummary, turn: number | undefined): boolean {
  if (!(turnChecks ?? []).some(row => row.turn === turn && onlyUnchecked(row))) return false;
  try {
    return loadSessionEventHistory({ workspace, sessionId }).events.map(event => evidenceWithOpenedMetadata(workspace, event)).some(event => {
      if (event.event_type !== "tool/call" || extractEnvelope(event.meta_json)?.turn !== turn) return false;
      const { toolName } = JSON.parse(event.meta_json) as { toolName?: unknown }, { command } = callArguments(workspace, event);
      return !READ_ONLY_TOOLS.has(String(toolName)) && !(toolName === "bash" && typeof command === "string" && onlyLooks(workspace, command));
    });
  } catch { return true; }
}

/** HP-04: a failed check, or one that could not run, sits right under the answer, in plain words. Without any check set up, the line under the answer says so. */
export function checkEnd(summary: NativeChatChildSummary, ending: NativeChatChildSummary["endings"][number] | undefined, { code, truncated, cancelRequested }: Outcome): CheckEnd {
  const rows = (summary.turnChecks ?? []).filter(row => row.turn === ending?.turn), last = rows.at(-1), warned = rows.filter(row => needsCheckWarning(row) && !onlyUnchecked(row));
  const ran = summary.validation?.turn === ending?.turn ? summary.validation?.checks ?? [] : [], failed = ran.filter(({ status }) => status === "failed"), open = ran.filter(({ status }) => status !== "passed");
  const lines = [
    // Each message is a program of its own, and its end stops what ran on in the background.
    ...warned.flatMap(row => [chalk.yellow(describeTurnCheck(row)), ...(row.reason === "background-work-running" && code !== 6 ? ["What still ran in the background was stopped when this answer was done."] : [])]),
    // Checks that the person chose for this chat also run after an answer that changed nothing.
    ...(warned.length > 0 || open.length === 0 ? [] : [chalk.yellow(failed.length > 0 ? `This check ran after the answer and FAILED: ${named(failed)}. Do not read the answer above as "done".`
      : `This check did not come to its end: ${named(open)}. Nothing in this record shows that the answer is right.`)]),
    ...(failed.length > 0 ? ["/show shows what the check said."] : [])
  ];
  // The two ways in which a check alone gives code 1 (runExitCode in src/cli/agentLoopOutputOptions.ts). A check that AMC could not record is more than that.
  const { execution } = summary, check = last !== undefined && last.reason !== "check-errored" && (workspaceCheckFailed(last) || (last.verifyOnStop === "validate" && open.length > 0));
  // Everything else must be known to be well: in doubt the answer ends with the words for a run that broke.
  const alone = check && code === 1 && ending?.reason === "complete" && !truncated && !cancelRequested && summary.driverStatus === "idle"
    && execution !== undefined && !execution.receiptStates.includes(INTEGRITY_FAILED) && execution.phases["evidence-verification"] !== "failed";
  return { lines, alone, unsettled: alone && execution.phases["side-effect-completion"] !== "succeeded" && summary.everyEndKnown !== true };
}
