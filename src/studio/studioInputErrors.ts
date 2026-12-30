import { caseInputError, binderRefusal } from "./binderRefusal.js";
import { NO_MODEL_NAMED } from "../assurance/agentResponder.js";
import { AuditSelectionError } from "../audit/auditSelection.js";
import { BenchSourceKeyError } from "../bench/benchRegistryClient.js";
import { AgentNotNamedError } from "../fleet/chosenAgent.js";
import { UnverifiedRecordError } from "../utils/unverifiedRecordError.js";
import { RunReportReadError } from "../diagnostic/runReportReadError.js";
import { AdminTokenApprovalRefusedError } from "../approvals/adminTokenApproval.js";
import { refusedNameWords } from "../utils/pathSafety.js";
import { AGENT_MODE_ANSWER, isAgentModeRefusal } from "../mode/mode.js";

/**
 * C-08: refusals about what the caller sent that some routes throw as plain Errors deep inside (an advisory, plugin,
 * registry or org role that does not exist, a file that is not there). They answer 404 or 400 with words a person can
 * act on, instead of "internal server error". Only these known messages are mapped; anything else stays a 500.
 */
const NOT_FOUND = /^(?:advisory not found|plugin is not installed|registry not configured in workspace)\b/i;
const BAD_INPUT = /^(?:Unknown org role\(s\))/i;
/** A plan starts from a run. Until there is one, the message names the command that makes it. */
const RUN_FIRST = /^No (?:verified )?diagnostic run (?:found )?for agent '/;
const SAID_PLAINLY = /^Username must be /;
const CHOOSE_FOR_TEST = "Nobody has chosen an AI for this agent yet, so there is nothing to test. Choose one in a chat, then press Test it in Shield.";
const RUN_REPORT = /^\/runs\/[^/]+\/report$/;
/** These open the file that the caller named before any other. */
const OPENS_NAMED_FILE = new Set(["/bench/publish", "/passport/verify", "/federation/import"]);

export function studioInputError(pathname: string, error: unknown): { status: 400 | 403 | 404 | 409; body: { error: string; code?: string } } | null {
  const problem = caseInputError(error);
  if (problem) return problem;
  const refusal = binderRefusal(error);
  if (refusal) return {status:409,body:refusal};
  if (error instanceof AuditSelectionError) return { status: error.status, body: { error: error.message, code: "AUDIT_SELECTION" } };
  if (error instanceof RunReportReadError) return { status: error.statusCode, body: { error: error.message } };
  if (error instanceof AgentNotNamedError) return { status: error.statusCode, body: { error: error.message, code: error.code } };
  if (error instanceof AdminTokenApprovalRefusedError) return { status: 403, body: { error: error.message, code: error.code } };
  if (error instanceof BenchSourceKeyError) return { status: 409, body: { error: error.message, code: error.code } };
  const message = error instanceof Error ? error.message : String(error);
  if (isAgentModeRefusal(error)) { const { status, ...body } = AGENT_MODE_ANSWER; return { status, body }; }
  if (RUN_FIRST.test(message)) return { status: 409, body: { error: message, code: "RUN_FIRST" } };
  if (NOT_FOUND.test(message)) return { status: 404, body: { error: message, code: "NOT_FOUND" } };
  if (SAID_PLAINLY.test(message)) return { status: 400, body: { error: message, code: "BAD_INPUT" } };
  // The run report has its own words for an id it cannot use, also when the address check stops the request first.
  if (message === "path escapes the request folder" && RUN_REPORT.test(pathname)) return { status: 400, body: { error: "invalid run id" } };
  const refused = refusedNameWords(error);
  if (refused !== null) return { status: 400, body: { error: refused, code: "BAD_INPUT" } };
  if (BAD_INPUT.test(message)) return { status: 400, body: { error: `${message}. Pick roles from the list.`, code: "BAD_INPUT" } };
  // A file the caller named that is not there, or that is a folder: say so without the server's full path.
  const opens = OPENS_NAMED_FILE.has(pathname), code = (error as NodeJS.ErrnoException | null)?.code;
  if ((opens && (code === "ENOENT" || code === "EISDIR")) || message.startsWith("Benchmark path not found: ")) {
    return { status: 400, body: { error: "That file was not found in the workspace. Check the path and try again.", code: "FILE_NOT_FOUND" } };
  }
  if (opens && message.startsWith("failed to list ")) return { status: 400, body: { error: "AMC cannot open this file as a package. Check the path and try again.", code: "BAD_INPUT" } };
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
  // Without a chosen AI the only other way is a model id in the environment of AMC, which a person at a page does not have.
  const why = candidate.reason === NO_MODEL_NAMED ? CHOOSE_FOR_TEST : [candidate.reason, candidate.remediation].filter(part => typeof part === "string" && part !== "").map(part => /[.!?]$/.test(String(part)) ? part : `${part}.`).join(" ");
  return { status: 409, body: { error: why, code: "AGENT_RESPONDER_UNAVAILABLE" } };
}
