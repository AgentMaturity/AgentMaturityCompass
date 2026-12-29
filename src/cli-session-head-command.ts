/**
 * `amc session accept-head --reason <why>`: accept, as a person, that this workspace's evidence now ends earlier than
 * this machine last recorded. The library is src/session/ledgerHeadAcceptance.ts; this file only parses, asks and prints.
 */
import type { Command } from "commander";
import chalk from "chalk";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

const CONFIRM_WORD = "accept";

export function registerSessionHeadCommand(session: Command): void {
  session
    .command("accept-head")
    .description("Accept an older copy of this workspace's evidence or a changed workspace identity at this path (interactive terminal, vault passphrase typed)")
    .requiredOption("--reason <text>", "why the older evidence is accepted; recorded in the signed row")
    .option("--session-token-file <file>", "owner sign-in from amc approvals login, instead of typing the vault passphrase")
    .action(async (opts: { reason: string; sessionTokenFile?: string }) => {
      const { acceptOlderLedgerHead } = await import("./session/ledgerHeadAcceptance.js");
      const { readTypedLine } = await import("./setup/codingAdoption.js");
      const { promptPassphrase } = await import("./vault/vaultCli.js");
      try {
        const result = await acceptOlderLedgerHead(process.cwd(), opts.reason, async lines => {
          for (const line of lines) console.log(line);
          console.log("Accepting means verification on this machine will no longer report the evidence after that point as removed.");
          console.log("A signed record of who accepted it, how the vault was unlocked, and why, is added to the evidence ledger.");
          return (await readTypedLine(`Type ${CONFIRM_WORD} to record this, or anything else to stop: `))?.trim() === CONFIRM_WORD;
        }, opts.sessionTokenFile === undefined ? { ask: promptPassphrase } : { sessionTokenFile: opts.sessionTokenFile });
        if (result === null) { console.log("Nothing was written."); return; }
        console.log(chalk.green(`Recorded the acceptance as event ${escapeTerminalControls(result.eventId)}. Verification on this machine now checks from the current end of the evidence.`));
      } catch (error) {
        console.error(chalk.red(oneLineText(toErrorMessage(error), 1024)));
        process.exitCode = 1;
      }
    });
}
