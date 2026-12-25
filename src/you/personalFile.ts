/**
 * One small JSON file per person: `<AMC home>/state/<folder>/<account number>.json`, or `this-computer.json` for the
 * terminal without an account. 0600, written atomically under a lock, never in a workspace.
 *
 * A folder that somebody sets up for themselves on this computer has an account with the name of their computer account,
 * and each folder gives it another number. Such an account uses `this-computer.json` too ({@link countsHere}), so what a
 * person told AMC once counts in every folder. That ends when somebody else joins the folder ({@link countsForItself}).
 * An account that already has a file keeps it.
 *
 * Only a person writes it: a process with an agent marker, or a workspace in agent mode, is refused, as a skill review
 * is (src/skills/skillTrustStore.ts). A file that is damaged is never used and never written over.
 */
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { acquireControlFileLock, ControlFileLockError } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { agentMarker } from "../vault/operatorContext.js";

/** The terminal of this computer, when the person has no account in the workspace. */
export const THIS_COMPUTER = "this-computer";
const ACCOUNT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `workspace` is given by the terminal, where a workspace in agent mode marks an AI's work. */
export interface PersonalFileOptions { readonly amcHome?: string; readonly workspace?: string }
/** Why a change was refused. The owner of the file says it in words. */
export type PersonalFileRefusal = "AGENT_PROCESS" | "BUSY" | "NO_ACCESS" | "DAMAGED" | "TOO_MUCH_KEPT";
/** What stands in the way of reading: a folder or link that does not let AMC in, bytes AMC does not know, or a newer AMC. */
export type PersonalFileTrouble = "closed" | "damaged" | "newer";

interface Kind<T> {
  readonly folder: string;
  readonly maxBytes: number;
  readonly schema: z.ZodType<T>;
  /** What a person without a file has. {@link PersonalFile.read} returns this very object then. */
  readonly nothing: T;
  readonly refused: (why: PersonalFileRefusal, person: string | null, options: PersonalFileOptions) => Error;
}

export class PersonalFile<T extends object> {
  readonly directory: string;
  constructor(private readonly kind: Kind<T>) { this.directory = `state/${kind.folder}`; }

  private home(options: PersonalFileOptions): string { return options.amcHome ?? resolveAmcHome(); }
  /** The file inside the AMC home. */
  path(person: string, options: PersonalFileOptions = {}): string {
    return this.everywhere(person, options) ? `${this.directory}/${THIS_COMPUTER}.json` : `${this.directory}/${person}.json`;
  }
  /** Whether what this person keeps here counts in every folder, and not for one account only. */
  everywhere(person: string, options: PersonalFileOptions = {}): boolean {
    if (person === THIS_COMPUTER) return true;
    if (!ACCOUNT.test(person)) throw new Error("not an account number");
    try { if (lstatSync(join(this.home(options), this.directory, `${person}.json`), { throwIfNoEntry: false }) !== undefined) return false; }
    catch { return false; } // reading it says what is wrong
    const { accounts } = usable(own.read(THIS_COMPUTER, options));
    return accounts.includes(person);
  }
  private bytes(person: string, options: PersonalFileOptions): Buffer | null {
    return readContainedOrNull(this.home(options), this.path(person, options), this.kind.maxBytes);
  }

  /** The person's file, `nothing` itself when there is none, or "damaged": then nothing in it is used. */
  read(person: string, options: PersonalFileOptions = {}): T | "damaged" {
    this.path(person, options);
    try {
      const bytes = this.bytes(person, options);
      return bytes === null ? this.kind.nothing : this.kind.schema.parse(parseCanonicalJson(bytes));
    } catch { return "damaged"; }
  }

  /** What stands in the way when {@link read} says "damaged". */
  trouble(person: string, options: PersonalFileOptions = {}): PersonalFileTrouble {
    let bytes: Buffer | null;
    try { bytes = this.bytes(person, options); } catch { return "closed"; }
    return partOf(() => bytes, z.object({ version: z.number().min(2) })) === null ? "damaged" : "newer";
  }

  /** One part of a file that AMC cannot use as a whole, or null. */
  part<P>(person: string, schema: z.ZodType<P>, options: PersonalFileOptions = {}): P | null {
    return partOf(() => this.bytes(person, options), schema);
  }

  /** A folder or a file that does not let AMC in ends in a sentence for the person. */
  onDisk<R>(operation: () => R): R {
    try { return operation(); } catch (error) { throw this.kind.refused(error instanceof ControlFileLockError ? "BUSY" : "NO_ACCESS", null, {}); }
  }

