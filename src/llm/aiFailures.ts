import type { LlmFailure } from "./llmFailure.js";

const words = {
  PLAN_USED_UP: "Your ChatGPT plan has nothing left for this right now. OpenAI shows the details on its own page. Another AI can go on.",
  PLAN_NOT_ALLOWED: "OpenAI does not allow this account to use its plan in AMC. Use a key or another AI.",
  SIGN_IN_AGAIN: "OpenAI did not accept the sign-in. Try once more. If it stays so, sign in again.",
  AI_BUSY: "The AI cannot answer at the moment. Send it again in a minute.",
  AI_CANNOT: "This model does not take this. Leave out the picture or choose another model.",
  NO_CONTACT: "The connection to the AI broke. The words above are not a finished answer.",
  KEY_REFUSED: "The AI company did not accept this key. Check the key in Connections.",
  QUOTA: "This AI has no allowance left right now. Choose another AI.",
  OLD_SPENDING_LIMIT: "Your spending limit was signed for an older form of this request. Look at it and sign it again: amc budgets sign.",
  DEVICE_LENGTH: "This is too long for the small AI. Ask in fewer words or choose another AI.",
  DEVICE_MARK: "The small AI cannot read the signs <| . Take them out and send it again.",
  THINKING_LIMIT: "The AI used the whole length for thinking. Ask a smaller question."
} as const;
export type AiCode = keyof typeof words;
export const aiCodes = Object.keys(words) as [AiCode, ...AiCode[]];
export type AiFailure = { code: AiCode; returnsAt?: number };

export function aiWords(failure: AiFailure, plan: boolean): string {
  const text = plan && failure.code === "AI_BUSY" ? "OpenAI cannot answer at the moment. Your sign-in stays. Send it again in a minute."
    : plan && failure.code === "NO_CONTACT" ? "The connection to OpenAI broke. The words above are not a finished answer."
    : words[failure.code];
  return failure.returnsAt === undefined ? text : text + (plan ? " OpenAI says: again at " : " Try again at ")
    + new Date(failure.returnsAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + ".";
}

/** Provider error strings are never copied into a plan failure. */
export function planFailure(status: number, raw: unknown): LlmFailure {
  const code = typeof raw === "string" ? raw : "";
  const failure = (name: AiCode, record: string) => ({ code: record, message: aiWords({ code: name }, true) });
  if (code.endsWith("usage_limit_exceeded")) return failure("PLAN_USED_UP", "QUOTA");
  if (code.endsWith("usage_unavailable") || code.endsWith("user_unavailable") || status >= 500) return failure("AI_BUSY", "SERVER");
  if (code.endsWith("unsupported_capability")) return failure("AI_CANNOT", "INVALID_REQUEST");
  if (code.endsWith("not_eligible") || code.endsWith("route_not_supported") || code.includes("scope") || status === 403)
    return failure("PLAN_NOT_ALLOWED", "AUTH");
  if (code.endsWith("invalid_user") || status === 401) return failure("SIGN_IN_AGAIN", "AUTH");
  if (status === 429) return failure("AI_BUSY", "RATE_LIMIT");
  return status === 400 ? failure("AI_CANNOT", "INVALID_REQUEST") : failure("AI_BUSY", "SERVER");
}

export function recordedAiFailure(plan: boolean, code: string, message: string): AiCode | null {
  switch (code) {
    case "AMC_NATIVE_BUDGET_REFUSED": return message === words.OLD_SPENDING_LIMIT ? "OLD_SPENDING_LIMIT" : null;
    case "AUTH": return plan ? message?.endsWith(words.PLAN_NOT_ALLOWED) ? "PLAN_NOT_ALLOWED" : "SIGN_IN_AGAIN" : "KEY_REFUSED";
    case "QUOTA": return plan ? "PLAN_USED_UP" : "QUOTA";
    case "INVALID_REQUEST": return message?.endsWith(words.DEVICE_LENGTH) ? "DEVICE_LENGTH" : message === words.THINKING_LIMIT ? "THINKING_LIMIT" : "AI_CANNOT";
    case "TRANSPORT": case "TIMEOUT": return "NO_CONTACT";
    case "RATE_LIMIT": case "SERVER": return "AI_BUSY";
    default: return null;
  }
}
