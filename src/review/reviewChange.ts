/**
 * Asks an AI about each part of a change, one question for each, without tools and in a signed record of its own. A remark
 * counts only when the words that it quotes stand on the line that it names. The result is advice: no value of it approves anything.
 */
import { openAuditLog } from "../acp/client/auditLog.js";
import { projectNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import { plainLine } from "../cli/ask/askAnswer.js";
import type { AskAi } from "../cli/ask/askAi.js";
import { ENDED, PROBLEMS } from "../cli/ask/askWords.js";
import { runJudgeSession, type JudgeSession } from "../eval/judgeGrader.js";
import { addJudgeUsage, type JudgeUsage } from "../eval/judgeUsage.js";
import { parseReviewReply, reviewVerdict, storedFinding, type ReviewFinding, type ReviewVerdict } from "../eval/reviewFindings.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { sha256Hex } from "../utils/hash.js";
import type { ChangePart, Side } from "./changeParts.js";
import { CHANGE_REVIEW_SHA256, changeReviewInstructions, changeReviewQuestion, STOPPED } from "./reviewWords.js";

export const CHANGE_REVIEW = "CHANGE_REVIEW";
/** Room for eight remarks. An answer that was cut cannot be read. */
const ANSWER_TOKENS = 4096;
/** An AI on this computer may need some minutes for one part. */
const PART_MS = 10 * 60_000;
/** These concern one part only. Any other failure would come again with the next question. */
const ONE_PART = new Set(["CONTEXT_WINDOW_EXCEEDED", "REFUSAL", "EMPTY_RESPONSE"]);

export interface Remark { readonly file: string; readonly line: number | null; readonly side: Side; readonly severity: ReviewFinding["severity"]; readonly quote: string; readonly description: string }
export interface AskedPart { readonly record: string | null; readonly sha256: string; readonly files: readonly string[]; readonly verdict: ReviewVerdict }
export interface ChangeReview {
  readonly remarks: readonly Remark[];
  /** Remarks whose quote does not stand where they say. */
  readonly dropped: number;
  readonly parts: readonly AskedPart[];
  /** Files of a part that no question reached, because AMC or the person stopped before. */
  readonly notReached: readonly string[];
  readonly problem: string | null;
  readonly usage: JudgeUsage | null;
}

export interface ReviewInput {
  readonly folder: string; readonly ai: AskAi; readonly route: { readonly baseUrl?: string; readonly credential?: string };
  readonly parts: readonly ChangePart[]; readonly nobody: boolean;
  readonly before: (part: number) => void; readonly stopped: () => boolean;
}

/** The words of the change alone, when the AI repeated the number or the sign in front of them. */
function wordsOf(quote: string, shown: string, line: number): string {
  const words = quote.trim().replace(new RegExp(`^${line} ?(?=[-+ ])`), "");
  return /^[-+]/.test(words) && shown.startsWith(words) ? words.slice(1).trim() : words;
}

function remarkOf(finding: ReviewFinding, part: ChangePart): Remark {
  const at = part.lines[finding.line - 1]!, { quote, description } = storedFinding(finding);
  return { file: at.file, line: at.line, side: at.side, severity: finding.severity, quote: wordsOf(quote, at.text, finding.line), description };
}

/** Why no answer came, in words for a person, and whether the next question would end in the same way. */
function whyNot(folder: string, session: JudgeSession): { readonly why: string; readonly forAll: boolean } {
  if (session.sessionId === null) return { why: plainLine(session.detail.replace(/^the judge session did not complete: (?:trial crashed: )?/, "")), forAll: true };
  const guidance = projectNativeRunDiagnostics(readNativeSessionEvents(folder, session.sessionId), session.sessionId).at(-1)?.guidance;
  if (guidance === undefined) return { why: ENDED[1]!, forAll: false };
  return { why: PROBLEMS[guidance.code] ?? guidance.summary, forAll: !ONE_PART.has(guidance.code) };
}

export async function reviewChange(input: ReviewInput): Promise<ChangeReview> {
  const { folder, ai, parts } = input, remarks: Remark[] = [], asked: AskedPart[] = [];
  let dropped = 0, problem: string | null = null, usage: JudgeUsage | null = null;
  const log = openAuditLog(folder, "amc-review");
  try {
    for (const [at, part] of parts.entries()) {
      if (input.stopped()) { problem = STOPPED; break; }
      input.before(at + 1);
      const sha256 = sha256Hex(part.text);
      const session = await runJudgeSession({ workspace: folder, provider: { providerId: ai.provider, ...(ai.model === null ? {} : { model: ai.model }), ...input.route, maxTokens: ANSWER_TOKENS },
        system: changeReviewInstructions, user: changeReviewQuestion(part.text), configDigest: CHANGE_REVIEW_SHA256, caseSha256: sha256, label: "change-review", timeoutMs: PART_MS });
      const reply = session.text === null ? null : parseReviewReply(session.text.replace(/^\s*<think>.*?<\/think>/s, ""), session.nonce, part.text), verdict = reviewVerdict(reply);
      const found = (reply?.findings ?? []).map(finding => remarkOf(finding, part));
      log.append({ auditType: CHANGE_REVIEW, part: at + 1, parts: parts.length, partSha256: sha256, files: part.files.slice(0, 50), ai: { provider: ai.provider, model: ai.model }, instructionsSha256: CHANGE_REVIEW_SHA256,
        reviewerSessionId: session.sessionId, verdict, findings: found, findingsDropped: reply?.dropped ?? 0, nobodyAtTerminal: input.nobody, advisory: true, canApprove: false });
      remarks.push(...found);
      dropped += reply?.dropped ?? 0;
      usage = usage === null ? session.usage : addJudgeUsage(usage, session.usage);
      asked.push({ record: session.sessionId, sha256, files: part.files, verdict });
      if (session.text !== null) continue;
      const { why, forAll } = whyNot(folder, session);
      problem = why;
      if (forAll) break;
    }
  } finally { log.close(); }
  const reached = new Set(asked.flatMap(part => part.files));
  return { remarks, dropped, parts: asked, problem, usage, notReached: [...new Set(parts.slice(asked.length).flatMap(part => part.files))].filter(file => !reached.has(file)) };
}
