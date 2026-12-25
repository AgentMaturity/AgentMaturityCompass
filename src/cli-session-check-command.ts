/**
 * `amc session check [chat]`: the check of `amc agent-loop verify` for one chat, said in words that a person can act on. The
 * verdict and the exit code are the ones of that command. The fingerprint in the folder never counts as confirmed by itself.
 */
import { join } from "node:path";
import type { Command } from "commander";
import chalk from "chalk";
import { verifyAgentRun, type AgentRunVerification } from "./agent/runReport.js";
import { openVaultForChats } from "./cli-session-list-commands.js";
import { agentRunExitCode, trustFromFlags } from "./cli-trust-flags.js";
import { resolveAgentId } from "./fleet/paths.js";
import { assertChatPerson, chatBy, listChats } from "./session/chatRows.js";
import { captureSessionSealStatus } from "./session/sessionSealVerification.js";
import { monitorPinStatus } from "./trust/monitorPin.js";
import { pathExists } from "./utils/fs.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { ownSentence } from "./utils/terminalMarkdown.js";
import { vaultExists, vaultStatus } from "./vault/vault.js";

const NO_CHAT = "There is no chat in this folder yet. Begin one with amc chat.";
const NOT_SHOWN = "Such a check does not show whether an answer is right.";

/** What the check found. `code` is the verdict of the technical check; only 0 is a good one. */
export function checkWords(name: string, id: string, report: Pick<AgentRunVerification, "integrityOk" | "trustRoot" | "payloadsNotEvaluated" | "erasedReferences" | "restoredAfterErasure" | "unanchoredErasureRecords" | "quarantinedSessions" | "ledgerErrors" | "sessionChainErrors" | "requests">,
  code: number, locked: boolean, admission: ReturnType<typeof monitorPinStatus>["admission"]): string[] {
  const more = `Every detail: amc agent-loop verify ${id}`, chat = `the chat “${oneLineText(name, 80)}”`;
  if (code === 0) return [`Checked: the record of ${chat} is whole, and it is signed with the key that you confirmed for this folder.`, NOT_SHOWN];
  if (locked || report.payloadsNotEvaluated?.length) return ["Not checked to the end: the words of the chats here are locked. Type the command in a terminal, where AMC asks for the passphrase, or type amc vault unlock first.", more];
  if (report.erasedReferences?.length || report.restoredAfterErasure?.length || report.unanchoredErasureRecords?.length) return [`Not checked to the end: words of ${chat} were deleted, so AMC cannot check all of it.`, more];
  if (report.quarantinedSessions?.length) return ["Not checked to the end: this folder has chats whose record broke off, and somebody set them aside.", more];
  if (report.integrityOk && !report.trustRoot.anchored) {
    if (admission !== "not-pinned") return [`Not checked to the end: the parts of the record of ${chat} fit together, but this computer does not accept the key that signed it. Look before you confirm anything: amc trust pin-monitor --status`, more];
    return [`Half checked: the parts of the record of ${chat} fit together. AMC cannot say yet who signed it, because nobody confirmed the key of this folder.`,
      "Somebody who can write in this folder could have put another record with another key here. To rule that out from now on, confirm the key once: amc trust pin-monitor", NOT_SHOWN];
  }
  // Whole and signed, and yet something about the rest of the folder stays open: that is no fault of this record.
  if (report.integrityOk) return [`Not checked to the end: AMC found no fault in the record of ${chat}, and it could not finish the check of this folder.`, more];
  const broken = [...report.ledgerErrors, ...report.sessionChainErrors, ...report.requests.flatMap(({ status, detail }) => status === "reconstructed" || detail === null ? [] : [detail])];
  return [`This record does not check out. Do not rely on ${chat} until you know why.`, ...broken.slice(0, 3).map(line => `  ${oneLineText(line, 300)}`), more];
}

export function registerSessionCheckCommand(session: Command): void {
  session.command("check [chat]").description("Check the signed record of one of your chats, the newest one when you name none.")
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action(async (typed: string | undefined, { agent }: { agent?: string }) => {
      const workspace = process.cwd();
      try {
        assertChatPerson(workspace);
        if (!pathExists(join(workspace, ".amc"))) throw new Error(NO_CHAT);
        await openVaultForChats(workspace);
        const { rows } = listChats(workspace, resolveAgentId(workspace, agent)), row = typed === undefined ? rows.find(one => one.sessionId !== null) : chatBy(rows, typed);
        if (row === undefined) throw new Error(NO_CHAT);
        const id = row.sessionId;
        if (id === null) throw new Error("Nothing was said in this chat yet, so there is nothing to check.");
        const trust = trustFromFlags({}, ["ledger-row"]);
        const { result: report, sealStatus } = await captureSessionSealStatus(workspace, id, () => verifyAgentRun(workspace, id, trust, { allowQuarantinedSessions: true, reportSubjectErasures: true }));
        const code = agentRunExitCode({ ...report, ...sealStatus ?? { legacySeals: 0, sealDowngradeChecked: false } }, trust);
        let admission: ReturnType<typeof monitorPinStatus>["admission"] = null;
        try { ({ admission } = monitorPinStatus(workspace)); } catch { /* then the key is not one that a person can confirm here */ }
        const [verdict = "", ...rest] = checkWords(row.name, id, report, code, vaultExists(workspace) && !vaultStatus(workspace).unlocked, admission);
        console.log((code === 0 ? chalk.green : chalk.yellow)(ownSentence(verdict)));
        for (const line of rest) console.log(ownSentence(line));
        process.exitCode = code;
      } catch (error) {
        console.error(chalk.red(ownSentence(oneLineText(error instanceof Error ? error.message : String(error), 1024))));
        process.exitCode = 1;
      }
    });
}
