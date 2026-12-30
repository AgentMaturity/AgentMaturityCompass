/**
 * Copies of the workspace that a person makes with a button (docs/BACKUPS.md). They always go into one folder of this
 * computer, so no page names a place, and AMC opens each new copy again before it says that there is one.
 */
import { mkdirSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DeletionDenied } from "../../residency/deletionGate.js";
import { ArchiveTimeout } from "../../security/safeTarArchive.js";
import { StepRefusal } from "../../studio/localOwner.js";
import { isWithin, physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";
import { sha256Hex } from "../../utils/hash.js";
import { isVaultLockedError } from "../../vault/vaultLockedError.js";
import { verdictExitCode, type TrustContext } from "../../trust/index.js";
import { recordRecoverySample } from "../metrics/recoveryMetrics.js";
import { backupReplacementTrust, BackupPublicationIncompleteError, createBackupAsync, inspectBackup } from "./backupEngine.js";
import { BACKUP_BUSY, backupBusy, BackupReadError, BackupSizeError, COPY_NOT_READ, couldNotLook } from "./backupLimits.js";
import { tryBeside } from "./copyWorker.js";
import { checkedCopy, type CheckedCopy } from "./verifyBackupPayload.js";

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

/** The end of the name of a copy that a plan made (copyPlan.ts). Give a copy another name, and AMC never deletes it. */
const PLANNED = "-plan.amcbackup";
export interface CopyCard { readonly file: string; readonly madeTs: number; readonly bytes: number; readonly planned: boolean }

/** The copies of this workspace in the folder, the newest first. Only names, days and sizes: nothing is opened. The page puts such a name into a command, so only plain letters count. */
export function listCopies(workspace: string): CopyCard[] {
  const folder = copyFolder(), start = nameStart(workspace);
  let names: string[];
  try { names = readdirSync(folder); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return names.filter(name => name.startsWith(start) && /^[A-Za-z0-9_.-]+\.amcbackup$/.test(name)).flatMap(file => {
    const found = statSync(join(folder, file), { throwIfNoEntry: false });
    return found?.isFile() ? [{ file, madeTs: Math.round(found.mtimeMs), bytes: found.size, planned: file.endsWith(PLANNED) }] : [];
  }).sort((a, b) => b.madeTs - a.madeTs);
}

export type OpenedCopy = CheckedCopy | { whole: false; wrongPassword: boolean };
/**
 * Opens a copy and compares every file in it with its signed list. `current` is false for a whole copy of this workspace that
 * is older than the rules and holds that count now: AMC gives such a copy back for reading only.
 */
export function openCopy({ workspace, backupFile, passphrase, trust }: { workspace: string; backupFile: string; passphrase?: string; trust: TrustContext }): OpenedCopy {
  let opened: ReturnType<typeof inspectBackup>;
  try { opened = inspectBackup({ backupFile, passphrase, trust }, "replacement"); }
  catch (error) {
    if (couldNotLook(error)) throw error;
    return { whole: false, wrongPassword: false };
  }
  const { verification: { errors, manifest, report }, files } = opened;
  if (verdictExitCode(report) === 1 || !manifest || !files) return { whole: false, wrongPassword: errors.length === 1 && errors[0]!.startsWith("payload decrypt failed") };
  return checkedCopy(manifest, files, workspace);
}

export function readBack(workspace: string, backupFile: string, passphrase?: string): OpenedCopy {
  const back = openCopy({ workspace, backupFile, passphrase, trust: backupReplacementTrust(workspace) });
  if (!("wrongPassword" in back)) recordRecoverySample(workspace, "backup", true, back.madeTs);
  return back;
}

function refusal(error: unknown): StepRefusal {
  if (error instanceof StepRefusal) return error;
  if (error instanceof ArchiveTimeout) return new StepRefusal(409, "COPY_TIMEOUT", error.advice);
  if (error instanceof BackupSizeError) return new StepRefusal(409, "COPY_TOO_LARGE", error.message);
  if (error instanceof BackupReadError) return new StepRefusal(409, "COPY_UNREADABLE", error.message);
  if (backupBusy(error)) return new StepRefusal(409, "COPY_BUSY", error instanceof BackupPublicationIncompleteError
    ? `The copy is there, but AMC could not record it. ${BACKUP_BUSY}` : BACKUP_BUSY);
  if (isVaultLockedError(error) || (error instanceof Error && /vault (?:is )?locked/i.test(error.message)))
    return new StepRefusal(409, "VAULT_LOCKED", `AMC is locked, so it cannot sign. An owner opens it with the passphrase. ${NOTHING}`);
  if (error instanceof DeletionDenied) return new StepRefusal(409, "COPY_HELD", `AMC cannot read the signed list of what must not be deleted. Look at "Do not delete" first. ${NOTHING}`);
  if (error instanceof BackupPublicationIncompleteError) return new StepRefusal(409, "COPY_NOT_NOTED", "The copy is there, but AMC could not write it into its records. Make another one.");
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

/** A new name in the folder for copies, which it makes when there is none. */
export function newPlace(workspace: string, planned = false): string {
  if (isWithin(realpathSync(workspace), physicalPathWithMissingSuffix(copyFolder()))) {
    throw new StepRefusal(409, "COPY_INSIDE", "Choose a place outside this folder with amc backup create --out ../before-update.amcbackup.");
  }
  mkdirSync(copyFolder(), { recursive: true, mode: 0o700 });
  const place = join(realpathSync(copyFolder()), `${nameStart(workspace)}${stamp(new Date())}${planned ? PLANNED : ".amcbackup"}`);
  if (statSync(place, { throwIfNoEntry: false })) throw new StepRefusal(409, "COPY_THERE", `There is a copy of this second already. ${NOTHING}`);
  return place;
}

export function assertCopyPassword(password: string, nothing: string): string {
  if (password.trim().length >= COPY_PASSWORD_LENGTH) return password.trim();
  throw new StepRefusal(400, "COPY_PASSWORD_SHORT", `The password needs at least ${COPY_PASSWORD_LENGTH} letters or numbers. ${nothing}`);
}

/** Makes a locked copy with a new name and opens it again. The password goes into the lock of the file and nowhere else. */
export function makeCopy(workspace: string, password: string, planned = false): Promise<CopyCard & { readonly files: number; readonly summary: string; readonly lacks?: number | null; readonly beforeUpdate?: boolean }> {
  const passphrase = assertCopyPassword(password, NOTHING);
  return alone(async () => {
    let place: string, made: Awaited<ReturnType<typeof createBackupAsync>>;
    try {
      place = newPlace(workspace, planned);
      made = await createBackupAsync({ workspace, outFile: place, passphrase }, { retryInputDrift: true, background: true });
    } catch (error) { throw refusal(error); }
    const file = basename(place), back = made.readBack ?? readBack(workspace, place, passphrase);
    if ("wrongPassword" in back) {
      renameSync(place, `${place}.broken`); // Off the list, so nobody and no plan counts on it.
      throw new StepRefusal(409, "COPY_UNREADABLE", `AMC could not read the whole copy. It is called ${file}.broken now. Make another copy.`);
    }
    return { file, madeTs: back.madeTs, bytes: statSync(place).size, files: back.files, summary: back.summary, planned,
      ...(planned && { lacks: back.lacks }), ...(made.beforeUpdate ? { beforeUpdate: true } : {}) };
  });
}

/** The name comes from the list, so a page never says where AMC looks. */
const copyAt = (workspace: string, file: string): string | null => listCopies(workspace).some(copy => copy.file === file) ? join(copyFolder(), file) : null;

/** Whether a copy opens with this password and is whole. It changes nothing and takes nothing out of the copy. */
export function tryCopy(workspace: string, file: string, password: string): Promise<{ file: string; files: number; madeTs: number; current: boolean; summary: string }> {
  const place = copyAt(workspace, file);
  if (place === null) throw new StepRefusal(404, "COPY_GONE", "This copy is not in the folder any more. Open the page again.");
  return alone(async () => {
    let back: OpenedCopy;
    try { back = await tryBeside({ workspace, backupFile: place, passphrase: password.trim(), trust: backupReplacementTrust(workspace) }); }
    catch (error) {
      throw error instanceof ArchiveTimeout ? refusal(error) : new StepRefusal(409, "COPY_FAILED", COPY_NOT_READ);
    }
    if (!("wrongPassword" in back)) {
      recordRecoverySample(workspace, "backup", true, back.madeTs);
      return { file, files: back.files, madeTs: back.madeTs, current: back.current, summary: back.summary };
    }
    if (back.wrongPassword) throw new StepRefusal(403, "COPY_PASSWORD_WRONG", "This is not the password of this copy.");
    throw new StepRefusal(409, "COPY_BROKEN", "This copy is damaged, or another workspace signed it. Do not count on it, and make a new one.");
  });
}
