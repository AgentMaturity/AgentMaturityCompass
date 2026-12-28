/**
 * The key that opens a person's key store, remembered beside the passphrase of the folder that locked it. With it a key that
 * was saved in one folder answers in every folder of that person on this computer. What is remembered is the derived key
 * (operatorStoreKey), never a passphrase: it opens this one file and no vault.
 *
 * Written only where this folder's own passphrase opened the store and is remembered itself, by a person's command at a
 * terminal or by the Studio that a person started with `amc up`. Read by a person's command at a terminal, by `amc up`, and by
 * `amc ask` and `amc acp` in a folder that AMC set up by itself, as the passphrase of a folder is: never under an agent
 * marker, in agent mode or with AMC_VAULT_REMEMBER=0.
 */
import { loadLocalVaultPassphrase } from "../vault/localPassphrase.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { getRememberedVaultPassphrase, rememberedStoreKey, rememberEnabled, rememberStoreKey, type RememberBackend } from "../vault/passphraseStore.js";
import { operatorStoreKey } from "../vault/vaultCrypto.js";

/** AMC gives the key to a program of its own that has no terminal, as it gives it AMC_VAULT_PASSPHRASE. No program of an AI gets it. */
export const STORE_KEY_ENV = "AMC_CREDENTIALS_STORE_KEY";

/** Where this folder's passphrase is remembered, when it is the one that made `key`; else null. */
export function folderPassphrasePlace(workspace: string, key: string, env: NodeJS.ProcessEnv): RememberBackend | null {
  if (!rememberEnabled(env)) return null;
  const remembered = getRememberedVaultPassphrase(workspace, env);
  if (remembered !== null && operatorStoreKey(remembered.passphrase) === key) return remembered.backend;
  // A folder that AMC set up by itself keeps its passphrase in a private file of its own.
  const scratch: NodeJS.ProcessEnv = { ...env, AMC_VAULT_PASSPHRASE: "" };
  return loadLocalVaultPassphrase(workspace, scratch).loaded && operatorStoreKey(scratch.AMC_VAULT_PASSPHRASE ?? "") === key ? "file" : null;
}

let keptFolder = false;
/** `amc ask` or `amc acp` opened its folder without a terminal, with the passphrase that AMC keeps for it, and every brake there held (src/vault/keptFolder.ts). */
export function readStoreKeyInKeptFolder(): void { keptFolder = true; }

/** The remembered key for a person's command. An injected environment never gets it. */
export function personsStoreKey(file: string, env: NodeJS.ProcessEnv): string | null {
  return env === process.env && (keptFolder || interactiveOperator({ workspace: process.cwd(), env }).ok) ? rememberedStoreKey(file, env) : null;
}

let studioPlace: RememberBackend | null = null;
/** Studio has no terminal. `amc up` looked where this folder's passphrase is remembered and says it to this process alone. */
export function keepStoreKeyBeside(place: RememberBackend): void { studioPlace = place; }

const looked = new Set<string>();
/** This folder's own passphrase just opened the store with `key`. Looks once in each process, and never stops the work that opened the store. */
export function keepStoreKey(file: string, key: string, env: NodeJS.ProcessEnv): void {
  if (looked.has(file)) return;
  looked.add(file);
  const mine = process.env, person = env === mine && interactiveOperator({ workspace: process.cwd(), env: mine }).ok;
  if (studioPlace === null && !person) return;
  try {
    if (!rememberEnabled(mine) || rememberedStoreKey(file, mine) === key) return;
    const place = studioPlace ?? folderPassphrasePlace(process.cwd(), key, mine);
    if (place !== null) rememberStoreKey(file, key, place, mine);
  } catch { /* A disk that is full costs the next folder a question, and this one nothing. */ }
}
