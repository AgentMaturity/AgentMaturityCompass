import { vaultPassphraseFromEnv } from "./passphraseFile.js";
import { unlockVault, vaultStatus } from "./vault.js";
import { VAULT_LOCKED_MESSAGE } from "./vaultLockedError.js";

/** For a command that reads or saves a secret: opens the vault with the passphrase of its shell, or says how to give one. */
export function ensureVaultUnlocked(workspace: string): void {
  if (vaultStatus(workspace).unlocked) return;
  const passphrase = vaultPassphraseFromEnv();
  if (!passphrase) throw new Error(VAULT_LOCKED_MESSAGE);
  unlockVault(workspace, passphrase);
}
