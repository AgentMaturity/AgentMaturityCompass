/**
 * What a person changed in AMC's settings: `<AMC home>/state/settings/<account number>.json`, or `this-computer.json` for
 * the terminal (src/you/personalFile.ts). Only changes are kept: a setting that is not there has its default.
 *
 * The file is not signed and gives nobody a right. Rules for agents stay in the signed files of the workspace. A chat
 * signs the settings it started with (src/settings/chatSettings.ts).
 */
import { join } from "node:path";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { isOwnWay, NO_OWN_WAY, ownWay } from "../you/ownWay.js";
import { PersonalFile, type PersonalFileOptions, type PersonalFileRefusal } from "../you/personalFile.js";
import { beforeLastChange, noteChange, type Before } from "./lastChanges.js";
import { isSettingId, settingAt, SETTINGS, type SettingId, type ValueOf } from "./register.js";
import { startValues, type StartValues } from "./startValues.js";
import { settingIdShape, storedValue, valueSchema, type Setting, type SettingControl, type SettingValue } from "./settingTypes.js";

const fileSchema = z.strictObject({ type: z.literal("amc.settings"), version: z.literal(1), values: z.record(settingIdShape, storedValue) });
type StoredSettings = Readonly<z.infer<typeof fileSchema>>;

/** A refusal with a sentence for the person. */
export class SettingsError extends Error {
  constructor(readonly code: string, readonly statusCode: 400 | 403 | 404 | 409 | 423 | 503, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SettingsError";
  }
}

const NOTHING_CHANGED: StoredSettings = Object.freeze({ type: "amc.settings", version: 1, values: {} });
const FOLDER = "state/settings";
const REFUSED: Readonly<Record<PersonalFileRefusal, readonly [403 | 409 | 503, string]>> = {
  AGENT_PROCESS: [403, "An AI started this AMC, so AMC does not change your settings. Start AMC yourself and try again."],
  BUSY: [503, "Another AMC window is saving your settings. Try again."],
  NO_ACCESS: [409, `AMC could not change the file with your settings. Look at the folder ${FOLDER} in the AMC home folder. The computer account that runs AMC must be able to read and write there.`],
  DAMAGED: [409, "AMC cannot read the file with your settings, so it uses its own. Put everything back to start over."],
  TOO_MUCH_KEPT: [409, "AMC cannot keep more settings. Put some back first."]
};
const refusal = (why: PersonalFileRefusal): SettingsError => new SettingsError(why, REFUSED[why][0], REFUSED[why][1]);
const file = new PersonalFile<StoredSettings>({ folder: "settings", maxBytes: 128 * 1024, schema: fileSchema, nothing: NOTHING_CHANGED, refused: refusal });

/** Where the file with these settings is. It can be missing, when the person changed nothing yet. */
export const settingsPath = (person: string): string => join(resolveAmcHome(), file.path(person));

/** Whether these settings count in every folder of this computer, and not for one account only. */
export const settingsEverywhere = (person: string): boolean => file.everywhere(person);

/** Where a value comes from. `organisation` cannot be changed here. */
export type SettingSource = "default" | "you" | "organisation";

/** The settings of one person at one moment. */
export interface Settings {
  readonly get: <K extends SettingId>(id: K) => ValueOf<K>;
  readonly source: (id: SettingId) => SettingSource;
  /** Whether this person ever changed a setting here. */
  readonly kept: boolean;
  /** What stands in the way when AMC cannot use the person's file. */
  readonly problem: string | null;
}

export const fits = (control: SettingControl, value: SettingValue | undefined): value is SettingValue => value !== undefined && valueSchema(control).safeParse(value).success;

/** What an organisation decides for everybody on this computer, and what it gives them to begin with (src/managed/managedPolicy.ts). */
function fromOrganisation(): { readonly fixed: Readonly<Record<string, SettingValue>>; readonly start: StartValues } {
  const managed = loadManagedState();
  return { fixed: managed.state === "active" ? managed.policy.floor.person?.settings ?? {} : {}, start: startValues(managed) };
}

/** The organisation's start values that count for this person. Without an account there are none, because the browser keeps the choices then. */
export const startsWith = (person: string | null): StartValues => person === null ? {} : fromOrganisation().start;

/**
 * Default, then these values, then the organisation's. A value that does not fit its setting counts as not there. `start`
 * takes the place of a default. Only a person has it: what a chat recorded, and what nobody chose, is read without it.
 */
export function settingsFrom(values: Readonly<Record<string, SettingValue>>, fixed: Readonly<Record<string, SettingValue>> = fromOrganisation().fixed, start: StartValues = {}): Pick<Settings, "get" | "source"> {
  const find = (id: SettingId): readonly [SettingSource, SettingValue | null] => {
    const { control, once }: Setting = SETTINGS[id];
    if (!once && fits(control, fixed[id])) return ["organisation", fixed[id]];
    return fits(control, values[id]) ? ["you", values[id]] : ["default", start[id] ?? control.default];
  };
  return { get: <K extends SettingId>(id: K) => find(id)[1] as ValueOf<K>, source: id => find(id)[0] };
}

