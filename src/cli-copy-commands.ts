/** `amc backup list` and `amc backup open`: the copies that lie on this computer, and the files out of one (docs/BACKUPS.md). */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import inquirer from "inquirer";
import { openKey } from "./cli/ask/askRun.js";
import { AskRefusal } from "./cli/ask/askWords.js";
import { copyPassword, inspectable, newCopyPassword, nobodyToAsk } from "./cli/copyPassword.js";
import { copyFolder, listCopies, newPlace, openCopy, readBack, type OpenedCopy } from "./ops/backup/copyDesk.js";
import { readContainedStream } from "./utils/containedFs.js";
import { boundedRead } from "./utils/boundedRead.js";
import { realWorkspace } from "./ops/backup/backupDeletion.js";
import { BackupReadError, COPY_NOT_READ, couldNotLook } from "./ops/backup/backupLimits.js";
import { ArchiveTimeout } from "./security/safeTarArchive.js";
import type { TrustContext } from "./trust/index.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { interactiveOperator } from "./vault/operatorContext.js";
import { keysetDeclared } from "./keys/keyset.js";
import { previewBackup } from "./ops/backup/beforeUpdate.js";
import { defaultChatVaultDeps } from "./setup/nativeChatVault.js";
import { vaultPassphraseFromEnv } from "./vault/passphraseFile.js";
import { vaultExists, vaultOpensWith } from "./vault/vault.js";

const out = (line: string): void => { console.log(escapeTerminalControls(line)); };
const wrong = (line: string): void => { console.error(escapeTerminalControls(line)); process.exitCode = 1; };

function list(opts: { json?: boolean }): void {
  const folder = copyFolder(), copies = listCopies(process.cwd());
  if (opts.json) { out(JSON.stringify({ folder, copies }, null, 2)); return; }
  if (copies.length === 0) { out(`There is no copy of this workspace in ${folder}. To make one: amc backup create`); return; }
  out(`Copies of this workspace in ${folder}`);
  for (const { file, madeTs, bytes } of copies) out(`  ${new Date(madeTs).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}  ${(bytes / 1_000_000).toFixed(1)} MB  ${file}`);
  out("To see whether one opens: amc backup try <name>. To read its files: amc backup open <name>");
}

/** A name from the list, or a path to a copy anywhere. */
export const placeOf = (file: string): string => {
  const named = join(copyFolder(), file);
  return !existsSync(resolve(file)) && basename(file) === file && existsSync(named) ? named : resolve(file);
};

/** The folder that a command about copies works in. Its keys open under one name, so a link to it is no second one. */
export const folderOf = (workspace?: string): string => {
  const given = resolve(workspace ?? process.cwd());
  return existsSync(given) ? realWorkspace(given) : given;
};

const LOCKED = "This folder is locked and nobody is at a terminal. Type the command in a terminal, or name a private file with the passphrase in AMC_VAULT_PASSPHRASE_FILE.";
/** AMC writes into its records what it does with a copy, and signs that with the key of this folder. */
export async function opensKey(workspace: string): Promise<boolean> {
  try {
    await openKey(workspace, interactiveOperator({ workspace }).ok, () => { throw new AskRefusal(LOCKED); });
    return true;
  } catch (error) {
    if (!(error instanceof AskRefusal)) throw error;
    wrong(error.message);
    return false;
  }
}

/** Why `amc backup restore` is no pass, and what the person can do in the folder that is there now. */
export function restoredButOpen({ restoredTo, ledger, warnings }: { restoredTo: string; ledger: { status: string; older?: boolean }; warnings: readonly string[] }): string {
  if (ledger.older) return `This computer saw newer records in that folder than the copy holds.\nDid you bring back an older copy yourself? Then go to ${restoredTo} and type: amc session accept-head --reason "I brought back an older copy"`;
  // Confirming the key in the folder would first update records that keep their earlier format.
  const step = ledger.status !== "monitor-key-not-pinned" ? "Inspect it; a person who accepts it can rerun with --accept-ledger-failure."
    : warnings.some(line => line.includes("keep their earlier format"))
      ? "Set AMC_EXPECTED_MONITOR_FINGERPRINT to the number of its monitor key that you saved, then restore the copy into a new folder."
      : `Nobody confirmed the key of this folder on this computer. To do it, go to ${restoredTo} and type: amc trust pin-monitor`;
  return `The restored copy's ledger is not verified (${ledger.status}), so the restore is not a pass. ${step}`;
}

