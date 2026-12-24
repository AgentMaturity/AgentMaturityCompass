/**
 * "Ask me again": the words that ask the AI to send a step once more, after a no or when nobody answered. The person sees
 * and sends them as an ordinary message. They are no yes: AMC asks about the step as it did before.
 */
import { shellStep } from "./standing/grant.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";

export const RULE_STOPPED = "A rule stopped this one. Your yes would not change that.";
const MAX_SHOWN = 300;

/** What the step was about, when it can stand in one line as it is. A changed or shortened command would ask for another step. */
function shownStep(toolName: string, rawArguments: string): string | null {
  let args: unknown;
  try { args = JSON.parse(rawArguments); } catch { return null; }
  if (args === null || typeof args !== "object" || Array.isArray(args)) return null;
  const { path, url } = args as Record<string, unknown>;
  const words = toolName === "bash" ? shellStep({ toolName, rawArguments })?.command : url ?? path;
  if (typeof words !== "string" || words.trim() === "" || words.length > MAX_SHOWN || words.includes("`")) return null;
  return visibleApprovalName(words) && secretRegions(words).length === 0 ? words : null;
}

export function againMessage(toolName: string, rawArguments: string | null): string {
  const step = rawArguments === null ? null : shownStep(toolName, rawArguments);
  return `Please try ${step === null ? "the step that did not get a yes" : "this step"} again, exactly as before${step === null ? "" : `: \`${step}\``}. You may send it again now. (AMC wrote this line for you.)`;
}
