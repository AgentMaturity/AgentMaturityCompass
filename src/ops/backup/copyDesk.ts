/**
 * Copies of the workspace that a person makes with a button (docs/BACKUPS.md). They always go into one folder of this
 * computer, so no page names a place, and AMC opens each new copy again before it says that there is one.
 */
import { mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DeletionDenied } from "../../residency/deletionGate.js";
import { StepRefusal } from "../../studio/localOwner.js";
import { sha256Hex } from "../../utils/hash.js";
import { isVaultLockedError } from "../../vault/vaultLockedError.js";
import { recordRecoverySample } from "../metrics/recoveryMetrics.js";
import { backupReplacementTrust, BackupPublicationIncompleteError, createBackupAsync, inspectBackup } from "./backupEngine.js";
import { verifyControlCheckpoints } from "./verifyBackupPayload.js";

export const COPY_PASSWORD_LENGTH = 10;
const NOTHING = "AMC made no copy.";

/** A link here may lead to another disk: only the owner of the home folder can put one there. */
export const copyFolder = (): string => join(homedir(), "AMC copies");

/** The start of the names of all copies of this folder. Two folders of one name have different ones. */
function nameStart(workspace: string): string {
  const real = realpathSync(workspace);
  return `${basename(real).replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 40)}-${sha256Hex(real).slice(0, 6)}-`;
}
const two = (value: number): string => String(value).padStart(2, "0");
/** In the time of this computer, as a person reads it: 2026-12-25-183005. */
const stamp = (now: Date): string => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;

export interface CopyCard { readonly file: string; readonly madeTs: number; readonly bytes: number }

/** The copies of this workspace in the folder, the newest first. Only names, days and sizes: nothing is opened. */
export function listCopies(workspace: string): CopyCard[] {
  const folder = copyFolder(), start = nameStart(workspace);
  let names: string[];
  try { names = readdirSync(folder); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return names.filter(name => name.startsWith(start) && name.endsWith(".amcbackup")).flatMap(file => {
    const found = statSync(join(folder, file), { throwIfNoEntry: false });
    return found?.isFile() ? [{ file, madeTs: Math.round(found.mtimeMs), bytes: found.size }] : [];
  }).sort((a, b) => b.madeTs - a.madeTs);
}

type ReadBack = { whole: true; current: boolean; files: number; madeTs: number } | { whole: false; wrongPassword: boolean };
/**
 * Opens a copy of this workspace and compares every file in it with its signed list. `current` is false for a whole copy that
 * is older than the rules and holds that count now: AMC gives such a copy back for reading only.
 */
function readBack(workspace: string, backupFile: string, passphrase: string): ReadBack {
  const { verification: { ok, errors, manifest }, files } = inspectBackup({ backupFile, passphrase, trust: backupReplacementTrust(workspace) }, "replacement");
  if (!ok || !manifest || !files) return { whole: false, wrongPassword: errors.length === 1 && errors[0]!.startsWith("payload decrypt failed") };
  recordRecoverySample(workspace, "backup", true, manifest.createdTs);
  return { whole: true, current: verifyControlCheckpoints(files, workspace).length === 0, files: manifest.files.length, madeTs: manifest.createdTs };
}

function refusal(error: unknown): StepRefusal {
  if (error instanceof StepRefusal) return error;
  if (isVaultLockedError(error) || (error instanceof Error && /vault (?:is )?locked/i.test(error.message)))
    return new StepRefusal(409, "VAULT_LOCKED", `AMC is locked, so it cannot sign. An owner opens it with the passphrase. ${NOTHING}`);
  if (error instanceof DeletionDenied) return new StepRefusal(409, "COPY_HELD", `AMC cannot read the signed list of what must not be deleted. Look at "Do not delete" first. ${NOTHING}`);
  if (error instanceof BackupPublicationIncompleteError) return new StepRefusal(409, "COPY_NOT_NOTED", "The copy is there, but AMC could not write it into its records. Make another one.");
  if (error instanceof Error && error.message.startsWith("backup inputs changed")) return new StepRefusal(409, "COPY_BUSY", `AMC was still writing records. Wait until the agents are quiet and try again. ${NOTHING}`);
  // The text of any other error can name folders, so it stays in the terminal.
  return new StepRefusal(409, "COPY_FAILED", `That did not work. Run amc backup create in a terminal to read why. ${NOTHING}`);
}

let busy = false;
/** One at a time: a copy reads the whole workspace. */
async function alone<T>(work: () => T | Promise<T>): Promise<T> {
  if (busy) throw new StepRefusal(409, "COPY_RUNNING", "AMC is still at work on another copy. Wait until it is done.");
  busy = true;
  try { return await work(); } finally { busy = false; }
}

/** Makes a locked copy with a new name and opens it again. The password goes into the lock of the file and nowhere else. */
export function makeCopy(workspace: string, password: string): Promise<CopyCard & { readonly files: number }> {
  const passphrase = password.trim();
  if (passphrase.length < COPY_PASSWORD_LENGTH) throw new StepRefusal(400, "COPY_PASSWORD_SHORT", `The password needs at least ${COPY_PASSWORD_LENGTH} letters or numbers. ${NOTHING}`);
  return alone(async () => {
    const file = `${nameStart(workspace)}${stamp(new Date())}.amcbackup`;
    let place: string;
    try {
      mkdirSync(copyFolder(), { recursive: true, mode: 0o700 });
      place = join(realpathSync(copyFolder()), file);
      if (statSync(place, { throwIfNoEntry: false })) throw new StepRefusal(409, "COPY_THERE", `There is a copy of this second already. ${NOTHING}`);
      await createBackupAsync({ workspace, outFile: place, passphrase }, { retryInputDrift: true });
    } catch (error) { throw refusal(error); }
    const back = readBack(workspace, place, passphrase);
    if (!back.whole) throw new StepRefusal(409, "COPY_UNREADABLE", `AMC made ${file} and could not read it back. Do not count on it. Look at the disk and make another one.`);
    return { file, madeTs: back.madeTs, bytes: statSync(place).size, files: back.files };
  });
}

/** The name comes from the list, so a page never says where AMC looks. */
const copyAt = (workspace: string, file: string): string | null => listCopies(workspace).some(copy => copy.file === file) ? join(copyFolder(), file) : null;

/** Whether a copy opens with this password and is whole. It changes nothing and takes nothing out of the copy. */
export function tryCopy(workspace: string, file: string, password: string): Promise<{ file: string; files: number; madeTs: number; current: boolean }> {
  const place = copyAt(workspace, file);
  if (place === null) throw new StepRefusal(404, "COPY_GONE", "This copy is not in the folder any more. Open the page again.");
  return alone(() => {
    let back: ReadBack;
    // An archive that somebody cut off throws before anything can be compared.
    try { back = readBack(workspace, place, password.trim()); } catch { back = { whole: false, wrongPassword: false }; }
    if (back.whole) return { file, files: back.files, madeTs: back.madeTs, current: back.current };
    if (back.wrongPassword) throw new StepRefusal(403, "COPY_PASSWORD_WRONG", "This is not the password of this copy.");
    throw new StepRefusal(409, "COPY_BROKEN", "This copy is damaged, or another workspace signed it. Do not count on it, and make a new one.");
  });
}
