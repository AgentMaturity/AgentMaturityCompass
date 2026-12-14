import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { readSecretMountFile } from "../vault/secretMountFile.js";
import { unlockedOperatorStoreKey } from "../vault/vault.js";
import { operatorStoreKey, decryptVaultPayload, encryptVaultPayload, type VaultEnvelope, VAULT_ITERATIONS } from "../vault/vaultCrypto.js";
import { parseCredentialsFile } from "./credentialsFileFormat.js";
import { assertOwnerOnly } from "./credentialsFilePermissions.js";
import { writeCredentialsFileAtomic } from "./credentialsFileWriter.js";
import { resolveCredentialsPaths, type CredentialsPaths } from "./credentialsPaths.js";

export const CREDENTIALS_LOCK_NAME = "credentials";
const header = "AMC-CREDENTIALS-VAULT/1\n";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export class CredentialVaultLockedError extends Error {}
const locked = () => new CredentialVaultLockedError("Cannot open the credential vault. Check the original passphrase or set AMC_CREDENTIALS_PASSPHRASE_FILE to a private passphrase file.");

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
    if (source && sameFile(paths.file, source)) throw new Error("Use separate files for the credential vault and its passphrase.");
  }
  const phrase = mounted ? readSecretMountFile(mounted, "Credential vault passphrase") : vaultPassphraseFromEnv(env);
  if (phrase !== null) return operatorStoreKey(phrase);
  return env === process.env ? unlockedOperatorStoreKey(process.cwd()) : null;
}

function readPrivate(path: string): string | null {
  let fd: number | undefined;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1) throw new Error("The credential vault requires a regular file with no links.");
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
  if (!key || !raw.startsWith(header)) throw locked();
  try {
    const box = JSON.parse(raw.slice(header.length)) as VaultEnvelope;
    if (box.cipher.name !== "aes-256-gcm" || box.kdf.iterations !== VAULT_ITERATIONS ||
      Buffer.from(box.kdf.saltB64, "base64").length !== 16 || Buffer.from(box.cipher.ivB64, "base64").length !== 12 ||
      Buffer.from(box.cipher.authTagB64, "base64").length !== 16) throw locked();
    const plain = decryptVaultPayload(box, key);
    try { return plain.toString("utf8"); } finally { plain.fill(0); }
  } catch { throw locked(); }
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
    throw new Error("Use a separate credentials file. AMC will never encrypt your .env in place.");
  const key = password(env, paths);
  if (!key) throw locked();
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
