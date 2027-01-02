import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { localDayStart } from "./budgets/nativeBudgetUsage.js";
import { assertChatPerson } from "./session/chatRows.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { takeOut } from "./you/takeOut.js";

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** `amc me save`: everything of the person at this terminal as one zip (docs/CHATS.md). */
export function registerTakeOutCommands(program: Command): void {
  program.commands.find(command => command.name() === "me")!.command("save [file]").description("Save your chats, the sentences about you and your settings as one zip")
    .action(async (name: string | undefined) => {
      const workspace = process.cwd(), file = resolve(name ?? `amc-me-${new Date(localDayStart(Date.now())).toLocaleDateString("sv-SE")}.zip`);
      try {
        assertChatPerson(workspace);
        if (!existsSync(join(workspace, ".amc"))) throw new Error("There is no workspace here. Go to its folder first.");
        const person = terminalPerson(workspace);
        if (person === null) throw new Error("AMC cannot check the accounts of this folder, so it does not know what is yours. Look at them with: amc user verify");
        if (existsSync(file)) throw new Error(`There is already a file ${file}. Type another name after the command.`);
        const { zip, chats, lines, settings, left } = await takeOut({ workspace, person });
        writeFileSync(file, zip, { flag: "wx", mode: 0o600 });
        console.log(escapeTerminalControls([`Saved ${file}`, `It holds ${count(chats, "chat")}, ${count(lines, "sentence")} about you and ${count(settings, "setting")}. It is not locked: whoever gets it can read it.`,
          ...(left.length === 0 ? [] : ["Not in it:", ...left.map(one => `- ${one}`)])].join("\n")));
      } catch (error) {
        console.error(escapeTerminalControls(toErrorMessage(error)));
        process.exitCode = 1;
      }
    });
}
