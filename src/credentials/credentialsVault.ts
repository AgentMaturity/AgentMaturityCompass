import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { ControlFileLockError, withControlFileLock } from "../lifecycle/controlFileLock.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { readSecretMountFile } from "../vault/secretMountFile.js";
import { unlockedOperatorStoreKey } from "../vault/vault.js";
import { operatorStoreKey, decryptVaultPayload, encryptVaultPayload, type VaultEnvelope, VAULT_ITERATIONS } from "../vault/vaultCrypto.js";
import { CredentialsError } from "./credentialsErrors.js";
import { parseCredentialsFile } from "./credentialsFileFormat.js";
import { assertOwnerOnly } from "./credentialsFilePermissions.js";
import { writeCredentialsFileAtomic } from "./credentialsFileWriter.js";
import { resolveCredentialsPaths, type CredentialsPaths } from "./credentialsPaths.js";

export const CREDENTIALS_LOCK_NAME = "credentials";
const header = "AMC-CREDENTIALS-VAULT/1\n";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export class CredentialVaultLockedError extends Error {
  /** `missing`: AMC holds no passphrase. `different`: the one it holds, usually this workspace's own, does not open the file. */
  constructor(readonly passphrase: "missing" | "different") {
    super("Cannot open the credential vault. Check the original passphrase or set AMC_CREDENTIALS_PASSPHRASE_FILE to a private passphrase file.");
  }
  /** The same for a person on the page: what happened and what to do. */
  get words(): string {
    return this.passphrase === "missing"
      ? "AMC's key store is closed, because AMC was started without its passphrase. Stop AMC and start it again with: amc up"
      : "This workspace cannot open the keys saved on this computer. They are locked with the passphrase of the workspace where the first key was saved. "
        + "Open AMC in that workspace. To use the keys here too, follow \"One key store, several workspaces\" "
        + "(https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/VAULT.md#one-key-store-several-workspaces).";
  }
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

/** An injected environment never borrows an ambient unlocked session. */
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

function cleartext(raw: string, key: string | null): string {
  if (!key) throw new CredentialVaultLockedError("missing");
  if (!raw.startsWith(header)) throw new CredentialVaultLockedError("different");
  try {
    const box = JSON.parse(raw.slice(header.length)) as VaultEnvelope;
    if (box.cipher.name !== "aes-256-gcm" || box.kdf.iterations !== VAULT_ITERATIONS ||
      Buffer.from(box.kdf.saltB64, "base64").length !== 16 || Buffer.from(box.cipher.ivB64, "base64").length !== 12 ||
      Buffer.from(box.cipher.authTagB64, "base64").length !== 16) throw new Error("not a vault envelope");
    const plain = decryptVaultPayload(box, key);
    try { return plain.toString("utf8"); } finally { plain.fill(0); }
  } catch { throw new CredentialVaultLockedError("different"); }
}

/** Refuses when no passphrase is at hand: the store then takes no key, even before its first one exists. */
export function assertCredentialPassphrase(paths: CredentialsPaths, env: NodeJS.ProcessEnv): void {
  if (password(env, paths) === null) throw new CredentialVaultLockedError("missing");
}

function checkedSource(paths: CredentialsPaths) {
  try { assertOwnerOnly({ path: paths.homeDir, kind: "directory", stats: statSync(paths.homeDir) }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  return readPrivate(paths.file);
}

export function openCredentialDocument(paths: CredentialsPaths, env: NodeJS.ProcessEnv) {
  const source = checkedSource(paths);
  const text = source?.startsWith(header) ? cleartext(source, password(env, paths)) : source ?? "";
  return { text, digest: source === null ? null : sha(source), entries: parseCredentialsFile(paths.file, text) };
}

/** With the credentials lock held, prove the encrypted file can be read back before replacing the original. */
function seal(paths: CredentialsPaths, text: string, env: NodeJS.ProcessEnv, expected: string | null) {
  if (paths.fileName.toLowerCase() === ".env" || [paths.userEnvFile, paths.projectEnvFile].some(p => p && sameFile(paths.file, p)))
    throw unsuitable("AMC encrypts its key store, so it does not use a .env file for it. Choose another file with AMC_CREDENTIALS_FILE, then start AMC again.");
  const key = password(env, paths);
  if (!key) throw new CredentialVaultLockedError("missing");
  parseCredentialsFile(paths.file, text);
  const plain = Buffer.from(text, "utf8");
  try {
    const stored = header + JSON.stringify(encryptVaultPayload(plain, key)) + "\n";
    writeCredentialsFileAtomic(paths.file, stored, temporary => {
      const staged = readPrivate(temporary);
      if (staged !== stored || cleartext(staged, password(env, paths)) !== text)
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
