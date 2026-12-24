/** `amc pass`: an owner gives a program of their own a pass that can only read (docs/PROGRAM_PASS.md). */
import { userInfo } from "node:os";
import { StepRefusal } from "../studio/localOwner.js";
import { endPass, listPasses, makePass, PASS_HEADER, type PassActor, type ShownPass } from "../studio/programPass.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { askToUnlockForSigning, confirmRememberedUnlock, interactiveOperator } from "../vault/operatorContext.js";
import { unlockWithRememberedPassphrase } from "../vault/passphraseStore.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { goToFolder, openKey } from "./ask/askRun.js";
import { AskRefusal } from "./ask/askWords.js";

export interface MakeOptions { readonly name: string; readonly days: string; readonly from?: readonly string[]; readonly json?: boolean }
export interface PassHost { readonly write: (line: string) => void; readonly error: (line: string) => void; readonly fail: () => void }

export const passHost: PassHost = { write: line => { console.log(line); }, error: line => { console.error(line); }, fail: () => { process.exitCode = 1; } };
const NOBODY = "This folder is locked and nobody is at a terminal. Type the command in a terminal, or name a private file with the passphrase in AMC_VAULT_PASSPHRASE_FILE.";
const LOCKED = "The key of this folder stayed locked, so AMC changed nothing. AMC signs the list of passes with it.";
const NO_FOLDER = "AMC is not set up in this folder yet. Type amc here first.";
const day = (ts: number): string => new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * A pass outlives the command, so a passphrase that AMC keeps signs it only after a yes, as for `amc lease issue`. The
 * program asked that already for the folder where the command was typed. In the home folder AMC works in another one.
 */
async function openForPass(folder: string, typedIn: string, path: string): Promise<void> {
  const named = [process.env.AMC_VAULT_PASSPHRASE, process.env.AMC_VAULT_PASSPHRASE_FILE].some(value => (value ?? "").trim() !== "");
  if (named || !interactiveOperator({ workspace: folder }).ok) { await openKey(folder, false, () => { throw new AskRefusal(NOBODY); }); return; }
  if (folder !== typedIn) {
    unlockWithRememberedPassphrase(folder);
    await confirmRememberedUnlock(folder, path);
    await askToUnlockForSigning(folder, path);
  }
  if (!vaultStatus(folder).unlocked) throw new AskRefusal(LOCKED);
}

async function inFolder(host: PassHost, change: string | null, step: (folder: string, actor: PassActor) => Promise<void> | void): Promise<void> {
  try {
    const typedIn = process.cwd();
    goToFolder(() => interactiveOperator({ workspace: process.cwd() }).ok);
    const folder = process.cwd();
    if (!vaultExists(folder)) throw new AskRefusal(NO_FOLDER);
    if (change !== null) await openForPass(folder, typedIn, change);
    await step(folder, { by: "terminal", username: userInfo().username });
  } catch (error) {
    if (!(error instanceof AskRefusal) && !(error instanceof StepRefusal)) throw error;
    host.error(error.message);
    host.fail();
  }
}

/** The pass alone goes to the output, so that it can go into a file. Everything else goes to the error output. */
export const runPassMake = (opts: MakeOptions, host: PassHost = passHost): Promise<void> => inFolder(host, "pass make", async (folder, actor) => {
  const made = await makePass(folder, { name: opts.name, days: /^\d{1,4}$/.test(opts.days) ? Number(opts.days) : 0, from: opts.from ?? [] }, actor);
  if (opts.json) { host.write(JSON.stringify({ name: opts.name, pass: made.pass, header: PASS_HEADER, lastTs: made.lastTs, from: opts.from ?? [] })); return; }
  host.write(made.pass);
  host.error(`This is the pass ${opts.name}. AMC shows it only now, so keep it in a private place. It can only read, and it ends on ${day(made.lastTs)}.`);
  host.error(`Your program sends it in the header ${PASS_HEADER}. Guide: docs/PROGRAM_PASS.md`);
});

const row = (pass: ShownPass): string => [pass.name, pass.ended ? "ended" : `until ${day(pass.lastTs)}`, pass.usedTs === null ? "never used" : `last used ${day(pass.usedTs)}`,
  pass.from.length === 0 ? "no web page" : pass.from.join(" "), `made by ${escapeTerminalControls(pass.madeBy)}`].join(", ");

export const runPassList = (opts: { readonly json?: boolean }, host: PassHost = passHost): Promise<void> => inFolder(host, null, folder => {
  const passes = listPasses(folder);
  if (opts.json) host.write(JSON.stringify({ passes }));
  else if (passes.length === 0) host.error("No program has a pass. Make one with: amc pass make --name report");
  else for (const pass of passes) host.write(row(pass));
});

export const runPassEnd = (name: string, host: PassHost = passHost): Promise<void> => inFolder(host, "pass end", async (folder, actor) => {
  await endPass(folder, name, actor);
  host.error(`The pass ${escapeTerminalControls(name)} has ended. No program can use it any more.`);
});
