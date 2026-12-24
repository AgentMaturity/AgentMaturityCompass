/**
 * What `amc chat` does when a planned answer has ended: it prints the plan whole and asks the person what happens with it.
 * The plan comes from the signed rows of that answer (src/studio/handedOver.ts), never from the words around it. The reply
 * is the next message of the chat, so an empty line does nothing, and planning ends only with "Do it".
 */
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { handedOver, type HandedOver } from "../studio/handedOver.js";
import { renderMarkdown } from "../utils/terminalMarkdown.js";

/** The plan that this answer put in front of the person, or null. Without a readable record there is none to ask about. */
export function planReady(cwd: string, sessionId: string, ending: { readonly turn?: number; readonly reason: string } | undefined): HandedOver | null {
  if (ending?.turn === undefined) return null;
  const { turn, reason } = ending;
  try {
    const handed = handedOver(cwd, readNativeSessionEvents(cwd, sessionId), [{ turn, reason }]);
    return handed?.kind === "plan" ? handed : null;
  } catch { return null; }
}

/** `next` is the next message, as if the person had typed it. */
export async function askAboutPlan(plan: HandedOver, blocked: boolean, chat: { readonly log: (line: string) => void; readonly columns: number | null;
  readonly question: (prompt: string) => Promise<string | null> }): Promise<{ readonly planMode: boolean; readonly next?: string }> {
  if (plan.text === undefined && blocked) {
    chat.log("AMC could not read the plan in its record. Type /inspect to see what is there.");
    return { planMode: true };
  }
  chat.log(plan.text === undefined ? "The answer above is the plan." : "The plan:");
  if (plan.text !== undefined) for (const line of renderMarkdown(plan.text, chat.columns)) chat.log(line);
  chat.log("1 Do it · 2 Change it · 3 Keep it and do nothing");
  const typed = (await chat.question("1, 2 or 3, or your own words> "))?.trim() ?? "";
  if (typed === "1") { chat.log("you> Do this plan."); return { planMode: false, next: "Do this plan." }; }
  if (typed !== "2") return typed === "" || typed === "3" ? { planMode: true } : { planMode: true, next: typed };
  const change = (await chat.question("What should be different? "))?.trim() ?? "";
  return change === "" ? { planMode: true } : { planMode: true, next: change };
}
