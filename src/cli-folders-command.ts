/** `amc folders`: the folders that this computer trusts. `amc folders open <number>`: AMC in one of them. The page: /console/folders. */
import { spawnSync } from "node:child_process";
import type { Command } from "commander";
import chalk from "chalk";
import { workspaceScope } from "./keys/highWater.js";
import { quietly } from "./net/companyNetwork.js";
import { trustedFolders } from "./security/workspaceTrust.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { folderIsThere, folderState, type FolderState } from "./workspaces/knownFolders.js";

interface Known extends FolderState { readonly number: number; readonly folder: string; readonly here: boolean }
const DAMAGED = "AMC cannot read its list of trusted folders. Type: amc trust workspace --repair-store";
const NONE = "You trust no folder yet. Go to a folder and type: amc trust workspace";
/** What belongs to the folder of this terminal: its password, its ports, and the word that trusts each folder. */
const OF_THIS_FOLDER = /^AMC_(?:VAULT_PASSPHRASE|TRUST_WORKSPACE|[A-Z]+_PORT)/;
const SAYS: Readonly<Record<FolderState["state"], string>> = { running: "runs", stopped: "not started", gone: "not there any more" };

function listed(): { readonly folder: string; readonly scope: string }[] {
  const folders = trustedFolders();
  if (folders === null) throw new Error(DAMAGED);
  // By name, so that a number means the same folder while nobody trusts another one.
  return [...folders].sort((one, two) => one.folder.localeCompare(two.folder));
}

function failed(error: unknown): void {
  console.error(chalk.red(escapeTerminalControls(error instanceof Error ? error.message : "AMC could not read the list of folders.")));
  process.exitCode = 1;
}

export function registerFoldersCommand(program: Command): void {
  const folders = program.command("folders").description("List the folders that AMC trusts on this computer, and which of them run")
    .option("--json", "Output as JSON")
    .action(async (opts: { readonly json?: boolean }) => {
      try {
        const here = workspaceScope(process.cwd());
        const rows: Known[] = await Promise.all(listed().map(async ({ folder, scope }, at) => ({ number: at + 1, folder, here: scope === here, ...await folderState(folder) })));
        if (opts.json) { console.log(escapeTerminalControls(JSON.stringify(rows, null, 2))); return; }
        if (rows.length === 0) { console.log(NONE); return; }
        for (const { number, folder, here: mine, state, address } of rows) {
          console.log(`${String(number).padStart(2)}  ${escapeTerminalControls(folder)}${mine ? " (this folder)" : ""}`);
          console.log(chalk.dim(`    ${SAYS[state]}${address === null ? "" : `: ${address}`}`));
        }
        console.log("Start AMC in one of them: amc folders open <number>");
        if (rows.some(({ state }) => state === "gone")) console.log("Take a folder off the list: open Settings, Folders in AMC.");
      } catch (error) { failed(error); }
    });
  folders.command("open").description("Start AMC in one of these folders, in this terminal").argument("<number>", "the number in the list of amc folders")
    .action((number: string) => {
      try {
        const chosen = /^[1-9][0-9]{0,4}$/.test(number) ? listed()[Number(number) - 1] : undefined;
        if (chosen === undefined) throw new Error("There is no folder with this number. Type amc folders for the list.");
        if (!folderIsThere(chosen.folder)) throw new Error("This folder is not there any more. Take it off the list in Settings, Folders.");
        console.log(`Folder: ${escapeTerminalControls(chosen.folder)}`);
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OF_THIS_FOLDER.test(name)));
        const done = spawnSync(process.execPath, [...quietly(env), process.argv[1]!], { cwd: chosen.folder, env, stdio: "inherit" });
        if (done.error) throw new Error("AMC could not start there.");
        process.exitCode = done.status ?? 1;
      } catch (error) { failed(error); }
    });
}
