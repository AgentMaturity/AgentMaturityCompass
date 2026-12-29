/** Why an answer of the terminal chat did not come, for the person who asked. */
import { nativeFailureGuidance, renderNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import { renderNativeRunUsage } from "../agent/nativeRunUsage.js";
import { aiWords, recordedAiFailure, type AiCode } from "../llm/aiFailures.js";
import { programAwayWords } from "../llm/programAway.js";
import type { NativeChatChildSummary } from "./nativeChatResult.js";

/** Where the usual words name a page of the browser, the terminal has a command. */
const HERE: Partial<Record<AiCode, string>> = {
  KEY_REFUSED: "The AI company did not accept this key. amc credentials set <name> saves another one, and /model takes another AI.",
  KEY_PROGRAM: "Your password program gave AMC no key for this AI, so nothing was sent. Unlock it, then ask again. amc credentials list names the program.",
  QUOTA: "This AI has no allowance left right now. /model takes another AI.",
  SUMMARY_REFUSED: "OpenAI gives summaries of the thinking only to organisations that it has checked. Leave this chat with /exit and start a new one without them: amc chat --thinking-summary never",
  CHAT_TOO_LONG: "This chat is too long for this AI. /compact makes it shorter, and /new starts a new one.",
  DAY_LIMIT: "This workspace reached its limit for today. amc budgets status names the limit, and an owner can change it.",
  NO_PRICE: "This workspace has a limit in dollars, and AMC has no signed price for this AI. amc budgets status names the limit, and an owner can change it."
};
const field = (row: unknown, name: string): unknown => row !== null && typeof row === "object" && Object.hasOwn(row, name) ? (row as Record<string, unknown>)[name] : undefined;

/**
 * Two or three sentences from the fixed codes of the record, never the words of the AI company. Null when the record names
 * no reason. The record keeps every failed try, also one before the fault that ended the turn, so `ended` counts more.
 */
export function whyNoAnswer(summary: NativeChatChildSummary, turn: number | undefined, ended: string | null): string | null {
  const row = Array.isArray(summary.diagnostics) ? (summary.diagnostics as unknown[]).filter(one => field(one, "turn") === turn && (ended === null || field(field(one, "guidance"), "code") === ended)).at(-1) : undefined;
  if (row === undefined) return null;
  const named = field(row, "guidance"), { code, summary: what, nextAction } = nativeFailureGuidance(field(named, "code"), field(named, "httpStatus"));
  if (code === "UNKNOWN" || code === "METADATA_UNAVAILABLE") return null;
  const cause = field(row, "budgetCause"), origin = field(row, "origin"), away = programAwayWords(row);
  if (away !== null) return away;
  if (typeof origin === "string" && URL.canParse(origin)) return `AMC got no whole answer from ${new URL(origin).origin}. When this AI runs on this computer, start its program. Otherwise look at your connection, and ask again.`;
  const known = field(row, "keyProgram") === true ? "KEY_PROGRAM" : field(row, "summaryRefused") === true ? "SUMMARY_REFUSED" : recordedAiFailure(false, code, typeof cause === "string" ? cause : "");
  if (known !== null) return HERE[known] ?? aiWords({ code: known }, false);
  if (code === "MODEL_UNAVAILABLE") return "The AI company does not know this AI, or this account may not use it. /model shows the others.";
  if (code === "EMPTY_RESPONSE") return "The AI sent no answer. Ask again.";
  return `${what} ${nextAction}`;
}

/** The parts for a person who looks for the fault: usage and cost, diagnostics, and the public validation status. */
export function sessionDetailLines(summary: NativeChatChildSummary): string[] {
  return [renderNativeRunUsage(summary.usage, { requestWindow: "latest" }), renderNativeRunDiagnostics(summary.diagnostics),
    `Public task validation: ${summary.validation?.status ?? "unavailable"}. Passing the selected checks does not show the work is correct.`];
}
