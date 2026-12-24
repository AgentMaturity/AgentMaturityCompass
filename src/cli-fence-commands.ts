import type { Command } from "commander";
import { assertPersonAtTerminal, PersonCommandRefused, runPersonCommand } from "./sandbox/personCommand.js";
import { commandDownloads, emptyCommandDownloads } from "./sandbox/commandDownloads.js";
import { tryFence } from "./sandbox/fenceTry.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { terminalPerson } from "./you/aboutYouPerson.js";

const MARK = { worked: "ok", stopped: "ok", "not-stopped": "NOT STOPPED", unknown: "unknown" } as const;

/** `amc sandbox try`: what the fence around commands stops, with three fixed commands or with one of the person's own. `amc sandbox downloads`: what builds left. */
export function registerFenceCommands(sandbox: Command): void {
  sandbox.command("try")
    .description("Try the fence around commands: three fixed tries, or a command of your own after --")
    .argument("[cmd...]", "your command, for example: amc sandbox try -- npm test")
    .action(async (words: string[]) => {
      const workspace = process.cwd(), person = terminalPerson(workspace);
      try {
        if (words.length > 0) {
          const { text, exitCode } = await runPersonCommand({ workspace, command: words.length === 1 ? words[0]! : words.map(quoted).join(" "), via: "terminal", person, ...stopWithCtrlC() });
          if (text !== "") console.log(text.split("\n").map(escapeTerminalControls).join("\n"));
          process.exitCode = exitCode ?? 1;
          return;
        }
        assertPersonAtTerminal(workspace);
        const { good, sentence, tries } = await tryFence({ workspace, person, via: "terminal" });
        for (const one of tries) console.log(`${MARK[one.result].padEnd(12)}${one.title}\n${" ".repeat(12)}${escapeTerminalControls(one.sentence)}`);
        console.log(`${tries.length > 0 ? "\n" : ""}${escapeTerminalControls(sentence)}`);
        if (!good) process.exitCode = 1;
      } catch (error) { refused(error); }
    });

  const downloads = sandbox.command("downloads")
    .description("Show how much space the downloads of commands take, such as packages of a build")
    .action(async () => {
      const { sentence, bytes, folder } = await commandDownloads(process.cwd());
      console.log(escapeTerminalControls(sentence));
      if (bytes > 0) console.log(`They lie in ${escapeTerminalControls(folder)}\nEmpty it with: amc sandbox downloads empty`);
    });
  downloads.command("empty")
    .description("Delete the downloads of commands of this folder. The next build downloads what it needs again")
    .action(async () => {
      const workspace = process.cwd();
      try {
        assertPersonAtTerminal(workspace);
        console.log(escapeTerminalControls((await emptyCommandDownloads(workspace, terminalPerson(workspace))).sentence));
      } catch (error) { refused(error); }
    });
}

/** A refusal is one plain line. Every other error goes on. */
function refused(error: unknown): void {
  if (!(error instanceof PersonCommandRefused)) throw error;
  console.error(escapeTerminalControls(error.message));
  process.exitCode = 1;
}

/** One word that the shell takes letter by letter. A single word is a whole command line, as in `sh -c`. */
const quoted = (word: string): string => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

function stopWithCtrlC(): { readonly signal: AbortSignal } {
  const stop = new AbortController();
  process.once("SIGINT", () => { stop.abort(); });
  return { signal: stop.signal };
}