/** What a whole copy shows as well: a chat that was still open while AMC made the copy. */
const EXPECTED = /^Session \S+ missing seal$/;

/** Whose key signed the copy. Null when nothing more happens: AMC said why. */
async function signerOf(backupFile: string, workspace: string, unasked: string, pubkey?: string): Promise<{ own: boolean; trust: TrustContext } | null> {
  const { printBackup, backupReplacementTrust } = await import("./ops/backup/backupEngine.js");
  const { loadTrustContext } = await import("./trust/trustContext.js");
  let manifest: ReturnType<typeof printBackup>;
  try { manifest = printBackup(backupFile); }
  catch (error) { wrong(couldNotLook(error) ? COPY_NOT_READ : "This file is not a copy that AMC made, or it is damaged."); return null; }
  const key = manifest.signing.auditorFingerprint;
  if (manifest.workspace.pathHint === realpathSync(workspace)) {
    const trust = backupReplacementTrust(workspace);
    if (trust.explicitPins.some(pin => pin.keyId === key)) return { own: true, trust }; // A folder that somebody set up again in this place has other keys.
  }
  if (pubkey) return { own: false, trust: loadTrustContext({ pubkey: { path: resolve(pubkey), purposes: ["artifact-seal"] } }) };
  if (!process.stdin.isTTY) { wrong(`Another workspace signed this copy. ${unasked}`); return null; }
  out(`Another workspace signed this copy, with the key ${key}. AMC cannot tell whose it is.`);
  const { go } = await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", default: false, message: "Is it yours, and do you want to read it?" }]);
  if (!go) { out("AMC took nothing out of the copy."); return null; }
  return { own: false, trust: loadTrustContext({ allowUnpinned: true }) };
}

async function open(file: string, opts: { to?: string; pubkey?: string }): Promise<void> {
  const backupFile = placeOf(file), workspace = process.cwd();
  if (!existsSync(backupFile)) return wrong(`There is no file ${backupFile}. To see the copies of this folder: amc backup list`);
  const signer = await signerOf(backupFile, workspace, "Name its public key with --pubkey <file>.", opts.pubkey);
  if (!signer || nobodyToAsk() || !await opensKey(workspace)) return;
  const { restoreBackup } = await import("./ops/backup/backupEngine.js"), { trust } = signer;
  const passphrase = await copyPassword();
  const toDir = resolve(opts.to ?? join(dirname(backupFile), `${basename(backupFile).replace(/\.amcbackup$/i, "")}-files`));
  if (existsSync(toDir)) return wrong(`${toDir} is there already. AMC writes over nothing. Name a new folder with --to <folder>.`);
  try {
    const { restoredTo, ledger, report, warnings } = await restoreBackup({ workspace, backupFile, toDir, passphrase, trust, readingOnly: true });
    out(`The files of the copy are in ${restoredTo}. They are for reading: do not start AMC there.`);
    if (!report.trusted) out("AMC could not check whose key signed the copy.");
    const { locked = 0, checkedBefore = false } = ledger, unseen = locked > 0 && !checkedBefore;
    if (locked > 0) {
      out("The words of the chats in it stay locked. They open only with the passphrase of the workspace that was copied.");
      out(unseen ? `AMC could not check ${locked === 1 ? "the text that stays" : `the ${locked} texts that stay`} locked.` : "AMC checked them when it made the copy.");
    }
    const unpinned = ledger.status === "monitor-key-not-pinned" && ledger.errors.every(line => line.startsWith("Not clean enough to rely on (monitor-key-not-pinned):"));
    const sound = ledger.ok || unpinned || (ledger.errors.length > 0 && ledger.errors.every(line => EXPECTED.test(line)));
    if (!sound || warnings?.some(line => /^(?:ops policy invalid|transparency:|merkle:)/.test(line))) {
      return wrong("Some records in the copy do not fit together. What AMC found is in .amc/RESTORE_WARNING.txt in that folder.");
    }
    const records = unseen ? "The other records" : "The records";
    if (!unpinned) return out(`${records} in it fit together.`);
    out(`${records} fit together. AMC checked them with the key inside the copy.`);
    out("To confirm that key, run amc trust pin-monitor in the original folder and compare with your saved fingerprint.");
  } catch (error) { wrong(inspectable(error)); }
}

