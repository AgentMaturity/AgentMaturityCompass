/** `amc session changes [chat]`: what a chat changed in the files, line by line. `amc session commit [chat]`: a commit of them. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import chalk from "chalk";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

interface ChangesOptions { readonly answer?: string; readonly git?: boolean; readonly json?: boolean }

export function registerSessionChangesCommand(session: Command): void {
  session
    .command("changes")
    .description("Show what a chat changed in your files, line by line")
    .argument("[chat]", "the number of the chat; without it, your newest chat in this folder")
    .option("--answer <n>", "one answer alone: its number, or last")
    .option("--git", "all open changes of this Git folder instead, also those that you or a command made")
    .option("--json", "Output as JSON")
    .action(async (chat: string | undefined, opts: ChangesOptions) => {
      const print = (lines: readonly string[], data: unknown): void => { if (opts.json) console.log(escapeTerminalControls(JSON.stringify(data, null, 2))); else for (const line of lines) console.log(line); };
      try {
        const { allFiles, changesView } = await import("./session/sessionRewindChangesView.js");
        if (opts.git) {
          if (chat !== undefined || opts.answer !== undefined) throw new Error("--git shows the whole folder, so leave out the chat and --answer.");
          const { openGitChanges } = await import("./toolhub/gitChanges.js");
          const open = await openGitChanges(process.cwd());
          print(open.files.length === 0 ? ["Nothing is open in this Git folder. Every change is in a commit."] : [...allFiles(open.files), ...(open.more ? ["There are more files than AMC can list."] : [])], open);
          return;
        }
        if (opts.answer !== undefined && !/^(last|[1-9][0-9]{0,8})$/.test(opts.answer)) throw new Error("--answer takes the number of an answer, or last.");
        const { sessionChanges } = await import("./session/sessionRewindChanges.js");
        const id = await chatNamed(process.cwd(), chat);
        const changes = sessionChanges(process.cwd(), id, opts.answer === undefined ? {} : { answer: opts.answer === "last" ? "last" : Number(opts.answer) });
        print(changesView(changes, "amc session changes --git", `amc session changes ${id}`), changes);
      } catch (error) {
        console.error(chalk.red(escapeTerminalControls(error instanceof Error ? error.message : "AMC could not read the changes.")));
        process.exitCode = 1;
      }
    });
}

/** `amc session commit [chat]`: the same questions as `/commit` in the chat. */
export function registerSessionCommitCommand(session: Command, readLine?: (prompt: string) => Promise<string | null>): void {
  session
    .command("commit")
    .description("Make a Git commit of the files a chat changed; you choose the files and the words")
    .argument("[chat]", "the number of the chat; without it, your newest chat in this folder")
    .option("-m, --message <words>", "the words of the commit; without it, AMC asks")
    .action(async (chat: string | undefined, opts: { readonly message?: string }) => {
      try {
        const { commitInTerminal } = await import("./setup/chat-commands/commit.js");
        const { readTypedLine } = await import("./setup/codingAdoption.js");
        const say = (line: string): void => { console.log(escapeTerminalControls(line)); };
        await commitInTerminal(opts.message ?? "", { workspace: process.cwd(), sessionId: await chatNamed(process.cwd(), chat), say, log: say, question: readLine ?? (prompt => readTypedLine(prompt)) });
      } catch (error) {
        console.error(chalk.red(escapeTerminalControls(error instanceof Error ? error.message : "No commit was made.")));
        process.exitCode = 1;
      }
    });
}

/** `amc session checks [chat]`: the same as `/checks` in the chat. */
export function registerSessionChecksCommand(session: Command): void {
  session
    .command("checks")
    .description("Run the checks of this folder inside the fence, and show which pass")
    .argument("[chat]", "the number of the chat; without it, your newest chat in this folder")
    .action(async (chat: string | undefined) => {
      try {
        const { checksInTerminal } = await import("./setup/chat-commands/checks.js");
        const say = (line: string): void => { console.log(escapeTerminalControls(line)); };
        if (!await checksInTerminal({ workspace: process.cwd(), sessionId: await chatNamed(process.cwd(), chat), say, log: say })) process.exitCode = 1;
      } catch (error) {
        console.error(chalk.red(escapeTerminalControls(error instanceof Error ? error.message : "No check was started.")));
        process.exitCode = 1;
      }
    });
}

/** The chat that the person names as in `amc sessions list`, or the newest one. */
async function chatNamed(workspace: string, typed: string | undefined): Promise<string> {
  if (typed !== undefined) return (await import("./cli-session-list-commands.js")).recordNamed(workspace, typed);
  const [{ resolveAgentId }, { summarizeNativeSessions }] = await Promise.all([import("./fleet/paths.js"), import("./session/latestSession.js")]);
  const agent = resolveAgentId(workspace);
  const none = new Error("There is no chat in this folder yet. Start one with: amc");
  if (!["evidence.sqlite", "jsonl"].some((store) => existsSync(join(workspace, ".amc", store)))) throw none;
  let chats;
  try { chats = summarizeNativeSessions(workspace, agent); }
  catch { throw new Error("AMC could not check the record of the chats in this folder. No changes are shown. See why with: amc session verify --orphans"); }
  const newest = chats.find((row) => row.source === "native" && row.agentId === agent);
  if (newest === undefined) throw none;
  return newest.sessionId;
}
