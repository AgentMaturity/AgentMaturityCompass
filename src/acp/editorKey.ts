/** The key of the folder for `amc acp`: an editor has no terminal, so AMC cannot ask a person for the passphrase. */
import { KEPT_FOLDER_WORDS, openKeptFolder } from "../vault/keptFolder.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { AcpKeyLocked } from "./acpStartupRefusal.js";

const NAME_A_FILE = "Name a private file with it: amc editor zed --passphrase-file followed by the full path. For JetBrains, type jetbrains in place of zed.";
export const NO_TERMINAL = `An editor has no terminal, so AMC cannot ask you for the passphrase of this folder. ${NAME_A_FILE}`;

/** Before anything is served. The environment (a passphrase, or a file with it) has opened the key already, at the start of the command. */
export function openKeyForEditor(workspace: string): void {
  if (!vaultExists(workspace) || (process.env.AMC_VAULT_PASSPHRASE ?? "") !== "" || vaultStatus(workspace).unlocked) return;
  const kept = openKeptFolder(workspace, sentence => { process.stderr.write(`amc acp: ${sentence}\n`); });
  if (kept.opened) return;
  throw new AcpKeyLocked(`The key of this folder is locked, so AMC cannot sign. ${kept.reason === "locked" ? NO_TERMINAL
    : kept.reason === "unanchored" ? `${KEPT_FOLDER_WORDS.unanchored} ${NO_TERMINAL}` : KEPT_FOLDER_WORDS[kept.reason]}`);
}
