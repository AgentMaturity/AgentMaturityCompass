import { BUSY_AT_START, busyWords, RECORDS_BUSY } from "../ledger/recordsBusy.js";
import type { LlmFailure } from "./llmFailure.js";

/** The beginning of KEY_PROGRAM. `recordedAiFailure` finds a record by it, so it stays the same when the advice behind it changes. */
const NO_KEY = "Your password program gave AMC no key for this AI, so nothing was sent.";
const words = {
  [BUSY_AT_START]: busyWords(BUSY_AT_START), [RECORDS_BUSY]: busyWords(RECORDS_BUSY),
  PLAN_USED_UP: "Your ChatGPT plan has nothing left for this right now. OpenAI shows the details on its own page. Another AI can go on.",
  PLAN_NOT_ALLOWED: "OpenAI does not allow this account to use its plan in AMC. Use a key or another AI.",
  SIGN_IN_AGAIN: "OpenAI did not accept the sign-in. Try once more. If it stays so, sign in again.",
  AI_BUSY: "The AI cannot answer at the moment. Send it again in a minute.",
  WEB_REFUSED: "The AI company did not accept this web request. Check the key and the company's search settings, or choose Only this chat.",
  AI_CANNOT: "This model did not accept the request. If it has a picture or a PDF, leave it out, or choose another model.",
  NO_CONTACT: "AMC did not get the whole answer from the AI. If some words arrived, they are not a finished answer. Send it again.",
  CHAT_TOO_LONG: "This chat is too long for this model. Shorten it with Shorten now or /compact, choose another AI, or start a new chat.",
  AI_REFUSED: "The AI stopped this answer because of its own rules. Ask in other words or choose another AI.",
  KEY_REFUSED: "The AI company did not accept this key. Check the key in Connections.",
  KEY_PROGRAM: `${NO_KEY} Unlock it, then send your words again, or press Test the key under Connections to see why.`,
  QUOTA: "This AI has no allowance left right now. Choose another AI.",
  DAY_LIMIT: "This workspace reached its limit for today. An owner can change it in House rules.",
  MINUTE_LIMIT: "That was too much for one minute. Send it again in a minute.",
  SIZE_UNKNOWN: "AMC cannot tell how much an earlier question used, so it stopped here. An owner can look at it and go on: amc budgets reset --agent default --accept-unknown.",
  NO_PRICE: "This workspace has a limit in dollars, and AMC has no signed price for this AI. An owner can change the limit in House rules.",
  OLD_SPENDING_LIMIT: "Your spending limit was signed for an older form of this request. Look at it and sign it again: amc budgets sign.",
  PICTURE_LIMIT: "This workspace has a limit in dollars, and that limit does not cover pictures or PDFs. Send it without them, or ask the owner.",
  DEVICE_LENGTH: "This is too long for the small AI. Ask in fewer words or choose another AI.",
  DEVICE_MARK: "The small AI cannot read the signs <| . Take them out and send it again.",
  SUMMARY_REFUSED: "OpenAI gives summaries only to organisations that it has checked. Ask without a summary, or have yours checked at OpenAI.",
  THINKING_LIMIT: "The AI used the whole length for thinking. Ask a smaller question.",
  PROXY_UNREADABLE: "AMC cannot use the proxy that this computer names. Nothing was sent. In the terminal, amc doctor says why.",
  PROXY_AWAY: "AMC does not reach the proxy of your company. Nothing was sent. Ask whoever looks after your network.",
  PROXY_SIGN_IN: "The proxy of your company wants a name and a password. Nothing was sent. Put them into HTTPS_PROXY in your own shell. AMC does not show or store them.",
  PROXY_REFUSES: "The proxy of your company does not let requests to this AI through. Nothing was sent. Ask whoever looks after your network.",
  CERTIFICATE_UNKNOWN: "The certificate of this AI company is not one that this computer trusts, so AMC does not connect. Nothing was sent. If your company looks into encrypted traffic, ask for its certificate file and name it in Settings, This computer.",
  CERTIFICATE_ENDED: "The certificate of this AI company has ended, so AMC does not connect. Nothing was sent. Check the date of this computer.",
  CERTIFICATE_OTHER: "The certificate that AMC got belongs to another address, so AMC does not connect. Nothing was sent. Ask whoever looks after your network.",
  AIS_BROKEN: "AMC cannot check the file .amc/ais.yaml, which says where questions for the AI companies go. So it asks no AI. An owner can put the signed file back from a copy, or type amc models address --reset to start it again.",
  AIS_UNTRUSTED: "The file .amc/ais.yaml in this folder says where questions for the AI companies go, and nobody has trusted this folder on this computer. So AMC asks no AI here. Look at the folder on the page Folders and trust it there, or type amc trust workspace.",
  OTHER_ADDRESS: "The owner of this workspace gave this AI company another address, so nothing went to the old one. Send it again: AMC then uses the new address."
} as const;
export type AiCode = keyof typeof words;
export const aiCodes = Object.keys(words) as [AiCode, ...AiCode[]];
export type AiFailure = { code: AiCode; returnsAt?: number };

