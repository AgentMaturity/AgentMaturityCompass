import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { checkpointRootInWorkspace } from "../catalog/compiler/activate.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { interactiveOperator } from "../vault/operatorContext.js";

/** Resolve before the CLI looks for a vault or an agent in the home directory. */
export function homeFolder(command: string, cwd = process.cwd()): string | null {
  if (!["chat","menu","up","account","status","down"].includes(command) ||
      realpathSync(cwd) !== realpathSync(homedir()) || !checkpointRootInWorkspace(cwd)) return null;
  const create = ["chat","menu","up"].includes(command);
  let available: string | undefined, example: string | undefined;
  for (const name of ["AMC", "AMC-workspace"]) {
    const path = join(cwd, name);
    try {
      const folder = lstatSync(path, {throwIfNoEntry:false});
      if (!folder) { if (create) available ??= path; continue; }
      if (!folder.isDirectory() || (process.getuid && folder.uid !== process.getuid())) continue;
      if (!readdirSync(path).length) { available ??= path; continue; }
      const amc = lstatSync(join(path, ".amc"));
      if (!amc.isDirectory() || amc.uid !== folder.uid) continue;
      const kept = (name: string) => lstatSync(join(path, ".amc", name), {throwIfNoEntry:false});
      if (kept("amc.config.yaml")?.isFile()) return path;
      // The example keeps no settings here, only its own host. Without this, every start of it would look for a new folder.
      if (kept("studio-demo-host")?.isDirectory()) example ??= path;
    } catch { /* Unreadable, linked and unrelated folders stay untouched. */ }
  }
  if (example) return example;
  if (available) {
    if (!lstatSync(available, {throwIfNoEntry:false})) mkdirSync(available, {mode:0o700});
    return available;
  }
  throw new Error(create ? "AMC needs a folder of its own. ~/AMC and ~/AMC-workspace hold other things. Make an empty folder, go there and type: amc"
    : "AMC found no folder here. Type amc first, or go to your project folder.");
}

/** The nearest folder above that this person set up for AMC. The home folder and what is above it do not count. */
function folderAbove(cwd: string): string | null {
  const home = realpathSync(homedir()), here = realpathSync(cwd);
  if (here === home) return null;
  for (let at = dirname(here); at !== home && at !== dirname(at); at = dirname(at)) {
    try {
      const amc = lstatSync(join(at, ".amc"));
      if (amc.isDirectory() && (!process.getuid || amc.uid === process.getuid()) && lstatSync(join(at, ".amc/amc.config.yaml")).isFile()) return at;
    } catch { /* No AMC there, or a folder that this person cannot read. */ }
  }
  return null;
}

/** These options name a file from the folder they were typed in, so the command stays there. */
const NAMES_A_FILE = /^--(?:validation-config|extension|credentials-home|credentials-file|mcp-config|lease-file)(?:=|$)/;

/** Where the command works, or null for the folder it was typed in. A person at a terminal hears it from home, and is asked before a second AMC begins below a first one. */
export async function workFolder(command: string, cwd = process.cwd()): Promise<string | null> {
  const own = homeFolder(command, cwd), asksAi = command === "ask" || command === "review";
  const automation = asksAi || ["pass make", "pass list", "pass end"].includes(command);
  const person = (automation || (["chat","menu","up"].includes(command) && process.stdout.isTTY === true)) && interactiveOperator({ workspace: cwd }).ok;
  if (own !== null) {
    if (person && command !== "up") console.log(`You are in your home folder, so AMC works in ~/${basename(own)}. For a project, type amc in its folder.`); // amc up names its folder itself
    return own;
  }
  const above = (automation || (person && !process.argv.some(word => NAMES_A_FILE.test(word)))) && !existsSync(join(cwd, ".amc")) ? folderAbove(cwd) : null;
  if (above === null) return null;
  // With a proxy, the process that asks the AI also asks about the folder, once.
  if (asksAi && (await import("../cli/throughProxy.js")).proxyEnvironment(cwd) !== process.env) return null;
  const note = `${dirname(realpathSync(cwd)) === above ? "The" : "A"} folder above, ${oneLineText(basename(above))}, has AMC already.`;
  if (!person) {
    process.stderr.write(`${note} AMC stays in this folder.\n`);
    return null;
  }
  try {
    const { default: inquirer } = await import("inquirer");
    const ask = automation ? inquirer.createPromptModule({ input: process.stdin, output: process.stderr }) : inquirer.prompt;
    const files = asksAi ? " AMC would look for files there." : "";
    const { there } = await ask<{ there: boolean }>([{ type: "confirm", name: "there", default: true, message: `${note}${files} Work there?` }]);
    return there ? above : null;
  } catch { (automation ? process.stderr : process.stdout).write("Nothing was started.\n"); return process.exit(0); } // Ctrl+C
}
