import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { daysPage } from "./evidence/daysPage.js";
import { daysSummary } from "./evidence/daysSummary.js";
import { assertChatPerson } from "./session/chatRows.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

const today = (): string => { const now = new Date(); return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-"); };

/** `amc evidence summary`: one page about some days, to hand to somebody (docs/EVIDENCE_SUMMARY.md). */
export function registerEvidenceSummaryCommands(program: Command): void {
  program.commands.find(command => command.name() === "evidence")!.command("summary").description("Save one readable page about what happened on some days")
    .option("--from <day>", "the first day, such as 2026-12-01 (today without it)").option("--to <day>", "the last day (today without it)")
    .option("--out <file>", "where to save it").option("--json", "print the data instead of saving a page")
    .action((options: { from?: string; to?: string; out?: string; json?: boolean }) => {
      const workspace = process.cwd(), to = options.to ?? today(), from = options.from ?? to;
      try {
        assertChatPerson(workspace);
        if (!existsSync(join(workspace, ".amc"))) throw new Error("There is no workspace here. Go to its folder first.");
        const summary = daysSummary(workspace, from, to);
        if (options.json) { console.log(JSON.stringify(summary, null, 2)); return; }
        const file = resolve(options.out ?? `amc-${from}-to-${to}.html`);
        if (existsSync(file)) throw new Error(`There is already a file ${file}. Choose another name with --out.`);
        writeFileSync(file, daysPage(summary), { flag: "wx", mode: 0o600 });
        console.log(escapeTerminalControls(`Saved ${file}\nIt holds no words of chats. Read it before you hand it on.`));
      } catch (error) {
        console.error(escapeTerminalControls(toErrorMessage(error)));
        process.exitCode = 1;
      }
    });
}
