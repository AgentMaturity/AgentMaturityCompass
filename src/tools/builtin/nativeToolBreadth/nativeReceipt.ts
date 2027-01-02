import { DefiniteFailureError, type ToolBody, type ToolBodyResult, type ToolExecution } from "../../toolTypes.js";
import { EgressBlocked } from "../../../residency/checkEgress.js";
import { NativeToolRefusal } from "./originPolicy.js";

/**
 * Ledger receipts for the five native tools (P1-43, AMC-1549).
 *
 * The composition supplies the recorder and adds who and where (tool,
 * session, agent, call); a tool supplies what happened. A recorder that throws
 * fails the call: an effect without its receipt is one nobody can account for.
 */
export interface NativeReceipt {
  readonly auditType: string;
  readonly decision: "allow" | "deny" | "fail";
  readonly [field: string]: unknown;
}

export type NativeReceiptRecorder = (execution: ToolExecution, receipt: NativeReceipt) => void;

/**
 * The tools that do their work even while the signed rules only simulate reads. Each reaches nothing outside AMC: it
 * writes into the signed record of its own chat, or hands over text that a person allowed before, and gives no right.
 * Every change after it is decided by the rules as before. A dry run that a person asked for stays dry. This is the
 * whole list: no other tool may go by `requestedMode`.
 */
const RECORD_ONLY_TOOLS = Object.freeze(["todo", "plan", "ask_user", "skill.load", "tool_search"] as const);

/** Whether this call keeps nothing: a record-only tool goes by the mode that was asked for, every other one by what the rules left of it. */
export const onlySimulated = (execution: Pick<ToolExecution, "name" | "requestedMode" | "effectiveMode">): boolean =>
  (RECORD_ONLY_TOOLS.some((name) => name === execution.name) ? execution.requestedMode : execution.effectiveMode) === "SIMULATE";

/**
 * A body that only asks: it opens a page or searches. That changes nothing where it is asked, and the rows before it say
 * what went out and what it may cost. So when it fails, nobody has to settle how it ended before the agent goes on.
 */
export function onlyAsks(body: ToolBody): ToolBody {
  return async (execution) => {
    try {
      return await body(execution);
    } catch (error: unknown) {
      throw error instanceof DefiniteFailureError ? error : new DefiniteFailureError(error instanceof Error ? error.message : String(error), { cause: error });
    }
  };
}

/**
 * Every EXECUTE call leaves exactly one call receipt of `auditType`. The body
 * writes its own `allow` row at the point it chooses (before the effect it
 * describes, or before returning content). A body that throws before that
 * leaves a `deny` row for a refusal or a `fail` row for anything else, with
 * the reason. A simulated call (`onlySimulated`) has no effect and leaves none.
 */
export function receiptedBody(auditType: string, record: NativeReceiptRecorder,
  body: (execution: ToolExecution, allow: (fields: Readonly<Record<string, unknown>>) => void) => Promise<ToolBodyResult>): ToolBody {
  return async (execution) => {
    let recorded = false;
    const allow = (fields: Readonly<Record<string, unknown>>): void => {
      record(execution, { ...fields, auditType, decision: "allow" });
      recorded = true;
    };
    try {
      return await body(execution, allow);
    } catch (error: unknown) {
      if (!recorded && !onlySimulated(execution)) {
        // A refusal may be wrapped as a definite failure (nothing started), so the journal settles it as not applied.
        const refusal = error instanceof DefiniteFailureError && error.cause instanceof NativeToolRefusal ? error.cause : error;
        record(execution, { auditType, decision: refusal instanceof NativeToolRefusal || refusal instanceof EgressBlocked ? "deny" : "fail",
          reason: error instanceof Error ? error.message : String(error) });
      }
      throw error;
    }
  };
}
