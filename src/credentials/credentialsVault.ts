import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { ControlFileLockError, withControlFileLock } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { agentMarker } from "../vault/operatorContext.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { forgetStoreKey, rememberedStoreKey, rememberEnabled, rememberStoreKey, renewStoreKey, type RememberBackend } from "../vault/passphraseStore.js";
import { readSecretMountFile } from "../vault/secretMountFile.js";
import { unlockedOperatorStoreKey } from "../vault/vault.js";
import { operatorStoreKey, decryptVaultPayload, encryptVaultPayload, type VaultEnvelope, VAULT_ITERATIONS } from "../vault/vaultCrypto.js";
import { CredentialsError } from "./credentialsErrors.js";
import { parseCredentialsFile } from "./credentialsFileFormat.js";
import { assertOwnerOnly } from "./credentialsFilePermissions.js";
import { writeCredentialsFileAtomic } from "./credentialsFileWriter.js";
import { resolveCredentialsPaths, type CredentialsPaths, type CredentialsPathsInput } from "./credentialsPaths.js";
import { folderPassphrasePlace, keepStoreKey, personsStoreKey, STORE_KEY_ENV } from "./rememberedStoreKey.js";

export const CREDENTIALS_LOCK_NAME = "credentials";
const header = "AMC-CREDENTIALS-VAULT/1\n";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const LOCKED = {
  missing: "AMC's key store is closed, because AMC was started without its passphrase. Stop AMC and start it again with: amc up",
  different: "This workspace cannot open the keys saved on this computer. They are locked with the passphrase of the workspace where the first key was saved. "
    + "Open AMC in that workspace. Type amc credentials list there, then start AMC here again. If the keys stay closed, follow \"One key store, several workspaces\" "
    + "(https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/VAULT.md#one-key-store-several-workspaces).",
  named: "The key store stays closed. The passphrase in the file that AMC_CREDENTIALS_PASSPHRASE_FILE names does not open it. Put the right one into that file, then try again.",
  damaged: "AMC cannot read the keys saved on this computer, because their file is damaged. Put a copy from a backup in its place, or move the file away and save your keys again. "
    + "It is .credentials.yaml in the folder of AMC, usually ~/.config/amc."
} as const;
/** `missing` in the terminal, where no AMC runs that a person could stop. The folder can have a passphrase that AMC uses only for a person at a terminal. */
const NO_PASSPHRASE_HERE = "This command has no passphrase, so AMC's key store stays closed. Type amc in this folder once, then this command alone in your own terminal. "
  + "A script or a pipe needs a private file with the passphrase. Name that file in AMC_VAULT_PASSPHRASE_FILE.";

/** What happened and what to do, for a person: the message in the terminal, `words` on the page. */
export class CredentialVaultLockedError extends Error {
  /**
   * `missing`: AMC holds no passphrase. `different`: the one it holds, usually this workspace's own, does not open the file.
   * `named`: nor does the one that the operator put into AMC_CREDENTIALS_PASSPHRASE_FILE. `damaged`: no passphrase can open what stands in the file.
   */
  constructor(readonly passphrase: keyof typeof LOCKED) { super(passphrase === "missing" ? NO_PASSPHRASE_HERE : LOCKED[passphrase]); }
  get words(): string { return LOCKED[this.passphrase]; }
}

