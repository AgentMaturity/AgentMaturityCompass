/**
 * What the last changes of a person's settings replaced, so that each one can be taken back:
 * `<AMC home>/state/settings-before/<account number>.json`. It is a file of its own, because an AMC without it calls a
 * settings file with one more field damaged. Like the settings it is unsigned, private and of one person.
 */
import { z } from "zod";
import { PersonalFile, type PersonalFileOptions } from "../you/personalFile.js";
import { settingIdShape, storedValue, type SettingValue } from "./settingTypes.js";

/** What a setting held before. Null: what AMC came with. */
export type Before = Readonly<Record<string, SettingValue | null>>;
const fileSchema = z.strictObject({ type: z.literal("amc.settings-before"), version: z.literal(1), steps: z.array(z.record(settingIdShape, storedValue.nullable())).max(10) });
type Steps = Readonly<z.infer<typeof fileSchema>>;
const NO_STEPS: Steps = Object.freeze({ type: "amc.settings-before", version: 1, steps: [] });
const MOST = 10, MOST_BYTES = 256 * 1024;
const file = new PersonalFile<Steps>({ folder: "settings-before", maxBytes: MOST_BYTES, schema: fileSchema, nothing: NO_STEPS, refused: why => new Error(why) });

const stepsOf = (person: string, options: PersonalFileOptions): Steps["steps"] => { const kept = file.read(person, options); return kept === "damaged" ? [] : kept.steps; };
const inOrder = (step: Before): string => JSON.stringify(Object.entries(step).sort(([a], [b]) => (a < b ? -1 : 1)));

/** What the last change replaced, or null when there is nothing to take back. */
export const beforeLastChange = (person: string, options: PersonalFileOptions = {}): Before | null => stepsOf(person, options).at(-1) ?? null;

/**
 * Notes a change that has just been saved. A change that brings back what the last one replaced takes that one back, so it
 * goes from the list. The change stands also when this note fails: then it only cannot be taken back.
 */
export function noteChange(person: string, before: Before, after: Before, options: PersonalFileOptions = {}): void {
  if (Object.keys(before).length === 0) return;
  try {
    file.locked(options, home => {
      const steps = stepsOf(person, options), last = steps.at(-1);
      let next = last !== undefined && inOrder(last) === inOrder(after) ? steps.slice(0, -1) : [...steps, before].slice(-MOST);
      while (Buffer.byteLength(JSON.stringify(next)) > MOST_BYTES - 1_000) next = next.slice(1);
      file.write(home, person, { ...NO_STEPS, steps: next });
    });
  } catch { /* the settings are saved, and that is what the person asked for */ }
}
