/**
 * One consistent reading of the three file-backed layers.
 *
 * The process environment is not in here, and that omission is the design. Env
 * is read live on every resolve — it is already in memory, it costs nothing,
 * and it is the layer most likely to change under a running process (a rotated
 * key exported into a supervisor, an operator's `unset`). Snapshotting it would
 * reintroduce exactly the staleness this seam exists to remove, and would make
 * the "re-judge shadowing after queuing" rule unimplementable, since the write
 * queue would re-judge against the same cached copy it was queued under.
 *
 * The file layers, by contrast, cost a syscall each and change rarely, so they
 * are read as a set and swapped in atomically. A snapshot is all-or-nothing on
 * purpose: half-applied layers would let a reload that failed on the second
 * file leave the first one's values live.
 */
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { CredentialVaultLockedError, openCredentialDocument } from "./credentialsVault.js";
import type { CredentialsPaths } from "./credentialsPaths.js";
import { readDotenvLayer } from "./dotenvLayer.js";
import type { CredentialLayer } from "./credentialResolution.js";
import { opensPasswordStore } from "../utils/providerKeys.js";

/**
 * HL-24: why a project `.env` that exists was left out of a reading. `not-admitted`: the caller's folder-trust check said
 * no, or threw. `no-check`: the caller supplied no check, so nothing vouches for the folder.
 */
export type ProjectEnvSkip = "not-admitted" | "no-check";

/** HL-24: the caller's verdict on whether a folder's own files may load; this module never decides folder trust itself. */
export type ProjectEnvAdmitted = (projectDir: string) => boolean;

export interface CredentialsSnapshot {
  /** The AMC-owned store. */
  readonly file: ReadonlyMap<string, string>;
  readonly projectEnv: ReadonlyMap<string, string>;
  readonly userEnv: ReadonlyMap<string, string>;
  /** When these readings were taken, for diagnostics that must not show values. */
  readonly loadedAt: string;
  /** Whether the AMC-owned file existed at read time. */
  readonly filePresent: boolean;
  /** Set when a project `.env` exists but was not read, so a refusal can say so; null otherwise. */
  readonly projectEnvSkipped: ProjectEnvSkip | null;
  /** Why the AMC-owned file stayed closed, when the caller allowed a start without it (`file` is then empty); null otherwise. */
  readonly locked: CredentialVaultLockedError | null;
}

function emptyMap(): ReadonlyMap<string, string> {
  return new Map<string, string>();
}

/** What a store holds that has read nothing, for a run that needs no key. */
export const NOTHING_READ: CredentialsSnapshot = Object.freeze({ file: emptyMap(), projectEnv: emptyMap(), userEnv: emptyMap(),
  loadedAt: new Date().toISOString(), filePresent: false, projectEnvSkipped: null, locked: null });

/**
 * Takes a fresh reading of every file-backed layer.
 *
 * Throws on any failure of the AMC-owned file — bad permissions, unparsable
 * YAML, an unreadable path. The caller decides what to do with the throw: at
 * boot it propagates, on reload the previous snapshot is kept. That decision
 * does not belong here, because a loader that swallowed the error would make
 * "the last good snapshot survived" indistinguishable from "the file is now
 * empty". `allowLocked` is no exception to that: a file that stays locked is
 * then reported in `locked`, not taken for an empty one.
 */
export function loadCredentialsSnapshot(paths: CredentialsPaths, includeDotenv = true, projectEnvAdmitted?: ProjectEnvAdmitted,
  env: NodeJS.ProcessEnv = process.env, allowLocked = false): CredentialsSnapshot {
  const owned = openOwnedFile(paths, env, allowLocked);
  const project = readProjectLayer(paths.projectEnvFile, includeDotenv, projectEnvAdmitted);
  return Object.freeze({
    file: owned.entries,
    projectEnv: project.entries,
    userEnv: includeDotenv ? readDotenvLayer(paths.userEnvFile) : new Map(),
    loadedAt: new Date().toISOString(),
    filePresent: owned.locked !== null || owned.digest !== null,
    projectEnvSkipped: project.skipped,
    locked: owned.locked
  });
}

/** Only a lock may be passed over. Bad permissions, a link or unreadable content stop every caller. */
function openOwnedFile(paths: CredentialsPaths, env: NodeJS.ProcessEnv, allowLocked: boolean) {
  try { return { ...openCredentialDocument(paths, env), locked: null }; }
  catch (error) {
    if (!allowLocked || !(error instanceof CredentialVaultLockedError)) throw error;
    return { entries: emptyMap(), digest: null, locked: error };
  }
}

/**
 * HL-24: the project `.env` is a file the folder's own author wrote, so it is read only when the caller's check admits
 * the folder that holds it. Fails closed three ways: no check, a no, or a check that throws all read nothing. The check
 * runs on every load, never cached, so trust granted later applies on the next reload.
 */
function readProjectLayer(projectEnvFile: string | null, includeDotenv: boolean, admitted: ProjectEnvAdmitted | undefined): {
  readonly entries: ReadonlyMap<string, string>;
  readonly skipped: ProjectEnvSkip | null;
} {
  // A disabled project layer contributes no entries at all, so nothing the evaluated agent can write is even read.
  if (!includeDotenv || projectEnvFile === null) return { entries: emptyMap(), skipped: null };
  const skipped = admitted === undefined ? "no-check" : admits(admitted, dirname(projectEnvFile)) ? null : "not-admitted";
  if (skipped === null) return { entries: readDotenvLayer(projectEnvFile), skipped: null };
  return { entries: emptyMap(), skipped: existsSync(projectEnvFile) ? skipped : null };
}

function admits(check: ProjectEnvAdmitted, projectDir: string): boolean {
  try { return check(projectDir) === true; } catch { return false; }
}

/**
 * Assembles the four layer readings for one reference.
 *
 * Order here is presentation only — `resolveCredentialLayers` ranks by the
 * declared precedence rather than trusting this array — but it is written
 * highest-first anyway so a reader of this function and a reader of
 * `CREDENTIAL_SOURCE_PRECEDENCE` see the same story.
 *
 * No layer answers for a name that unlocks AMC, nor for one that opens a
 * person's password store: what a program of an AI asks for as its key comes
 * from here.
 */
export function credentialLayersFor(input: {
  readonly snapshot: CredentialsSnapshot;
  readonly env: NodeJS.ProcessEnv;
  readonly name: string;
}): readonly CredentialLayer[] {
  if (reservedCredentialName(input.name) || opensPasswordStore(input.name)) return [];
  return [
    { source: "env", raw: input.env[input.name] },
    { source: "file", raw: input.snapshot.file.get(input.name) },
    { source: "project-env", raw: input.snapshot.projectEnv.get(input.name) },
    { source: "user-env", raw: input.snapshot.userEnv.get(input.name) }
  ];
}

/** A rotating plan grant is never a bearer key, even with an explicit credential override. */
export function planSignInName(name: string): boolean {
  return /^AMC_CHATGPT_SIGN_IN_/i.test(name);
}

export function reservedCredentialName(name: string): boolean {
  if (planSignInName(name)) return true;
  return /^AMC_(?:CREDENTIALS_PASSPHRASE(?:_FILE)?|CREDENTIALS_STORE_KEY|VAULT_PASSPHRASE(?:_FILE)?)$/i.test(name);
}
