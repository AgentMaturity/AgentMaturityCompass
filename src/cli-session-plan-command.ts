/** `amc session plan <chat>`: which changed files the plan of a chat had named (src/studio/keptToPlan.ts). It only reads. */
import type { Command } from "commander";
import { KEPT_NOTES, keptLine, sessionKeptToPlan } from "./studio/keptToPlan.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

export function registerSessionPlanCommand(session: Command): void {
  session.command("plan <chat>")
    .description("Compare the files that a chat changed with the files that its plan named")
    .option("--json", "Output as JSON")
    .action((chat: string, opts: { json?: boolean }) => {
      const say = (line: string) => console.log(escapeTerminalControls(line));
      try {
        const kept = sessionKeptToPlan(process.cwd(), chat);
        if (kept === undefined) throw new Error("AMC found no chat with this ID here. To see your chats, type: amc sessions list");
        if (opts.json) { say(JSON.stringify({ sessionId: chat, plan: kept !== null, ...kept }, null, 2)); return; }
        if (kept === null) { say("This chat has no plan to compare with."); return; }
        say(keptLine(kept));
        for (const [title, files] of [["In the plan:", kept.named], ["Not in the plan:", kept.outside], ["Changed before there was a plan:", kept.before]] as const)
          if (files.length > 0) { say(title); for (const file of files) say(`  ${file}`); }
        if (kept.commands > 0) say(kept.commands === 1 ? "1 command ran." : `${kept.commands} commands ran.`);
        for (const note of KEPT_NOTES) say(note);
      } catch (error) {
        const why = error instanceof Error ? error.message : "AMC could not compare this chat with its plan.";
        if (opts.json) console.log(escapeTerminalControls(JSON.stringify({ sessionId: chat, error: why }, null, 2))); else console.error(escapeTerminalControls(why));
        process.exitCode = 1;
      }
    });
}
