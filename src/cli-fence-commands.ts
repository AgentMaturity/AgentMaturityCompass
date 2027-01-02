import type { Command } from "commander";
import { signInTerminal } from "./cli-rules-commands.js";
import { editCommandServers, serversNow } from "./rules/commandServers.js";
import { aboutSites, editCommandSites, pickedSites, siteLines, sitesNow } from "./rules/commandSites.js";
import { ListRefusal } from "./rules/listRefusal.js";
import { assertPersonAtTerminal, runPersonCommand } from "./sandbox/personCommand.js";
import { commandDownloads, emptyCommandDownloads } from "./sandbox/commandDownloads.js";
import { NoSuchChat, reachedList } from "./sandbox/egress/reachedList.js";
import { tryFence } from "./sandbox/fenceTry.js";
import { FenceStop } from "./sandbox/writeGrant.js";
import { SessionHistoryRefused } from "./session/sessionHistoryReader.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { isVaultLockedError } from "./vault/vaultLockedError.js";
import { terminalPerson } from "./you/aboutYouPerson.js";

const MARK = { worked: "ok", stopped: "ok", "not-stopped": "NOT STOPPED", unknown: "unknown" } as const;

/** `amc sandbox try`: what the fence around commands stops, with three fixed commands or with one of the person's own. `amc sandbox downloads`: what builds left. `amc sandbox reached`: which web sites commands reached. */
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

  sandbox.command("reached")
    .description("Show which web sites commands and web tools reached or wanted to reach in the last 7 days")
    .option("--session <chat>", "only one chat, by its number")
    .option("--json", "print the list as JSON", false)
    .action(({ session, json }: { session?: string; json: boolean }) => {
      try {
        const list = reachedList(process.cwd(), { sessionId: session });
        if (!list.checked) process.exitCode = 1;
        if (json) { console.log(JSON.stringify(list, null, 2)); return; }
        const day = (at: number): string => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
        console.log([list.sentence, ...list.gaps].join("\n"));
        for (const one of list.sites) console.log(`\n${escapeTerminalControls(one.site)}${one.port === 443 ? "" : `:${one.port}`}\n  ${one.what} Last on ${day(one.lastAt)}.`);
        if (list.more > 0) console.log(`\nThere were ${list.more.toLocaleString("en-US")} more.`);
        if (list.allowed.length > 0) console.log("\nWhat the signed rules allowed to commands:");
        for (const { since, sites } of list.allowed) console.log(`  Since ${day(since)}: ${sites.length === 0 ? "no web site" : escapeTerminalControls(sites.join(", "))}`);
      } catch (error) {
        if (!(error instanceof NoSuchChat || error instanceof SessionHistoryRefused)) throw error;
        console.error(error instanceof NoSuchChat ? error.message : "AMC cannot read its records now. Try again. When it stays so, run amc verify all.");
        process.exitCode = 1;
      }
    });

  const sites = sandbox.command("sites").description("Show which web sites commands may reach")
    .option("--json", "JSON output")
    .action(({ json }: { json?: boolean }) => { try { console.log(json ? JSON.stringify(sitesNow(process.cwd()), null, 2) : siteLines(sitesNow(process.cwd())).map(escapeTerminalControls).join("\n")); } catch (error) { refused(error); } });
  const change = (on: boolean) => (names: string[]) => signInTerminal({}, `sandbox sites ${on ? "add" : "remove"}`, async (workspace) => ({ edit: editCommandSites(workspace, { ...pickedSites(names), on }), tried: aboutSites }));
  sites.command("add <site...>").description("Let commands reach a web site, or a ready group: npm, python, rust, github").action(change(true));
  sites.command("remove <site...>").description("Close a web site or a ready group for commands again").action(change(false));

  const servers = sandbox.command("servers").description("Show whether commands may start servers on this computer").action(() => {
    try {
      const { on, reach, refusal } = serversNow(process.cwd());
      console.log(on ? `Commands may start servers on this computer.${reach.length > 0 ? ` They may also use these ports of other programs: ${reach.join(", ")}.` : ""}\nClose it with: amc sandbox servers off`
        : `Commands start no servers on this computer. ${refusal ?? "An owner allows it with: amc sandbox servers on"}`);
    } catch (error) { refused(error); }
  });
  const serve = (word: "on" | "off" | "add" | "remove") => (port?: string) => signInTerminal({}, `sandbox servers ${word}`, async (workspace) => ({ edit: editCommandServers(workspace, { on: word === "on" || word === "add", ...(typeof port === "string" ? { port: Number(port) } : {}) }) }));
  servers.command("on").description("Let commands start servers on this computer, for example for a test").action(() => serve("on")());
  servers.command("off").description("Let commands start no servers").action(() => serve("off")());
  servers.command("add <port>").description("Let commands also use a program that listens on this computer already, for example 5432 for a database").action(serve("add"));
  servers.command("remove <port>").description("Close this port for commands again").action(serve("remove"));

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

/** A refusal is one plain line. Every other error goes on, and so do closed keys: a person at a terminal is asked for them (src/vault/operatorContext.ts). */
function refused(error: unknown): void {
  if (!(error instanceof FenceStop || error instanceof ListRefusal) || isVaultLockedError(error.cause)) throw error;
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
