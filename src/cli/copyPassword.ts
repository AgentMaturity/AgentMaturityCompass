/** The password of a copy in a terminal. Scripts name a private file in AMC_BACKUP_PASSPHRASE_FILE and are never asked. */
import inquirer from "inquirer";
import { DeletionDenied } from "../residency/deletionGate.js";
import { promptNewSecret } from "./initPassphrase.js";

const named = (env: NodeJS.ProcessEnv): boolean => Boolean(env.AMC_BACKUP_PASSPHRASE_FILE?.trim() || env.AMC_BACKUP_PASSPHRASE?.trim());

/** What the person typed, undefined when the environment names a password, null when nobody can be asked (it has said so). */
export async function promptCopyPassword(neu = 0): Promise<string | undefined | null> {
  if (named(process.env)) return undefined;
  if (!process.stdin.isTTY) {
    console.error("Nobody can type a password here. Write it into a private file and name that file in AMC_BACKUP_PASSPHRASE_FILE.");
    process.exitCode = 1;
    return null;
  }
  if (neu > 0) return promptNewSecret("Password for this copy", neu);
  const { value } = await inquirer.prompt<{ value: string }>([{ type: "password", name: "value", message: "Password of this copy:", mask: "*" }]);
  return value;
}

/** Why a copy did not open, in words for the person who tried. */
export function inspectable(error: unknown): string {
  if (error instanceof DeletionDenied) return "Something here must not be deleted now, so AMC does not work with old copies. An owner ends that in Settings, Records and copies.";
  const text = error instanceof Error ? error.message : String(error);
  if (text.includes("payload decrypt failed")) return "The copy did not open. Either this is not its password, or the file is damaged.";
  return text;
}