  /** Runs `operation` as the only writer of this folder. */
  locked<R>(options: PersonalFileOptions, operation: (home: string) => R): R {
    if (agentMarker() !== null || (options.workspace !== undefined && getMode(options.workspace) === "agent")) throw this.kind.refused("AGENT_PROCESS", null, options);
    const home = this.home(options);
    const release = this.onDisk(() => {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      ensureContainedDir(home, this.directory);
      return acquireControlFileLock({ root: `${home}/state`, name: this.kind.folder });
    });
    try { return operation(home); } finally { release(); }
  }

  write(home: string, person: string, value: T): void {
    this.onDisk(() => writeContained(home, this.path(person, { amcHome: home }), canonicalize(value), 0o600));
  }

  /** Change the person's file and return what it holds now. A change that returns its own argument writes nothing. */
  change(person: string, change: (value: T) => T, options: PersonalFileOptions = {}): T {
    this.path(person, options);
    return this.locked(options, home => {
      const current = this.read(person, options);
      if (current === "damaged") throw this.kind.refused("DAMAGED", person, options);
      const changed = change(current);
      if (changed === current) return current;
      const next = this.kind.schema.parse(changed);
      // A longer file could not be read again, and then everything in it would be lost.
      if (Buffer.byteLength(canonicalize(next)) > this.kind.maxBytes) throw this.kind.refused("TOO_MUCH_KEPT", person, options);
      this.write(home, person, next);
      return next;
    });
  }
}

/** The accounts of the person at this computer. `begun`: numbers that AMC gave here to a person without a name yet. A folder can bring numbers along, and those say nothing. */
interface OwnAccounts { readonly type: "amc.this-person"; readonly version: 1; readonly accounts: readonly string[]; readonly begun: readonly string[] }
const NO_ACCOUNTS: OwnAccounts = Object.freeze({ type: "amc.this-person", version: 1, accounts: [], begun: [] });
const numbers = z.array(z.string().regex(ACCOUNT)).max(4_000);
const own = new PersonalFile<OwnAccounts>({ folder: "this-person", maxBytes: 512 * 1024, nothing: NO_ACCOUNTS, refused: why => new Error(why),
  schema: z.strictObject({ type: z.literal("amc.this-person"), version: z.literal(1), accounts: numbers, begun: numbers }) });
const usable = (value: OwnAccounts | "damaged"): OwnAccounts => value === "damaged" ? NO_ACCOUNTS : value;
/** Whether it was written. Nothing depends on it: when AMC may not write now, an account keeps things of its own. */
function note(list: "accounts" | "begun", account: string, options: PersonalFileOptions): boolean {
  try { own.change(THIS_COMPUTER, value => ({ ...value, [list]: [...value[list], account] }), options); return true; }
  catch { return false; } // an AI runs AMC now, or another window writes
}

/** AMC gives this number, on this computer, to a person who has no name in the folder yet. */
export function beganHere(account: string, options: PersonalFileOptions = {}): void { note("begun", account, options); }

/**
 * This account is the person at this computer. Say it only where the person makes the account, here and with the name of
 * their computer account. An account that takes over the number of the person without a name (`named`) counts only when
 * AMC gave that number here: what stands in a folder never says who somebody is.
 */
export function countsHere(account: string, named: boolean, options: PersonalFileOptions = {}): boolean {
  return (!named || usable(own.read(THIS_COMPUTER, options)).begun.includes(account)) && note("accounts", account, options);
}

/** Somebody else joins the folder of these accounts. From now on they have files of their own, which begin as copies. */
export function countsForItself(accounts: readonly string[], options: PersonalFileOptions = {}): void {
  const counting = (): readonly string[] => usable(own.read(THIS_COMPUTER, options)).accounts.filter(account => accounts.includes(account));
  if (counting().length === 0) return;
  own.locked(options, home => {
    const here = counting();
    for (const entry of readdirSync(join(home, "state"), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "this-person") continue;
      const file = (person: string): string => `state/${entry.name}/${person}.json`, kept = readContainedOrNull(home, file(THIS_COMPUTER), 4 * 1024 * 1024);
      if (kept !== null) for (const account of here) if (readContainedOrNull(home, file(account), 4 * 1024 * 1024) === null) writeContained(home, file(account), kept, 0o600);
    }
    const now = usable(own.read(THIS_COMPUTER, options));
    own.write(home, THIS_COMPUTER, { ...now, accounts: now.accounts.filter(account => !here.includes(account)) });
  });
}

function partOf<P>(read: () => Buffer | null, part: z.ZodType<P>): P | null {
  try { return part.parse(JSON.parse(String(read()))); } catch { return null; }
}
