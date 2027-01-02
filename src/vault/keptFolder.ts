/**
 * A folder that AMC set up by itself, opened by a command while nobody sits at a terminal: a pipe, a script, an editor.
 * Only `amc ask` and `amc acp` do this. The brakes of loadLocalVaultPassphrase hold (agent mode, an agent marker, a
 * folder from elsewhere). A passphrase that a person chose stays with the person.
 */
import { readStoreKeyInKeptFolder } from "../credentials/rememberedStoreKey.js";
import { loadLocalVaultPassphrase } from "./localPassphrase.js";
import { rememberNobodyHere } from "./nobodyHere.js";
import { unlockVault, vaultOpensWith } from "./vault.js";

type KeptFolder = { readonly opened: true } | { readonly opened: false; readonly reason: "locked" | "agent-mode" | "agent-marker" | "unanchored" };

/** `told` hears each step that needed a yes and was refused. `hint` says how such a step gets a question. */
export function openKeptFolder(workspace: string, told?: (sentence: string) => void, hint?: string, env: NodeJS.ProcessEnv = process.env): KeptFolder {
  // Into a scratch environment, never this process's: the programs that AMC starts must not find it there.
  const scratch: NodeJS.ProcessEnv = { ...env, AMC_VAULT_PASSPHRASE: "" };
  const kept = loadLocalVaultPassphrase(workspace, scratch);
  if (!kept.loaded) return { opened: false, reason: kept.reason ?? "locked" };
  const passphrase = scratch.AMC_VAULT_PASSPHRASE ?? "";
  if (!vaultOpensWith(workspace, passphrase)) return { opened: false, reason: "locked" };
  unlockVault(workspace, passphrase);
  readStoreKeyInKeptFolder();
  rememberNobodyHere(workspace, told, hint);
  return { opened: true };
}

/** Why such a folder stays closed, in words that both commands use. */
export const KEPT_FOLDER_WORDS = {
  "agent-marker": "Another assistant started this command, so AMC does not open the key of this folder for it. Type the command yourself.",
  "agent-mode": "This folder is in agent mode. An owner can change that at a terminal: amc mode owner.",
  unanchored: "This folder came from another place, so AMC does not open its key by itself."
} as const;