/** What a person keeps, as {@link settingsFrom} reads it. */
export function settingsOf(person: string | null, options: PersonalFileOptions = {}): Settings {
  const kept = person === null ? NOTHING_CHANGED : file.read(person, options), { fixed, start } = fromOrganisation();
  return {
    ...settingsFrom(kept === "damaged" ? {} : Object.fromEntries(Object.entries(kept.values).filter(([id]) => !isSettingId(id) || !settingAt(id).once)), fixed, person === null ? {} : start),
    kept: kept !== NOTHING_CHANGED,
    problem: kept !== "damaged" ? null
      : person !== null && file.trouble(person, options) === "newer" ? "A newer AMC wrote the file with your settings. Use the newer AMC, or put everything back." : REFUSED.DAMAGED[1]
  };
}

/** The setting behind a name a person typed or a page sent. */
export function knownSetting(id: string): SettingId {
  if (!isSettingId(id) || settingAt(id).once) throw new SettingsError("SETTING_UNKNOWN", 404, `AMC has no setting ${id}.`);
  return id;
}

/** What the setting accepts, in words for the person whose value did not fit. */
function accepts({ control }: { readonly control: SettingControl }): string {
  switch (control.kind) {
    case "switch": return "It can be on or off.";
    case "choice": return `It can be ${Object.keys(control.values).join(", ")}.`;
    case "number": return `It can be a number from ${control.min} to ${control.max}${control.step === undefined || control.step === 1 ? "" : ` in steps of ${control.step}`}.`;
    case "text": return control.example === undefined ? `It can have ${control.longest} characters${control.name ? " and no hidden marks" : ""}.` : `Write it like this: ${control.example}`;
    case "list": return control.values !== undefined ? `It can have any of ${Object.keys(control.values).join(", ")}.`
      : control.entries === "site" ? `Write only the name of each site, like example.org, and at most ${control.most}.`
      : `It can have ${control.most} different entries of ${control.longest} characters.${control.line === undefined ? "" : ` Each one looks like "${control.line.example}".`}${control.shortest === undefined ? "" : ` Each needs ${control.shortest} characters or more, without the blanks around it.`}`;
    case "map": return control.between ? `Choose a number from ${control.between.map(number => number.toLocaleString("en-US")).join(" to ")}, for example qwen3:8b = 32000.` : `It can have ${control.most} entries of ${control.longest} characters.`;
  }
}

export type SettingChanges = Readonly<Record<string, SettingValue | null>>;

/** Refuses a value that the setting does not take. */
export function assertFits(setting: Pick<Setting, "title" | "control">, value: SettingValue | null): void {
  if (value !== null && !fits(setting.control, value)) throw new SettingsError("VALUE_REFUSED", 400, `AMC cannot use this value for "${setting.title}". ${accepts(setting)}`);
}

/** Refuses that, and a value for a setting that the organisation decides. */
export function assertValue(id: SettingId, value: SettingValue | null): void {
  const setting = settingAt(id);
  assertFits(setting, value);
  if (settingsFrom({}).source(id) === "organisation") throw new SettingsError("SET_BY_ORGANISATION", 403, `Your organisation set "${setting.title}" for this computer.`);
}

/** Refuses the way of answering that the person would write, while there is none. */
export function assertOwnWay(person: string | null, changes: SettingChanges, options: PersonalFileOptions = {}): void {
  if (isOwnWay("chat.style", changes["chat.style"]) && ownWay(person, options) === null) throw new SettingsError("NO_OWN_WAY", 409, NO_OWN_WAY);
}

/** Keep the person's changes. `null` puts a setting back to what it began with, as that value itself does. */
export function changeSettings(person: string, changes: SettingChanges, options: PersonalFileOptions = {}): void {
  const start = startsWith(person);
  const checked = Object.entries(changes).map(([name, value]) => {
    const id = knownSetting(name);
    assertValue(id, value);
    return [id, value !== null && JSON.stringify(value) === JSON.stringify(start[id] ?? settingAt(id).control.default) ? null : value] as const;
  });
  assertOwnWay(person, changes, options);
  let before: Before = {};
  file.change(person, kept => {
    const taken = new Set<string>(checked.map(([id]) => id));
    before = Object.fromEntries(checked.filter(([id, value]) => JSON.stringify(kept.values[id] ?? null) !== JSON.stringify(value)).map(([id]) => [id, kept.values[id] ?? null]));
    const values = Object.fromEntries([...Object.entries(kept.values).filter(([id]) => !taken.has(id)), ...checked.flatMap(([id, value]) => value === null ? [] : [[id, value]])]);
    return JSON.stringify(values) === JSON.stringify(kept.values) ? kept : { ...kept, values };
  }, options);
  noteChange(person, before, Object.fromEntries(checked.filter(([id]) => id in before)), options);
}

/** What taking back the last change puts back: only what still fits, and nothing that the organisation decides now. Null: nothing. */
export function lastChange(person: string, options: PersonalFileOptions = {}): Before | null {
  const before = Object.entries(beforeLastChange(person, options) ?? {}).filter(([id, value]) =>
    isSettingId(id) && !settingAt(id).once && settingsFrom({}).source(id) !== "organisation" && (value === null || fits(settingAt(id).control, value)));
  return before.length === 0 ? null : Object.fromEntries(before);
}

/** Put everything back. This also replaces a file that AMC cannot read. */
export function resetSettings(person: string, options: PersonalFileOptions = {}): void {
  const kept = file.read(person, options), before = kept === "damaged" ? {} : kept.values;
  file.locked(options, home => file.write(home, person, NOTHING_CHANGED));
  noteChange(person, before, Object.fromEntries(Object.keys(before).map(id => [id, null])), options);
}
