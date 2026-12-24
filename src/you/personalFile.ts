/**
 * One small JSON file per person: `<AMC home>/state/<folder>/<account number>.json`, or `this-computer.json` for the
 * terminal without an account. 0600, written atomically under a lock, never in a workspace.
 *
 * Only a person writes it: a process with an agent marker, or a workspace in agent mode, is refused, as a skill review
 * is (src/skills/skillTrustStore.ts). A file that is damaged is never used and never written over.
 */
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { acquireControlFileLock, ControlFileLockError } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { agentMarker } from "../vault/operatorContext.js";

/** The terminal of this computer, when the person has no account in the workspace. */
export const THIS_COMPUTER = "this-computer";
const PERSON = /^(?:this-computer|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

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
  path(person: string): string {
    if (!PERSON.test(person)) throw new Error("not an account number");
    return `${this.directory}/${person}.json`;
  }
  private bytes(person: string, options: PersonalFileOptions): Buffer | null {
    return readContainedOrNull(this.home(options), this.path(person), this.kind.maxBytes);
  }

  /** The person's file, `nothing` itself when there is none, or "damaged": then nothing in it is used. */
  read(person: string, options: PersonalFileOptions = {}): T | "damaged" {
    this.path(person);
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
    this.onDisk(() => writeContained(home, this.path(person), canonicalize(value), 0o600));
  }

  /** Change the person's file and return what it holds now. A change that returns its own argument writes nothing. */
  change(person: string, change: (value: T) => T, options: PersonalFileOptions = {}): T {
    this.path(person);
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

function partOf<P>(read: () => Buffer | null, part: z.ZodType<P>): P | null {
  try { return part.parse(JSON.parse(String(read()))); } catch { return null; }
}
