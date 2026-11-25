/**
 * `amc session accept-head --reason <why>`: accept, as a person, that this workspace's evidence now ends earlier than
 * this machine last recorded. The library is src/session/ledgerHeadAcceptance.ts; this file only parses, asks and prints.
 */
import type { Command } from "commander";
import chalk from "chalk";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

const CONFIRM_WORD = "accept";

export function registerSessionHeadCommand(session: Command): void {
  session
    .command("accept-head")
    .description("Accept, as a person, that this workspace's evidence now ends earlier than this machine recorded (an older copy restored on purpose)")
    .requiredOption("--reason <text>", "why the older evidence is accepted; recorded in the signed row")
    .action(async (opts: { reason: string }) => {
      const { acceptOlderLedgerHead, describeHeadChanges } = await import("./session/ledgerHeadAcceptance.js");
      const { readTypedLine } = await import("./setup/codingAdoption.js");
      try {
        const result = await acceptOlderLedgerHead(process.cwd(), opts.reason, async changes => {
          for (const line of describeHeadChanges(changes)) console.log(line);
          console.log("Accepting means verification on this machine will no longer report the evidence after that point as removed.");
          console.log("A signed record of who accepted it, and why, is added to the evidence ledger.");
          return (await readTypedLine(`Type ${CONFIRM_WORD} to record this, or anything else to stop: `))?.trim() === CONFIRM_WORD;
        });
        if (result === null) { console.log("Nothing was written."); return; }
        console.log(chalk.green(`Recorded the acceptance as event ${escapeTerminalControls(result.eventId)}. Verification on this machine now checks from the current end of the evidence.`));
      } catch (error) {
        console.error(chalk.red(oneLineText(error instanceof Error ? error.message : String(error), 1024)));
        process.exitCode = 1;
      }
    });
}
