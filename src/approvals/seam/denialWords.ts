/**
 * The words a person writes with a no, on their way back to the AI. They come from the signed decision, only from
 * somebody who signed in or typed at the chat's own terminal, and they reach the AI in quotes: they are what a person
 * said about one step, never a permission.
 */
import { secretRegions } from "../../shield/redaction/redactSecrets.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { listApprovalDecisions, loadApprovalRequestRecord } from "../approvalChainStore.js";
import { decisionDigestMatchesIfPresent, type ApprovalDecisionRecord } from "../approvalSchemas.js";

export const MAX_REASON_CHARS = 1_000;
export const REASON_TOO_LONG = "Write at most 1,000 characters.";
export const REASON_LOOKS_SECRET = "This looks like a password or a key. The AI would read it, and AMC would keep it. Write it without that.";

/** What AMC writes into the record of a no when the person gave no reason in Studio. */
export const NO_REASON_GIVEN = "Denied";

/** What AMC writes into the record of an answer typed at the chat terminal without a reason. */
export function terminalReason(allowed: boolean, account: string): string {
  return `${allowed ? "Allowed" : "Refused"} by typing at the interactive chat terminal of OS account ${account}; nobody signed in.`;
}

/** "password: Summer2026!" matches no key format. A digit in the word tells it from "the password is wrong". */
const NAMED_PASSWORD = /\b(?:password|passphrase|passwd|pwd|token|secret)\b["']?\s*(?:[:=]|is\s)\s*(?=\S*\d)\S{6,}/i;

/** Why AMC does not take these words with a no, or null when it takes them. The words themselves are never repeated. */
export function denialWordsRefusal(words: string): string | null {
  if (secretRegions(words).length > 0 || NAMED_PASSWORD.test(words)) return REASON_LOOKS_SECRET;
  return words.trim().length > MAX_REASON_CHARS ? REASON_TOO_LONG : null;
}

function wordsOf(row: ApprovalDecisionRecord): string | null {
  if (row.authentication !== "authenticated" && row.authentication !== "terminal") return null;
  const words = row.reason.trim();
  if (words === "" || words === NO_REASON_GIVEN || row.reason === terminalReason(false, row.username)) return null;
  return denialWordsRefusal(words) === null ? words : null;
}

/** The words of the no that ended this question, or null when there are none for the AI. Never throws. */
export function denialWords(workspace: string, agentId: string, approvalRequestId: string): string | null {
  try {
    const request = loadApprovalRequestRecord({ workspace, agentId, approvalRequestId, requireValidSignature: true });
    // The first no that counts ended the question (evaluateApprovalQuorum), so a later one adds nothing.
    const first = listApprovalDecisions({ workspace, agentId, approvalRequestId }).find(row => row.decision === "DENY"
      && row.roles.some(role => request.rolesAllowed.includes(role)) && decisionDigestMatchesIfPresent(row, request));
    return first === undefined ? null : wordsOf(first);
  } catch {
    return null; // The no stands without its words.
  }
}

/** What the AI reads after AMC's own sentence. One line in quotes, with controls and quotation marks written out. */
export function saidSentence(words: string | null | undefined): string {
  return words == null ? ""
    : ` The person wrote: ${escapeTerminalControls(JSON.stringify(words))} Follow it. Do not send the same step again.`;
}