/** The shared CLI hook must not open a version 1 vault just to read or copy it. */
export function readsBackupSource(path: string, workspace: string): boolean {
  return path === "backup preview" || path === "backup verify" || (path === "backup create" && !keysetDeclared(workspace));
}

/** A saved passphrase that opens the keys in `folder`, after an explicit yes, else what the person types. `place`: where the folder stands, or will stand. */
async function phraseOf(folder: string, place: string, deps: ReturnType<typeof defaultChatVaultDeps>, use: string): Promise<string | null> {
  const opens = (phrase: string) => deps.opensWith(folder, phrase);
  const saved = deps.remembered(place);
  const remembered = saved !== null && opens(saved);
  const phrase = remembered ? saved : readContainedStream(folder, ".amc/local-vault-passphrase", (fd, stat) => {
    if (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())) return null;
    return boundedRead(fd, 4096).toString("utf8").trim();
  });
  if (!phrase || (!remembered && !opens(phrase))) return deps.ask(folder, opens);
  const where = remembered ? "this computer" : ".amc/local-vault-passphrase";
  const { useSaved } = await inquirer.prompt<{ useSaved: boolean }>([{ type: "confirm", name: "useSaved", default: false,
    message: `Use the passphrase from ${where} to ${use}?` }]);
  return useSaved ? phrase : null;
}

/** Older vaults have no machine keyset. A saved phrase may sign only this private copy, after an explicit yes. */
async function earlierPhrase(workspace: string): Promise<string | null> {
  const deps = defaultChatVaultDeps("AMC signs this copy");
  if (!deps.operator(workspace)) return null;
  const phrase = await phraseOf(workspace, workspace, deps, "sign this copy");
  return deps.operator(workspace) ? phrase : null;
}

/** For `amc backup restore`: the keys in the copy open with the passphrase that the copied folder had then, not with that of the folder in --workspace. */
export const copiedPhrase = (workspace: string, toDir: string) => async (stage: string): Promise<string> => {
  const given = vaultPassphraseFromEnv(), person = interactiveOperator({ workspace });
  if (given !== null && vaultOpensWith(stage, given)) return given;
  if (!person.ok) {
    throw new Error(`AMC put nothing back. ${process.env.AMC_VAULT_PASSPHRASE ? "AMC_VAULT_PASSPHRASE" : "AMC_VAULT_PASSPHRASE_FILE"} does not open the copied folder, and nobody is at a terminal. `
      + "Type the command in a terminal, or use a --workspace folder with the same passphrase as the copied one.");
  }
  const phrase = await phraseOf(stage, resolve(toDir), defaultChatVaultDeps("not the password of the copy", "the copied folder"), "open the copied folder");
  if (phrase === null) throw new Error("AMC put nothing back. The copied folder stayed locked.");
  return phrase;
};

