import type { Command } from "commander";
import { looksWeekly } from "./computer/newerVersion.js";
import { connectedAis, waysOut } from "./leaves/leaves.js";
import { wentOut } from "./leaves/wentOut.js";
import { assertChatPerson } from "./session/chatRows.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { terminalPerson } from "./you/aboutYouPerson.js";

const DAY = 86_400_000, STATE = { closed: "Nothing", open: "Open", asked: "Only when you ask", unknown: "Not known" } as const;
const MAKER = "AMC sends nothing to its maker. It looks for a new version by itself only when you chose that.";
const BESIDE = "Programs beside AMC send on their own, for example Claude Code or a tool program on this computer. AMC does not see that.";

/** `amc leaves`: what can leave this computer now, and what went out (docs/WHAT_LEAVES.md). */
export function registerLeavesCommands(program: Command): void {
  program.command("leaves").description("Show what AMC sends out of this computer, and to whom").option("--json", "JSON output").action(async ({ json }: { json?: boolean }) => {
    const workspace = process.cwd();
    try {
      assertChatPerson(workspace);
      const person = terminalPerson(workspace), now = Date.now(), ways = waysOut({ workspace, env: process.env, ais: await connectedAis(workspace, person === null ? null : `session:LOCAL_USER:${person}`), weekly: looksWeekly(person, { workspace }) }, true), went = wentOut(workspace, now - 30 * DAY, now);
      const times = (count: number): string => count === 1 ? "once" : `${count} times`;
      console.log(escapeTerminalControls(json ? JSON.stringify({ ways, went }, null, 2) : [MAKER, "",
        ...ways.flatMap(({ title, state, text, places }) => [`${title}: ${STATE[state].toLowerCase()}`, `   ${text}`, ...(places.length === 0 ? [] : [`   ${places.join(", ")}`])]), "",
        "What went out in the last 30 days, as the signed records say:",
        ...(!went.known ? ["   AMC cannot check its records now. Type: amc doctor"] : went.places.length === 0 ? ["   No record says that something went out."]
          : went.places.map(({ place, times: sent, refused, last }) => `   ${place}: ${sent === 0 ? "never" : times(sent)}${refused === 0 ? "" : `, refused ${times(refused)}`}, last on ${new Date(last).toLocaleDateString("en-GB", { dateStyle: "long" })}`)),
        ...(went.more === 0 ? [] : [`   And ${went.more} more places.`]), "", BESIDE].join("\n")));
    } catch (error) {
      console.error(escapeTerminalControls(toErrorMessage(error)));
      process.exitCode = 1;
    }
  });
}