export function aiWords(failure: AiFailure, plan: boolean): string {
  const text = plan && failure.code === "AI_BUSY" ? "OpenAI cannot answer at the moment. Your sign-in stays. Send it again in a minute."
    : plan && failure.code === "NO_CONTACT" ? "AMC did not get the whole answer from OpenAI. If some words arrived, they are not a finished answer. Send it again."
    : words[failure.code];
  if (failure.returnsAt === undefined) return text;
  const back = new Date(failure.returnsAt);
  // A plan can come back days later, so a time of another day carries its date.
  const day = back.toDateString() === new Date().toDateString() ? "" : "on " + back.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) + " ";
  return text + (plan ? " OpenAI says: again " : " Try again ") + day + "at " + back.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + ".";
}

/** Provider error strings are never copied into a plan failure. */
export function planFailure(status: number, raw: unknown): LlmFailure {
  const code = typeof raw === "string" ? raw : "";
  const failure = (name: AiCode, record: string) => ({ code: record, message: aiWords({ code: name }, true) });
  if (code.endsWith("usage_limit_exceeded")) return failure("PLAN_USED_UP", "QUOTA");
  if (code.endsWith("usage_unavailable") || code.endsWith("user_unavailable") || status >= 500) return failure("AI_BUSY", "SERVER");
  if (code.endsWith("context_length_exceeded")) return failure("CHAT_TOO_LONG", "CONTEXT_WINDOW_EXCEEDED");
  if (code.endsWith("unsupported_capability")) return failure("AI_CANNOT", "INVALID_REQUEST");
  if (code.endsWith("not_eligible") || code.endsWith("route_not_supported") || code.includes("scope") || status === 403)
    return failure("PLAN_NOT_ALLOWED", "AUTH");
  if (code.endsWith("invalid_user") || status === 401) return failure("SIGN_IN_AGAIN", "AUTH");
  if (status === 429) return failure("AI_BUSY", "RATE_LIMIT");
  return status === 400 ? failure("AI_CANNOT", "INVALID_REQUEST") : failure("AI_BUSY", "SERVER");
}

/** The limit that refused a question, read from the sentence of nativeBudgetAdmission.ts (tests/nativeBudgets.test.ts holds both together). */
function limitReached(message: string): AiCode | null {
  if (/^native model (request|token) budget exhausted: /.test(message)) return message.includes(" in the last minute") ? "MINUTE_LIMIT" : "DAY_LIMIT";
  if (message.includes("(unknownTokenUsage: BLOCK)")) return "SIZE_UNKNOWN";
  if (message === "daily web search budget exhausted" || message.startsWith("USD budget exhausted")) return "DAY_LIMIT";
  return message.includes("USD") ? "NO_PRICE" : null;
}

export function recordedAiFailure(plan: boolean, code: string, message: string): AiCode | null {
  switch (code) {
    case BUSY_AT_START: case RECORDS_BUSY: return code;
    case "AMC_NATIVE_BUDGET_REFUSED": return message === words.OLD_SPENDING_LIMIT ? "OLD_SPENDING_LIMIT"
      : message === words.PICTURE_LIMIT ? "PICTURE_LIMIT" : limitReached(message);
    case "AUTH": return plan ? message?.endsWith(words.PLAN_NOT_ALLOWED) ? "PLAN_NOT_ALLOWED" : "SIGN_IN_AGAIN" : "KEY_REFUSED";
    case "MISSING_CREDENTIAL": return message?.startsWith(NO_KEY) ? "KEY_PROGRAM" : null;
    case "QUOTA": return plan ? "PLAN_USED_UP" : "QUOTA";
    case "CONTEXT_WINDOW_EXCEEDED": return "CHAT_TOO_LONG";
    case "REFUSAL": return "AI_REFUSED";
    case "INVALID_REQUEST": return message?.endsWith(words.DEVICE_LENGTH) ? "DEVICE_LENGTH" : message === words.THINKING_LIMIT ? "THINKING_LIMIT" : message?.endsWith(words.SUMMARY_REFUSED) ? "SUMMARY_REFUSED" : "AI_CANNOT";
    case "TRANSPORT": case "TIMEOUT": return "NO_CONTACT";
    case "RATE_LIMIT": case "SERVER": return "AI_BUSY";
    case "PROXY_UNREADABLE": case "PROXY_AWAY": case "PROXY_SIGN_IN": case "PROXY_REFUSES":
    case "CERTIFICATE_UNKNOWN": case "CERTIFICATE_ENDED": case "CERTIFICATE_OTHER": return code;
    case "AMC_RESIDENCY_EGRESS_BLOCKED": return message?.includes(words.AIS_BROKEN) ? "AIS_BROKEN" : message?.includes(words.AIS_UNTRUSTED) ? "AIS_UNTRUSTED" : message?.includes(words.OTHER_ADDRESS) ? "OTHER_ADDRESS" : null;
    default: return null;
  }
}

/** The program supplied no accepted answer. Never quote its terminal output. */
export const helperFailures = {
  TIMEOUT:"Codex took too long. Check your usage before trying again.",
  OUTPUT_LIMIT:"The answer was too long. Ask for a shorter one.",
  PROTOCOL:"Codex did not return one complete text answer. Check your usage before trying again.",
  STOPPED:"AMC stopped this answer. Programs that Codex started may still run. Check your usage before trying again.",
  RECORD_FAILED:"AMC could not save the whole answer. Check the record before trying again."
} as const;