/** The passphrase file cannot be used. The message keeps the exact reason for the terminal and the log, and it stops every caller. */
class CredentialPassphraseFileError extends Error {
  constructor(readonly file: string, cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

const unsuitable = (message: string): CredentialsError => new CredentialsError("AMC_CREDENTIAL_FILE_UNSUITABLE", message);

/** Why the key store stays closed or takes no key, for a person on the page: what happened and what to do. Every error of the store has an answer. */
export function keyStoreWords(error: unknown): string {
  if (error instanceof CredentialVaultLockedError) return error.words;
  if (error instanceof CredentialsError) return error.message;
  if (error instanceof CredentialPassphraseFileError) return `AMC cannot open its key store, because it cannot use the passphrase file ${error.file}. `
    + "The file must be there, hold the passphrase and be readable by you alone. Put that right, then try again.";
  if (error instanceof ControlFileLockError) return "Another AMC window or command is using the key store. Nothing was changed. Try again in a moment.";
  return "AMC could not open or write its key store on this computer. Nothing was changed. "
    + "Check that the disk is not full and that you may write to its folder, then try again.";
}

function sameFile(path: string, other: string): boolean {
  if (path === other) return true;
  try {
    const first = statSync(path), second = statSync(other);
    return first.dev === second.dev && first.ino === second.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** This folder's own key. An injected environment never borrows an ambient unlocked session. */
function password(env: NodeJS.ProcessEnv, paths: CredentialsPaths) {
  const mounted = env.AMC_CREDENTIALS_PASSPHRASE_FILE?.trim();
  for (const source of [mounted, env.AMC_VAULT_PASSPHRASE_FILE?.trim()]) {
    if (source && sameFile(paths.file, source)) throw unsuitable("The key store and its passphrase must be two separate files. Name another file for the passphrase, then start AMC again.");
  }
  let phrase: string | null;
  try { phrase = mounted ? readSecretMountFile(mounted, "Credential vault passphrase") : vaultPassphraseFromEnv(env); }
  catch (error) { throw new CredentialPassphraseFileError(mounted || env.AMC_VAULT_PASSPHRASE_FILE!.trim(), error); }
  if (phrase !== null) return operatorStoreKey(phrase);
  return env === process.env ? unlockedOperatorStoreKey(process.cwd()) : null;
}

function readPrivate(path: string): string | null {
  let fd: number | undefined;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1) throw unsuitable(`The key store ${path} must be a normal file without links. Put the file itself there, then try again.`);
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.ino !== info.ino || stats.dev !== info.dev || stats.nlink !== 1)
      throw new Error("The credential vault changed while opening. Try again.");
    assertOwnerOnly({ path, kind: "file", stats });
    const bytes = readFileSync(fd);
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    finally { bytes.fill(0); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** The encrypted box in the file, or null when nothing can open it any more, for example after a disk error. */
function envelope(raw: string): VaultEnvelope | null {
  try {
    const box = JSON.parse(raw.slice(header.length)) as VaultEnvelope;
    return box.cipher.name === "aes-256-gcm" && box.kdf.iterations === VAULT_ITERATIONS && Buffer.from(box.kdf.saltB64, "base64").length === 16
      && Buffer.from(box.cipher.ivB64, "base64").length === 12 && Buffer.from(box.cipher.authTagB64, "base64").length === 16 ? box : null;
  } catch { return null; }
}

/** What stands in the encrypted file, or null when this key does not open it. */
function cleartext(raw: string, key: string | null): string | null {
  const box = key && raw.startsWith(header) ? envelope(raw) : null;
  if (!key || box === null) return null;
  try {
    const plain = decryptVaultPayload(box, key);
    try { return plain.toString("utf8"); } finally { plain.fill(0); }
  } catch { return null; }
}

interface Opened { readonly key: string; /** Made from this folder's own passphrase. */ readonly own: boolean }
/** What opened a file in this process, so that a wrong key is not tried again each time. Only for the environment of the process itself. */
const lastOpened = new Map<string, Opened>();

/**
 * Opens the encrypted file. This folder's own passphrase counts first, after a key that is known to fit; the remembered one
 * only when nothing else opens the file, and a remembered key that does not fit is dropped: it belongs to an older lock.
 * A passphrase file that the operator named (AMC_CREDENTIALS_PASSPHRASE_FILE) is the only one that counts then.
 */
function unseal(raw: string, paths: CredentialsPaths, env: NodeJS.ProcessEnv, remembered = () => personsStoreKey(paths.file, env)): Opened & { readonly text: string } {
  const own = password(env, paths), named = Boolean(env.AMC_CREDENTIALS_PASSPHRASE_FILE?.trim()), ambient = env === process.env, tried = new Set<string>();
  const fits = (key: string | null | undefined): Opened & { readonly text: string } | null => {
    if (!key || tried.has(key)) return null;
    tried.add(key);
    const text = cleartext(raw, key);
    return text === null ? null : { text, key, own: key === own };
  };
  if (envelope(raw) === null) throw new CredentialVaultLockedError("damaged");
  // This folder's own passphrase is asked for each time, so the store closes with the vault. Only a borrowed key is taken as it was.
  const last = ambient ? lastOpened.get(paths.file) : undefined;
  let opened = named ? fits(own) : fits(last?.own === false ? last.key : null) ?? fits(env[STORE_KEY_ENV]) ?? fits(own);
  if (opened === null && !named) {
    const kept = remembered();
    opened = fits(kept);
    if (opened === null && kept !== null) forgetStoreKey(paths.file);
  }
  if (opened === null) throw new CredentialVaultLockedError(own === null ? "missing" : named ? "named" : "different");
  if (ambient) lastOpened.set(paths.file, { key: opened.key, own: opened.own });
  if (opened.own && !named) keepStoreKey(paths.file, opened.key, env);
  return opened;
}

/** The key that a program of AMC without a terminal needs for this store, because this folder's own passphrase does not open it; else null. */
export function borrowedStoreKey(input: CredentialsPathsInput = {}): string | null {
  const paths = resolveCredentialsPaths(input);
  try { if (!lastOpened.has(paths.file)) openCredentialDocument(paths, process.env); } catch { return null; } // the program says why itself
  const last = lastOpened.get(paths.file);
  return last === undefined || last.own ? null : last.key;
}

/**
 * What `amc up` gives to the Studio that it starts: a remembered key that it needs, and where this folder's passphrase is
 * remembered, so that Studio can keep its key beside it. `amc up` reads it without a terminal, as it reads the passphrase of
 * the folder, but never for an AI.
 */
export function storeKeyForStudio(workspace: string): { readonly key?: string; readonly beside?: RememberBackend } {
  const env = process.env;
  if (!rememberEnabled(env) || env.AMC_CREDENTIALS_PASSPHRASE_FILE?.trim() || agentMarker(env) !== null || getMode(workspace) === "agent") return {};
  let place: RememberBackend | null = null, key: string | undefined;
  try {
    const paths = resolveCredentialsPaths({ env }), own = password(env, paths);
    place = own === null ? null : folderPassphrasePlace(workspace, own, env);
    const source = checkedSource(paths), opened = source?.startsWith(header) ? unseal(source, paths, env, () => rememberedStoreKey(paths.file, env)) : null;
    if (opened?.own === false) key = opened.key;
    else if (opened !== null && place !== null && rememberedStoreKey(paths.file, env) !== opened.key) rememberStoreKey(paths.file, opened.key, place, env);
  } catch { /* The page says why the store stays closed. It never stops the start. */ }
  return { ...(key === undefined ? {} : { key }), ...(place === null ? {} : { beside: place }) };
}

/** Refuses when no passphrase is at hand: the store then takes no key, even before its first one exists. */
export function assertCredentialPassphrase(paths: CredentialsPaths, env: NodeJS.ProcessEnv): void {
  if (password(env, paths) !== null) return;
  const source = checkedSource(paths);
  if (!source?.startsWith(header)) throw new CredentialVaultLockedError("missing");
  unseal(source, paths, env); // a key that opens the store is enough to save another one in it
}

function checkedSource(paths: CredentialsPaths) {
  try { assertOwnerOnly({ path: paths.homeDir, kind: "directory", stats: statSync(paths.homeDir) }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  return readPrivate(paths.file);
}

export function openCredentialDocument(paths: CredentialsPaths, env: NodeJS.ProcessEnv) {
  const source = checkedSource(paths);
  const text = source?.startsWith(header) ? unseal(source, paths, env).text : source ?? "";
  return { text, digest: source === null ? null : sha(source), entries: parseCredentialsFile(paths.file, text) };
}

function seal(paths: CredentialsPaths, text: string, env: NodeJS.ProcessEnv, expected: string | null) {
  if (paths.fileName.toLowerCase() === ".env" || [paths.userEnvFile, paths.projectEnvFile].some(p => p && sameFile(paths.file, p)))
    throw unsuitable("AMC encrypts its key store, so it does not use a .env file for it. Choose another file with AMC_CREDENTIALS_FILE, then start AMC again.");
  // A file that is locked already keeps its lock, also when another folder's passphrase made it.
  const before = checkedSource(paths), opened = before?.startsWith(header) ? unseal(before, paths, env) : null;
  sealWith(paths, text, () => opened === null || opened.own ? password(env, paths) : opened.key, expected);
}

/** With the credentials lock held, prove the encrypted file can be read back before replacing the original. */
function sealWith(paths: CredentialsPaths, text: string, lock: () => string | null, expected: string | null): void {
  const key = lock();
  if (!key) throw new CredentialVaultLockedError("missing");
  parseCredentialsFile(paths.file, text);
  const plain = Buffer.from(text, "utf8");
  try {
    const stored = header + JSON.stringify(encryptVaultPayload(plain, key)) + "\n";
    writeCredentialsFileAtomic(paths.file, stored, temporary => {
      const staged = readPrivate(temporary);
      if (staged !== stored || cleartext(staged, lock()) !== text)
        throw new Error("Credential vault read-back failed. The original file is unchanged.");
      const original = checkedSource(paths);
      if ((original === null ? null : sha(original)) !== expected)
        throw new Error("The credential store changed during this update. Try again.");
    });
  } finally { plain.fill(0); }
}

export function writeCredentialDocument(paths: CredentialsPaths, text: string, env: NodeJS.ProcessEnv, expected: string | null) {
  seal(paths, text, env, expected);
}

/**
 * A workspace got a new vault passphrase. When the old one locks the key store, the new one locks it from now on, and a key
 * that AMC remembers for it is renewed in its place. Says whether it was so: another workspace, or a file that the operator
 * named, can hold the lock.
 */
export function relockKeyStore(previous: string, next: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const paths = resolveCredentialsPaths({ env }), was = operatorStoreKey(previous), key = operatorStoreKey(next);
  if (was === null || key === null || env.AMC_CREDENTIALS_PASSPHRASE_FILE?.trim() || !checkedSource(paths)?.startsWith(header)) return false;
  return withControlFileLock({ root: paths.homeDir, name: CREDENTIALS_LOCK_NAME, timeoutMs: 5000, operation: () => {
    const source = checkedSource(paths), text = source === null ? null : cleartext(source, was);
    if (source === null || text === null) return false;
    sealWith(paths, text, () => key, sha(source));
    lastOpened.delete(paths.file);
    renewStoreKey(paths.file, was, key, env);
    return true;
  } });
}

/** Read-only legacy installations remain readable until their first operator unlock. Never modify .env layers. */
export function migrateOperatorCredentials(paths: CredentialsPaths = resolveCredentialsPaths(), env: NodeJS.ProcessEnv = process.env): boolean {
  const source = checkedSource(paths);
  if (!source || source.startsWith(header)) return false;
  if (parseCredentialsFile(paths.file, source).size === 0) return false;
  return withControlFileLock({ root: paths.homeDir, name: CREDENTIALS_LOCK_NAME, timeoutMs: 5000, operation: () => {
    const text = checkedSource(paths);
    if (!text || text.startsWith(header)) return false;
    if (text !== source) throw new Error("The credential store changed during this update. Try again.");
    seal(paths, text, env, sha(text));
    return true;
  } });
}
