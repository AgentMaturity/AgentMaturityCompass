import { caseInputError, binderRefusal } from "./binderRefusal.js";
import { AuditSelectionError } from "../audit/auditSelection.js";
import { AgentNotNamedError } from "../fleet/chosenAgent.js";
import { UnverifiedRecordError } from "../utils/unverifiedRecordError.js";
import { RunReportReadError } from "../diagnostic/runReportReadError.js";
import { AdminTokenApprovalRefusedError } from "../approvals/adminTokenApproval.js";

/**
 * C-08: refusals about what the caller sent that some routes throw as plain Errors deep inside (an advisory, plugin,
 * registry or org role that does not exist, a file that is not there). They answer 404 or 400 with words a person can
 * act on, instead of "internal server error". Only these known messages are mapped; anything else stays a 500.
 */
const NOT_FOUND = /^(?:advisory not found|plugin is not installed|registry not configured in workspace)\b/i;
const BAD_INPUT = /^(?:Unknown org role\(s\))/i;
const SAID_PLAINLY = /^Username must be /;
const STORE_ID_ESCAPES = /^path escapes the (?:value scope|value contracts|passport cache) folder(?:$|: )/;

export function studioInputError(pathname: string, error: unknown): { status: 400 | 403 | 404 | 409; body: { error: string; code?: string } } | null {
  const problem = caseInputError(error);
  if (problem) return problem;
  const refusal = binderRefusal(error);
  if (refusal) return {status:409,body:refusal};
  if (error instanceof AuditSelectionError) return { status: error.status, body: { error: error.message, code: "AUDIT_SELECTION" } };
  if (error instanceof RunReportReadError) return { status: error.statusCode, body: { error: error.message } };
  if (error instanceof AgentNotNamedError) return { status: error.statusCode, body: { error: error.message, code: error.code } };
  if (error instanceof AdminTokenApprovalRefusedError) return { status: 403, body: { error: error.message, code: error.code } };
  const message = error instanceof Error ? error.message : String(error);
  if (NOT_FOUND.test(message)) return { status: 404, body: { error: message, code: "NOT_FOUND" } };
  if (SAID_PLAINLY.test(message)) return { status: 400, body: { error: message, code: "BAD_INPUT" } };
  // A scope id that would leave the value or passport store. The thrown text names the id, so it is not echoed.
  if (STORE_ID_ESCAPES.test(message)) return { status: 400, body: { error: "That id is not valid. Use the id of an item in this workspace.", code: "BAD_INPUT" } };
  if (BAD_INPUT.test(message)) return { status: 400, body: { error: `${message}. Pick roles from the list.`, code: "BAD_INPUT" } };
  // A file the caller named that is not there: say so without the server's full path.
  if (pathname === "/bench/publish" && (error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
    return { status: 400, body: { error: "That file was not found in the workspace. Check the path and try again.", code: "FILE_NOT_FOUND" } };
  }
  return null;
}

/**
 * C-04: a run that needs a real agent to test, when none is set up, is a state the person can fix, not a server fault.
 * So is a record a read refuses because it does not pass its signature check.
 */
export function studioSetupError(error: unknown): { status: 409; body: { error: string; code: string } } | null {
  if (error instanceof UnverifiedRecordError) return { status: 409, body: { error: error.message, code: error.code } };
  const candidate = error as { code?: unknown; reason?: unknown; remediation?: unknown } | null;
  if (candidate?.code !== "AGENT_RESPONDER_UNAVAILABLE" || typeof candidate.reason !== "string") return null;
  const fix = typeof candidate.remediation === "string" ? ` ${candidate.remediation}` : "";
  const fromConsole = " From the console: stop AMC Studio and start it again with AMC_ASSURANCE_MODEL set to the model your agent uses, or run amc assurance run --model <model> in the workspace folder.";
  return { status: 409, body: { error: `Assurance needs a real agent to test, and none is set up: ${candidate.reason}.${fix}${fromConsole}`, code: "AGENT_RESPONDER_UNAVAILABLE" } };
}