async function create(opts: { workspace?: string; out?: string }): Promise<void> {
  const workspace = folderOf(opts.workspace);
  if (!vaultExists(workspace)) return wrong(`AMC is not set up in ${workspace}. Go to the folder of your workspace, or name it with --workspace <folder>.`);
  let vaultPhrase: string | undefined;
  if (keysetDeclared(workspace)) {
    if (!await opensKey(workspace)) return;
  } else {
    vaultPhrase = vaultPassphraseFromEnv() ?? await earlierPhrase(workspace) ?? undefined;
    if (!vaultPhrase) return wrong(interactiveOperator({ workspace }).ok ? "AMC made no copy. The folder stayed locked." : LOCKED);
  }
  const passphrase = await newCopyPassword();
  const { createBackupAsync } = await import("./ops/backup/backupEngine.js");
  const made = await createBackupAsync({ workspace, outFile: opts.out ?? newPlace(workspace), passphrase }, { retryInputDrift: true, vaultPhrase });
  const back = made.readBack ?? readBack(workspace, made.outFile, passphrase);
  if ("wrongPassword" in back) throw new BackupReadError();
  if (made.beforeUpdate) out("AMC kept the folder unchanged. The signed copy itself is the record.");
  out(`Backup created: ${made.outFile}`);
  out(`backupId=${made.backupId}`);
  say(back);
}

function say(back: OpenedCopy, own = true): void {
  if ("wrongPassword" in back) return wrong(back.wrongPassword ? "This is not the password of this copy." : "AMC cannot read this copy back: it is damaged. Do not count on it.");
  const date = new Date(back.madeTs).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  out(back.whole ? `The copy of ${date} is whole.` : back.summary);
  out(`AMC opened it and compared all ${back.files} files.`);
  if (!own) out("AMC could not check whose key signed the copy.");
  else if (!back.current) out("It is older than the rules or holds that count now, so AMC gives its files back for reading only: amc backup open <name>");
}

async function tryOne(file: string): Promise<void> {
  const place = placeOf(file), workspace = process.cwd();
  if (!existsSync(place)) return wrong(`There is no file ${place}. To see the copies of this folder: amc backup list`);
  const signer = await signerOf(place, workspace, "Check it with its public key: amc backup verify <copy> --pubkey <file>");
  if (!signer || nobodyToAsk() || !await opensKey(workspace)) return;
  const passphrase = await copyPassword();
  // What this folder remembers about its own copies says nothing about the copy of another one.
  try { say(signer.own ? readBack(workspace, place, passphrase) : openCopy({ workspace, backupFile: place, passphrase, trust: signer.trust }), signer.own); }
  catch (error) { wrong(error instanceof ArchiveTimeout ? error.advice : couldNotLook(error) ? COPY_NOT_READ : inspectable(error)); }
}

export function registerCopyCommands(backup: Command): void {
  backup.command("preview").description("List the files selected for a copy without changing the folder")
    .option("--workspace <dir>", "the workspace to copy")
    .action((opts: { workspace?: string }) => {
      const files = previewBackup(resolve(opts.workspace ?? process.cwd()));
      out(`AMC would copy ${files.length} files.`);
      for (const file of files) out(file);
    });
  backup.command("create").description("Create signed encrypted backup bundle")
    .option("--workspace <dir>", "the workspace to copy; without it, the folder you are in")
    .option("--out <file>", "where the copy goes; without it, a new name in the folder AMC copies in your home folder")
    .action(async (opts: { workspace?: string; out?: string }) => {
      try { await create(opts); }
      catch (error) {
        // A whole sentence names its own next step. Only the bare words of a fault need one.
        const why = inspectable(error);
        wrong(why.endsWith(".") ? why : `${why}. Check the folder and passwords, then try again with a new file outside this folder.`);
      }
    });
  backup.command("try").description("See whether a copy of this workspace opens and is whole").argument("<file>", "a name from amc backup list, or a path to a copy").action(tryOne);
  backup.command("list").description("List the copies of this workspace on this computer").option("--json", "print JSON", false).action(list);
  backup.command("open").description("Take the files out of a copy into a new folder, to read them")
    .argument("<file>", "a name from amc backup list, or a path to a copy")
    .option("--to <folder>", "a new folder for the files; without it, one beside the copy")
    .option("--pubkey <file>", "the public key of the workspace that signed the copy")
    .action(open);
}
