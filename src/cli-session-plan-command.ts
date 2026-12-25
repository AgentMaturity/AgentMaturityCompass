/** `amc session plan <chat>`: which changed files the plan of a chat had named (src/studio/keptToPlan.ts). It only reads. */
import { KEPT_NOTES, keptLine, sessionKeptToPlan } from "./studio/keptToPlan.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** `sessionId`: null for a chat of the browser before its first message. src/cli-session-list-commands.ts finds the chat and checks whose it is. */
export function sayKeptToPlan(workspace: string, sessionId: string | null, json: boolean): void {
  const say = (line: string) => { console.log(escapeTerminalControls(line)); }, kept = sessionId === null ? null : sessionKeptToPlan(workspace, sessionId) ?? null;
  if (json) { say(JSON.stringify({ sessionId, plan: kept !== null, ...kept }, null, 2)); return; }
  if (kept === null) { say("In this chat no work followed a plan yet."); return; }
  say(keptLine(kept));
  for (const [title, files] of [["In the plan:", kept.named], ["Not in the plan:", kept.outside], ["Changed before there was a plan:", kept.before]] as const)
    if (files.length > 0) { say(title); for (const file of files) say(`  ${file}`); }
  if (kept.commands > 0) say(kept.commands === 1 ? "1 command ran." : `${kept.commands} commands ran.`);
  for (const note of KEPT_NOTES) say(note);
}
