/**
 * Settings that count for everybody in a workspace stand in its signed files. A keeper knows one such file: its settings and
 * where they stand, which change makes AMC weaker, and the function that signs this file, with all its own checks.
 *
 * Only a file that one owner may change alone gets a keeper, and only single values of it. The list of AIs and the number of
 * people who approve need a second person: their own pages stay the only way to change them.
 */
import YAML from "yaml";
import { sha256Hex } from "../../utils/hash.js";
import type { Setting, SettingValue } from "../settingTypes.js";

export interface KeptSetting extends Omit<Setting, "page" | "chat"> {
  /** Where the value stands in the file, for example `opsPolicy.backups.maxBackupAgeDaysWarning`. */
  readonly at: string;
}
export type KeptValues = Readonly<Record<string, SettingValue | null>>;

interface Signing {
  /** Throws once the owner is no longer signed in. */
  readonly checkOwner: () => void;
  /** Writes the signed note of the change. It runs once everything is checked and signed, right before the file changes. */
  readonly note: () => void;
}

/** A signed file at one moment. What it says about a change, and what it signs, starts from these very bytes. */
export interface KeptFile {
  readonly digest: string;
  readonly values: KeptValues;
  /** The names of the changes that make AMC weaker than it is now. */
  readonly weaker: (changes: KeptValues) => readonly string[];
  /** The names of the settings that make AMC weaker than it came. */
  readonly looser: () => readonly string[];
  /** When this file got its signature, or null when that does not stand there. */
  readonly signedAt: number | null;
  /** The digest of the file with these changes. */
  readonly after: (changes: KeptValues) => string;
  readonly sign: (changes: KeptValues, signing: Signing) => Promise<void>;
}

export interface Keeper {
  /** As a person finds it in the workspace. */
  readonly file: string;
  /** The command that makes the file. */
  readonly make: string;
  readonly settings: Readonly<Record<string, KeptSetting>>;
  /** Null where there is no such file. Throws when its signature does not verify. */
  readonly open: (workspace: string) => KeptFile | null;
  /** A refusal of this file in words for the owner, or null when it is not one of its own. */
  readonly refusal: (error: unknown) => string | null;
}

interface Definition<C> extends Omit<Keeper, "open" | "refusal"> {
  /** The bytes whose signature AMC checked, or null where there is no file. */
  readonly read: (workspace: string) => { readonly bytes: Buffer; readonly digest: string; readonly signedAt: number | null } | null;
  /** The digest of these bytes, where it is not the one of the whole file. */
  readonly digestOf?: (bytes: Buffer) => string;
  readonly parse: (bytes: Buffer) => C;
  /** Throws where a value that is new in `after` cannot be used. The file stays readable with one that it holds already. */
  readonly fits?: (before: C, after: C) => void;
  readonly weakenings: (before: C, after: C) => readonly string[];
  readonly sign: (workspace: string, bytes: Buffer, seen: string, signing: Signing) => Promise<unknown>;
  readonly refusal?: Keeper["refusal"];
}

function valueAt(config: unknown, [step, ...rest]: readonly string[]): SettingValue | null {
  if (step === undefined) return (config ?? null) as SettingValue | null;
  return typeof config === "object" && config !== null ? valueAt((config as Readonly<Record<string, unknown>>)[step], rest) : null;
}

export function keeper<C>({ read, digestOf = sha256Hex, parse, fits = () => undefined, weakenings, sign, refusal = () => null, ...file }: Definition<C>): Keeper {
  /** A switch that the file does not name stands as AMC came with it. */
  const unset = (id: string): SettingValue | null => { const { control } = file.settings[id]!; return control.kind === "switch" ? control.default : null; };
  const steps = (id: string): string[] => file.settings[id]!.at.split(".");
  /** The same text with other values. The owner's comments, the order and everything else in the file stay. */
  const changed = (bytes: Buffer, changes: KeptValues): Buffer => {
    const text = YAML.parseDocument(bytes.toString("utf8"));
    for (const [id, value] of Object.entries(changes)) {
      if (value === null) text.deleteIn(steps(id)); else text.setIn(steps(id), value);
    }
    return Buffer.from(text.toString({ lineWidth: 0 }));
  };
  return {
    ...file, refusal,
    open: workspace => {
      const now = read(workspace);
      if (now === null) return null;
      const before = parse(now.bytes);
      const withThese = (changes: KeptValues): C => { const after = parse(changed(now.bytes, changes)); fits(before, after); return after; };
      return {
        digest: now.digest,
        // A file from before a setting was there does not name it. Then AMC works with the first value.
        values: Object.fromEntries(Object.entries(file.settings).map(([id, { control }]) => [id, valueAt(before, steps(id)) ?? control.default])),
        weaker: changes => Object.keys(changes).filter(id => weakenings(before, withThese({ [id]: changes[id]! })).length > 0),
        looser: () => Object.entries(file.settings).filter(([id, { control }]) => weakenings(parse(changed(now.bytes, { [id]: control.default })), before).length > 0).map(([id]) => id),
        signedAt: now.signedAt,
        after: changes => digestOf(changed(now.bytes, changes)),
        sign: async (changes, signing) => { withThese(changes); await sign(workspace, changed(now.bytes, changes), now.digest, signing); }
      };
    }
  };
}
