/**
 * A person's settings in a file, and back (docs/SETTINGS.md). The file holds what the person changed and, only when they
 * ask for it, their lines about themselves, their name for commits and the words that no AI shall see. It never holds a key, a password or a rule of the workspace.
 *
 * Reading a file changes nothing. It gives the values that fit this AMC and says why the others stay behind. The person
 * sees them first, and what they pick goes through `changeSettings` like any other change.
 */
import { z } from "zod";
import type { PersonalFileOptions } from "../you/personalFile.js";
import { addLines, type NewLine } from "../you/aboutYouLines.js";
import { ABOUT_YOU_KINDS, ABOUT_YOU_LIMITS, changeAboutYou, readAboutYou } from "../you/aboutYouStore.js";
import { isOwnWay } from "../you/ownWay.js";
import { changedBy } from "./profiles.js";
import { isSettingId, settingAt } from "./register.js";
import { fits, SettingsError, settingsFrom } from "./settingsStore.js";
import type { SettingValue } from "./settingTypes.js";

export const MOST_FILE_CHARACTERS = 512 * 1024;
const KIND = "amc.settings-file";
const line = z.strictObject({ kind: z.enum(ABOUT_YOU_KINDS), text: z.string().min(1).max(ABOUT_YOU_LIMITS.lineCharacters) });
/** `amc.settings` is the file in the AMC home itself, for somebody who took that one along. */
const fileSchema = z.union([
  z.object({ type: z.literal(KIND), version: z.literal(1), settings: z.record(z.string().max(100), z.unknown()), aboutMe: z.array(line).max(ABOUT_YOU_LIMITS.lines).optional() }),
  z.object({ type: z.literal("amc.settings"), version: z.literal(1), values: z.record(z.string().max(100), z.unknown()) }).transform(({ values }) => ({ settings: values, aboutMe: undefined }))
]);

/** What stays behind, and why. Never with the value, which can hold words of the person. */
export interface LeftBehind { readonly what: string; readonly why: string }
export interface Brought {
  /** Where the values come from, for a heading. */
  readonly title: string;
  readonly values: Readonly<Record<string, SettingValue>>;
  readonly lines: readonly NewLine[];
  readonly left: readonly LeftBehind[];
}

/** Settings that say who the person is or whom they know. Somebody who hands the file on must not hand these on unasked. */
const PERSONAL: ReadonlySet<string> = new Set(["code.chat-name", "code.hidden-words"]);

/** The file as a person can read it. `aboutMe` also takes the lines of About you and the personal settings. */
export function settingsFile(person: string, aboutMe: boolean, options: PersonalFileOptions = {}): string {
  const about = aboutMe ? readAboutYou(person, options) : null;
  if (about === "damaged") throw new SettingsError("DAMAGED", 409, "AMC cannot read your lines about you now. Save the file without them.");
  return `${JSON.stringify({ type: KIND, version: 1, settings: Object.fromEntries(Object.entries(changedBy(person, options)).filter(([id]) => aboutMe || !PERSONAL.has(id))),
    ...(about === null ? {} : { aboutMe: about.lines.map(({ kind, text }) => ({ kind, text })) }) }, null, 2)}\n`;
}

/** The values that this AMC can use, and what stays behind. */
export function whatFits(found: Readonly<Record<string, unknown>>): Pick<Brought, "values" | "left"> {
  const { source } = settingsFrom({}), values: Record<string, SettingValue> = {}, left: LeftBehind[] = [];
  for (const [id, value] of Object.entries(found)) {
    if (!isSettingId(id) || settingAt(id).once) { left.push({ what: id, why: "This AMC has no such setting." }); continue; }
    const { control, title } = settingAt(id);
    if (source(id) === "organisation") left.push({ what: title, why: "Your organisation set this for this computer." });
    else if (isOwnWay(id, value)) left.push({ what: title, why: "It uses your own way of answering. Write that on About you, then choose it there." });
    else if (fits(control, value as SettingValue)) values[id] = value as SettingValue;
    else left.push({ what: title, why: "This AMC cannot use the value in the file." });
  }
  return { values, left };
}

export function readSettingsFile(text: string): Brought {
  const refused = (why: string): SettingsError => new SettingsError("FILE_REFUSED", 400, why);
  if (text.length > MOST_FILE_CHARACTERS) throw refused("This file is too large for a file with settings.");
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw refused("AMC cannot read this file. Choose a file with settings: one that AMC saved, settings.json of Claude Code or pi, or config.toml of Codex."); }
  const file = fileSchema.safeParse(parsed);
  if (!file.success) throw refused("AMC does not know this file. Choose a file with settings: one that AMC saved, settings.json of Claude Code or pi, or config.toml of Codex.");
  return { title: "Settings from your file", ...whatFits(file.data.settings), lines: file.data.aboutMe ?? [] };
}

/** Adds the lines that the person picked to About you, marked as brought. */
export function bringLines(person: string, lines: readonly NewLine[], options: PersonalFileOptions = {}): void {
  if (lines.length > 0) changeAboutYou(person, value => addLines(value, lines, "brought"), options);
}
