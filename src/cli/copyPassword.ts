/** The password of a copy in a terminal. Scripts name a private file in AMC_BACKUP_PASSPHRASE_FILE and are never asked. */
import inquirer from "inquirer";
import { DeletionDenied } from "../residency/deletionGate.js";
import { BACKUP_BUSY, backupBusy } from "../ops/backup/backupLimits.js";
import { COPY_PASSWORD_LENGTH } from "../ops/backup/copyDesk.js";
import { toErrorMessage } from "../utils/errors.js";
import { promptNewSecret } from "./initPassphrase.js";

const named = (env: NodeJS.ProcessEnv): boolean => Boolean(env.AMC_BACKUP_PASSPHRASE_FILE?.trim() || env.AMC_BACKUP_PASSPHRASE?.trim());

const hidden = async (message: string): Promise<string> => (await inquirer.prompt<{ value: string }>([{ type: "password", name: "value", message, mask: "*" }])).value.trim();

/** For a new copy: what the person typed twice. Undefined for a script, whose password the environment names. */
export const newCopyPassword = async (): Promise<string | undefined> =>
  named(process.env) || !process.stdin.isTTY ? undefined : promptNewSecret("Password for this copy", COPY_PASSWORD_LENGTH);

/** For a copy that is there. Undefined for a script as well. */
export const copyPassword = async (): Promise<string | undefined> => named(process.env) || !process.stdin.isTTY ? undefined : hidden("Password of this copy:");

const NOBODY = "Nobody can type a password here. Write it into a private file and name that file in AMC_BACKUP_PASSPHRASE_FILE.";

/** Whether a password is missing and nobody can type one. It has said so then. */
export function nobodyToAsk(): boolean {
  if (named(process.env) || process.stdin.isTTY) return false;
  console.error(NOBODY);
  process.exitCode = 1;
  return true;
}

/** Why a copy did not open, in words for the person who tried. */
export function inspectable(error: unknown): string {
  if (backupBusy(error)) return BACKUP_BUSY;
  if (error instanceof DeletionDenied) return "AMC cannot read the signed list of what must not be deleted, so it did nothing. Run amc legal-hold --init to see why.";
  const text = toErrorMessage(error);
  if (text.includes("payload decrypt failed")) return "The copy did not open. Either this is not its password, or the file is damaged.";
  if (text.includes("is required for encrypted backups")) return NOBODY;
  return text;
}
