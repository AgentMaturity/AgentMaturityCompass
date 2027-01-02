import { writeFileSync } from "node:fs";
import type { Command } from "commander";
import { usersConfigPath } from "./auth/authApi.js";
import { resolveAgentId } from "./fleet/paths.js";
import { chatUnreadable, ToldError, toldInTurn, withoutOwnersWords, type Told } from "./prompt/told/toldInTurn.js";
import { holdsAboutYou, toldLines, toldMarkdown } from "./prompt/told/toldText.js";
import { resolveLatestSession } from "./session/latestSession.js";
import { readNativeSessionEvents } from "./session/readNativeSessionEvents.js";
import { extractEnvelope } from "./session/sessionTypes.js";
import { toErrorMessage } from "./utils/errors.js";
import { pathExists } from "./utils/fs.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { unlockSavedForReading } from "./vault/operatorContext.js";
import { vaultStatus } from "./vault/vault.js";
import { VAULT_UNLOCK_PATHS } from "./vault/vaultLockedError.js";

/** `amc told`, and `/told` in a chat: what an AI was told for one answer (docs/WHAT_AN_AI_WAS_TOLD.md). */
export async function toldInSession(workspace: string, sessionId: string, question?: number): Promise<Told> {
  const first = readNativeSessionEvents(workspace, sessionId)[0];
  if (first === undefined) throw new Error("AMC does not find this chat. Type amc sessions list to see the chats of this folder.");
  const agentId = extractEnvelope(first.meta_json) === null ? undefined : (JSON.parse(first.meta_json) as { agentId?: unknown }).agentId;
  if (typeof agentId !== "string") throw chatUnreadable();
  await unlockSavedForReading(workspace);
  const vault = vaultStatus(workspace);
  const told = await toldInTurn(workspace, { sessionId, agentId }, question).catch((error: unknown) => {
    throw error instanceof ToldError && error.code === "CHAT_UNREADABLE" && vault.exists && !vault.unlocked
      ? new Error(`The vault is locked, so AMC cannot read this chat. ${VAULT_UNLOCK_PATHS}.`) : error;
  });
  if (told === "copied") throw new Error("AMC copied this question from an older chat. Name that chat to see what its AI was told.");
  if (told === "nothing") throw new Error("AMC asked no AI for this question.");
  // In a folder with accounts, the owner at a terminal is whoever can open the vault.
  return vault.unlocked || !pathExists(usersConfigPath(workspace)) ? told : withoutOwnersWords(told);
}

/** The number of a question that a person typed. */
export function questionNumber(words: string | undefined): number | undefined {
  if (words === undefined || words === "") return undefined;
  if (!/^[1-9]\d{0,5}$/.test(words)) throw new Error("Name a question by its number. 1 is the first question of the chat.");
  return Number(words);
}

function newest(workspace: string): string {
  const latest = resolveLatestSession({ workspace, agentId: resolveAgentId(workspace, undefined) });
  if (!latest.ok) throw new Error("AMC does not find a chat of yours to show. Type amc sessions list and name one: amc told <chat>");
  return latest.session.sessionId;
}

export function registerToldCommands(program: Command): void {
  program.command("told [chat]").description("Show what an AI was told for one answer: every part, word for word, and who wrote it")
    .option("--turn <number>", "which question of the chat, counted from 1; without it the last one").option("--words", "show the words of every part")
    .option("--out <file>", "save everything as a Markdown file").option("--json", "JSON output")
    .action(async (chat: string | undefined, { turn, words, out, json }: { turn?: string; words?: boolean; out?: string; json?: boolean }) => {
      const workspace = process.cwd();
      try {
        const { openVaultForChats, recordNamed } = await import("./cli-session-list-commands.js");
        await openVaultForChats(workspace, !json && process.stdout.isTTY === true);
        const sessionId = chat === undefined ? newest(workspace) : recordNamed(workspace, chat), told = await toldInSession(workspace, sessionId, questionNumber(turn));
        if (out !== undefined) {
          if (holdsAboutYou(told)) console.error("What AMC keeps about you stands in this file. Look at it before you pass it on.");
          writeFileSync(out, toldMarkdown(told), { flag: "wx", mode: 0o600 });
        }
        if (json) { console.log(escapeTerminalControls(JSON.stringify(told, null, 2))); return; }
        if (out !== undefined) { console.log(escapeTerminalControls(`Saved in ${out}`)); return; }
        for (const line of toldLines(told, words === true)) console.log(escapeTerminalControls(line));
        if (!words) console.log(escapeTerminalControls(`\nTo read the words: amc told ${sessionId} --turn ${told.message} --words`));
      } catch (error) {
        const there = (error as NodeJS.ErrnoException).code === "EEXIST";
        console.error(escapeTerminalControls(there ? `There is a file with the name ${out} already. Choose another name.` : toErrorMessage(error)));
        process.exitCode = 1;
      }
    });
}
