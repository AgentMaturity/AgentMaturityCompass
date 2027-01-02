/**
 * The layered local store — `CredentialsService` over env, file and `.env`.
 *
 * The whole file is organised around one asymmetry. Reads are hot: every
 * outbound request re-resolves, so a read must be a map lookup and an
 * environment access, with no I/O. Writes are cold and dangerous: they are
 * read-modify-write on a file other processes also edit, they can be made
 * meaningless by an environment variable that outranks them, and they carry the
 * bytes that must never be logged. So reads run against a snapshot the reload
 * path keeps current, and writes run one at a time, under a cross-process lock,
 * against a freshly re-read disk, with the shadow question asked again at the
 * moment of writing rather than at the moment of asking.
 */
import { dirname } from "node:path";
import { assertCredentialPassphrase, CREDENTIALS_LOCK_NAME, type CredentialVaultLockedError, openCredentialDocument, writeCredentialDocument } from "./credentialsVault.js";
import { withControlFileLock, withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { denySessionSecretPaths } from "../sandbox/shellSecretPaths.js";
import { opensPasswordStore } from "../utils/providerKeys.js";
import { type CredentialRef, credentialRef, credentialRefName } from "./credentialRef.js";
import { describeCredentialLayers, resolveCredentialLayers } from "./credentialResolution.js";
import type { CredentialDescription, CredentialSource } from "./credentialSources.js";
import { assertSettableCredentialValue } from "./credentialValue.js";
import { assertUnshadowedWrite } from "./credentialsErrors.js";
import { asStored, isProgramText, keyFrom, KeyProgramError, programIn, type KeyProgram } from "./keyProgram.js";
import { patchCredentialsFile } from "./credentialsFileFormat.js";
import { ensureCredentialsDirectory } from "./credentialsFileWriter.js";
import {
  type CredentialsPaths,
  type CredentialsPathsInput,
  resolveCredentialsPaths
} from "./credentialsPaths.js";
import type { CredentialsService } from "./credentialsService.js";
import {
  type CredentialsSnapshot,
  credentialLayersFor,
  reservedCredentialName, planSignInName,
  loadCredentialsSnapshot, NOTHING_READ,
  type ProjectEnvAdmitted,
  type ProjectEnvSkip
} from "./credentialsSnapshot.js";
import {
  type CredentialsWatcher,
  noCredentialsWatcher,
  watchCredentialsFile
} from "./credentialsWatcher.js";
import { SerialWriteQueue } from "./credentialsWriteQueue.js";

const DEFAULT_DEBOUNCE_MS = 100;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

/**
 * One turn at the credentials lock per home, shared by every instance in this
 * process. `modify` holds the cross-process lock across an await; a second
 * instance's synchronous lock wait would then block the event loop the holder
 * needs to finish, so every in-process lock user queues here first.
 * ponytail: one entry per credential home for the process lifetime; homes are few.
 */
const lockTurns = new Map<string, SerialWriteQueue>();
function lockTurn(root: string): SerialWriteQueue {
  let turn = lockTurns.get(root);
  if (!turn) { turn = new SerialWriteQueue(); lockTurns.set(root, turn); }
  return turn;
}

/** Refuses a name under which AMC keeps nothing. `unset` does not ask it about a name that opens a password store: an entry under such a name can always be taken out. */
function assertKeepable(name: string): void {
  if (reservedCredentialName(name)) throw new Error("This credential name is reserved for unlocking AMC.");
  if (opensPasswordStore(name)) throw new KeyProgramError(`AMC saves nothing under the name ${name}, because this name opens a password store. For your password program, set it where AMC starts. For a tool program, save the value under another name, such as MY_${name}, and name that one in amc mcp add: --env-ref ${name}=MY_${name}. Or add the program on the page Connections.`);
}

/** A key that somebody pastes never names a program: `setProgram` does that. */
function assertKey(ref: CredentialRef, value: string): string {
  const normalized = assertSettableCredentialValue(ref, value);
  if (isProgramText(normalized)) throw new KeyProgramError("This is not a key.");
  return normalized;
}

/** Why the in-memory snapshot changed. Carries no values, by construction. */
export type CredentialsUpdateCause = "boot" | "watch" | "reload" | "write";

export interface CredentialsUpdate {
  readonly at: string;
  readonly cause: CredentialsUpdateCause;
  /** How many references the file-backed layers configure, for diagnostics. */
  readonly configuredCount: number;
}

interface LocalCredentialsSettings extends Omit<CredentialsPathsInput, "projectDir"> {
  /** Operator services may exclude both repository and user dotenv layers. Defaults true. */
  readonly includeDotenv?: boolean;
  /**
   * HL-24: whether the project directory is a folder this machine trusts (AMC callers pass the folder-trust module's
   * `projectEnvAdmitted`). Asked on every load; without it, or when it says no or throws, the project `.env` is not read.
   */
  readonly projectEnvAdmitted?: ProjectEnvAdmitted;
  /**
   * The environment forming the top layer. Defaults to `process.env`, and is
   * held by reference rather than copied so later mutations are seen — that is
   * what makes the shadow re-check after queuing able to reach a different
   * verdict than the one at the door.
   */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * For a process that can work without saved keys. One key file serves every workspace of a computer, but only the
   * passphrase of the first opens it, so a process that stopped there would stop in all the others. With this a locked
   * file does not throw at the start: `locked` says why, and the other layers answer. Later loads and all writes refuse as ever.
   */
  readonly allowLocked?: boolean;
  /**
   * The keys that a run can ask for, null for an AI that takes none. Without any, AMC does not open the key file, whatever
   * stands in it. A file that is only locked stops the run just when one of these keys may be in it: a key from the
   * environment still answers.
   */
  readonly needs?: readonly (CredentialRef | null)[];
  /** Watch for external edits. Default true. */
  readonly watch?: boolean;
  readonly debounceMs?: number;
  readonly lockTimeoutMs?: number;
  readonly onUpdate?: (update: CredentialsUpdate) => void;
  /**
   * Called when a reload fails and the previous snapshot was kept.
   *
   * Worth wiring: without a subscriber, a store whose file became
   * world-readable at 3am keeps serving correct values and says nothing.
   */
  readonly onReloadError?: (error: unknown) => void;
}

/**
 * Where the AIs work, for the look before a password program starts: a program that stands in that folder is not started
 * (./keyProgram.ts `fileToStart`). A store that reads a project directory takes that directory, unless `workspace` names
 * another folder. A store that reads none (`projectDir: null`) says it in so many words: the folder, or `null` when there
 * is no such folder. With `null` a program is not started when a folder above it holds `.amc`.
 */
type WhereAisWork =
  | { /** Workspace root supplying the `project-env` layer. Defaults to the cwd. */ readonly projectDir?: string; readonly workspace?: string }
  | { /** No project directory is read (./credentialsPaths.ts). */ readonly projectDir: null; readonly workspace: string | null };

export type LocalCredentialsOptions = LocalCredentialsSettings & WhereAisWork;

/**
 * Reads and writes credentials against the local layered store.
 *
 * Constructing it *is* booting it: the first load runs in the constructor and
 * its failures — a group-readable file, unparsable YAML — propagate. That is
 * deliberate. A store that constructed successfully and failed later would be
 * indistinguishable, to every caller, from a store with no credentials in it,
 * and "no credentials configured" is a condition callers handle by carrying on.
 */
export class LocalCredentialsService implements CredentialsService {
  readonly paths: CredentialsPaths;

  private readonly env: NodeJS.ProcessEnv;
  private readonly queue = new SerialWriteQueue();
  private readonly lockTimeoutMs: number;
  private readonly onUpdate: ((update: CredentialsUpdate) => void) | null;
  private readonly onReloadError: ((error: unknown) => void) | null;
  private readonly watcher: CredentialsWatcher;

  private snapshot: CredentialsSnapshot;
  private readonly includeDotenv: boolean;
  private readonly projectEnvAdmitted: ProjectEnvAdmitted | undefined;
  /** Where the AIs work, for the look before a password program starts. Null: this store was told no folder. */
  private readonly workspace: string | null;
  private reloadError: unknown = null;
  /** The run needs no key (`needs`), so nothing is read, now or later. */
  private readonly staysShut: boolean;

  constructor(options: LocalCredentialsOptions = {}) {
    this.includeDotenv = options.includeDotenv !== false;
    this.projectEnvAdmitted = options.projectEnvAdmitted;
    this.paths = resolveCredentialsPaths(options);
    // The project directory unless another folder is named. A store without one that names none knows none (`null`).
    this.workspace = options.workspace !== undefined ? options.workspace
      : this.paths.projectEnvFile === null ? null : dirname(this.paths.projectEnvFile);
    // SH-SANDBOX-08: a store chosen by option (`--credentials-home`, `--credentials-file`, the SDK's and ACP's) is as
    // secret as one chosen by environment, and nothing in process.env names it: every confined shell denies it from now on.
    denySessionSecretPaths([this.paths.homeDir, this.paths.file]);
    this.env = options.env ?? process.env;
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.onUpdate = options.onUpdate ?? null;
    this.onReloadError = options.onReloadError ?? null;

    const needs = options.needs?.filter(ref => ref !== null);
    this.staysShut = needs?.length === 0;
    this.snapshot = this.staysShut ? NOTHING_READ : this.load(options.allowLocked || needs !== undefined);
    if (this.snapshot.locked !== null && needs?.some(ref => !this.describe(ref).configured)) throw this.snapshot.locked;
    this.publish("boot");

    if (options.watch === false || !this.prepareWatchDir()) {
      this.watcher = noCredentialsWatcher();
    } else {
      this.watcher = watchCredentialsFile({
        directory: this.paths.watchDir,
        fileName: this.paths.fileName,
        debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
        onChange: () => this.reloadFromWatch()
      });
    }
  }

  /**
   * Creates the watched directory, reporting rather than throwing on failure.
   *
   * It has to exist before it can be watched, and creating it here rather than
   * on first write means an edit made with an editor — before AMC has ever
   * written a key — is still seen. But a home that cannot be created is not a
   * reason to refuse to start: a container with a read-only HOME whose
   * credentials all arrive through the environment is a perfectly valid
   * deployment, and it needs no writable store at all.
   */
  private prepareWatchDir(): boolean {
    try {
      ensureCredentialsDirectory(this.paths.watchDir);
      return true;
    } catch {
      return false;
    }
  }

  /** Whether external edits are being observed, or a `reload()` is required. */
  get watching(): boolean {
    return this.watcher.attached;
  }

  /** Why the key file stayed closed at the start (`allowLocked`); null once a load has opened it. */
  get locked(): CredentialVaultLockedError | null {
    return this.snapshot.locked;
  }

  /** The last reload failure whose snapshot was kept, or null. */
  get lastReloadError(): unknown {
    return this.reloadError;
  }

  /** Throws `KeyProgramError` when the key stands in the person's password program and that program gives none, or AMC does not start it. */
  resolve(ref: CredentialRef): string | null {
    const program = this.program(ref);
    return program === null ? this.stored(ref) : keyFrom(program, this.workspace);
  }

  /** What stands there, without asking a password program. For looking whether something changed, never for a request. */
  stored(ref: CredentialRef): string | null {
    return resolveCredentialLayers(this.layersFor(credentialRefName(ref))).value;
  }

  /** The password program that AMC asks for this key, or null. Only the encrypted key store can name one. */
  program(ref: CredentialRef): KeyProgram | null {
    const { value, source } = resolveCredentialLayers(this.layersFor(credentialRefName(ref)));
    return value !== null && source === "file" ? programIn(value) : null;
  }

  /**
   * From now on AMC asks this program for the key and keeps none. `check` is asked in the turn of this write, under the lock
   * of the store, with what stands there under the name at that moment. When it throws, nothing is written.
   */
  async setProgram(ref: CredentialRef, program: KeyProgram, check?: (current: string | null) => void): Promise<void> {
    const name = credentialRefName(ref);
    assertKeepable(name);
    assertUnshadowedWrite(ref, this.sourceOf(name));
    await this.queue.run(() => this.writeUnderLock(ref, name, asStored(program), check));
  }

  describe(ref: CredentialRef): CredentialDescription {
    return describeCredentialLayers(this.layersFor(credentialRefName(ref)));
  }

  /** Does the key store hold a value under a name that opens a password store? Nothing reads it (`credentialLayersFor`), and `unset` takes it out. */
  keepsUnused(ref: CredentialRef): boolean {
    const name = credentialRefName(ref);
    return opensPasswordStore(name) && this.snapshot.file.has(name);
  }

  /**
   * Every reference the file-backed layers name, sorted, values untouched.
   *
   * The process environment is deliberately not enumerated. It holds hundreds
   * of variables that are not credentials, and a listing that swept them all in
   * would turn `PATH` and `HOME` into "configured credentials" — which is both
   * noise and, for anything an operator then pastes into a ticket, a bigger
   * disclosure surface than the store itself. Env still *answers* for any
   * reference asked about by name; it just does not volunteer a catalogue.
   *
   * Not part of `CredentialsService`. Enumeration is an operator convenience,
   * not something a consumer of a credential should be able to do, and putting
   * it on the seam would oblige every future provider — a keychain, a cloud
   * secret manager — to implement a listing it may have no way to produce.
   */
  names(): readonly CredentialRef[] {
    const seen = new Set<string>([
      ...this.snapshot.file.keys(),
      ...this.snapshot.projectEnv.keys(),
      ...this.snapshot.userEnv.keys()
    ]);
    return [...seen].filter(name => !reservedCredentialName(name)).sort().map(name => credentialRef(name));
  }

  /** Throws `CredentialVaultLockedError` when no passphrase is at hand, so a caller can say so before it asks for a key. */
  assertPassphrase(): void {
    assertCredentialPassphrase(this.paths, this.env);
  }

  async set(ref: CredentialRef, value: string): Promise<void> {
    const normalized = assertKey(ref, value);
    const name = credentialRefName(ref);
    assertKeepable(name);
    // Refused at the door as well as at the write, so the common case fails
    // immediately instead of after waiting behind an unrelated queue.
    assertUnshadowedWrite(ref, this.sourceOf(name));
    await this.queue.run(() => this.writeUnderLock(ref, name, normalized));
  }

  async unset(ref: CredentialRef): Promise<boolean> {
    const name = credentialRefName(ref);
    if (reservedCredentialName(name)) throw new Error("This credential name is reserved for unlocking AMC.");
    assertUnshadowedWrite(ref, this.sourceOf(name));
    return this.queue.run(() => this.writeUnderLock(ref, name, null));
  }

  /**
   * Read-compute-write under the store's cross-process lock (PXA-18). `compute`
   * receives the value as it stands on disk after the lock is held and returns
   * the value to store, null to remove it, or `undefined` to leave it unchanged. Its awaited work,
   * a token refresh for example, happens inside the lock, so a concurrent
   * modifier in this or another process sees its result instead of repeating it.
   * The write completes even if the caller stops waiting.
   */
  async modify<T>(ref: CredentialRef, compute: (current: string | null) => Promise<{ readonly value?: string | null; readonly result: T }>,
    options: { readonly lockTimeoutMs?: number } = {}): Promise<T> {
    const name = credentialRefName(ref);
    const plan = planSignInName(name);
    if (!plan) assertKeepable(name);
    assertUnshadowedWrite(ref, this.sourceOf(name));
    ensureCredentialsDirectory(this.paths.homeDir);
    return this.queue.run(() => lockTurn(this.paths.homeDir).run(() => withControlFileLockAsync({
      root: this.paths.homeDir,
      name: CREDENTIALS_LOCK_NAME,
      timeoutMs: options.lockTimeoutMs ?? this.lockTimeoutMs,
      operation: async () => {
        this.applySnapshot(this.load(), "reload");
        assertUnshadowedWrite(ref, this.sourceOf(name));
        const { value, result } = await compute(plan ? this.snapshot.file.get(name) ?? null : this.stored(ref));
        if (value === undefined) return result;
        const normalized = value === null ? null : assertKey(ref, value);
        // Re-judged after the awaited work, as in writeUnderLock.
        this.applySnapshot(this.load(), "reload");
        assertUnshadowedWrite(ref, this.sourceOf(name));
        const current = openCredentialDocument(this.paths, this.env);
        const patched = patchCredentialsFile({ path: this.paths.file, raw: current.text, name, value: normalized });
        if (patched.changed) {
          writeCredentialDocument(this.paths, patched.text, this.env, current.digest);
          this.applySnapshot(this.load(), "write");
        }
        return result;
      }
    })));
  }

  /**
   * Re-reads every file-backed layer.
   *
   * Throws on failure, and leaves the previous snapshot in place when it does:
   * the assignment happens only after the load returns. A store that blanked
   * itself on a bad reload would turn one mistyped line into an outage across
   * every provider, which is a far larger failure than the edit that caused it.
   */
  reload(): void {
    if (this.staysShut) return;
    this.applySnapshot(this.load(), "reload");
    this.reloadError = null;
  }

  /** Set when a project `.env` exists but the last load did not read it (HL-24); null otherwise. Never a value. */
  get projectEnvSkipped(): ProjectEnvSkip | null {
    return this.snapshot.projectEnvSkipped;
  }

  /** Every load goes through here, so none can leave out the folder-trust check. */
  private load(allowLocked = false): CredentialsSnapshot {
    return loadCredentialsSnapshot(this.paths, this.includeDotenv, this.projectEnvAdmitted, this.env, allowLocked);
  }

  /** Stops watching and waits for queued writes to settle. */
  async close(): Promise<void> {
    this.watcher.close();
    await this.queue.drain();
  }

  private layersFor(name: string) {
    return credentialLayersFor({ snapshot: this.snapshot, env: this.env, name });
  }

  private sourceOf(name: string): CredentialSource | null {
    return resolveCredentialLayers(this.layersFor(name)).source;
  }

  private applySnapshot(next: CredentialsSnapshot, cause: CredentialsUpdateCause): void {
    this.snapshot = next;
    this.publish(cause);
  }

  private publish(cause: CredentialsUpdateCause): void {
    this.onUpdate?.({
      at: this.snapshot.loadedAt,
      cause,
      configuredCount: this.snapshot.file.size
    });
  }

  private reloadFromWatch(): void {
    try {
      this.applySnapshot(this.load(), "watch");
      this.reloadError = null;
    } catch (error) {
      // Keep the last good snapshot. The failure is recorded and reported, but
      // it does not remove credentials that are still perfectly valid.
      this.reloadError = error;
      this.onReloadError?.(error);
    }
  }

  private writeUnderLock(ref: CredentialRef, name: string, value: string | null, check?: (current: string | null) => void): Promise<boolean> {
    ensureCredentialsDirectory(this.paths.homeDir);
    return lockTurn(this.paths.homeDir).run(() => withControlFileLock({
      root: this.paths.homeDir,
      name: CREDENTIALS_LOCK_NAME,
      timeoutMs: this.lockTimeoutMs,
      operation: () => {
        // Re-read disk first: this also re-asserts permissions, so a file that
        // went world-readable since boot is refused before it is written to.
        this.applySnapshot(this.load(), "reload");

        // Re-judged after queuing, against the environment as it stands now.
        // A key exported into the process while this write waited its turn now
        // outranks the file, and storing the value would promise a rotation
        // that no subsequent resolve would honour.
        assertUnshadowedWrite(ref, this.sourceOf(name));
        // The caller's last word, with the value as the disk holds it now and nothing between this and the write.
        check?.(this.stored(ref));

        const current = openCredentialDocument(this.paths, this.env);
        const patched = patchCredentialsFile({
          path: this.paths.file,
          raw: current.text,
          name,
          value
        });
        if (!patched.changed) return false;

        writeCredentialDocument(this.paths, patched.text, this.env, current.digest);
        this.applySnapshot(this.load(), "write");
        return true;
      }
    }));
  }
}
