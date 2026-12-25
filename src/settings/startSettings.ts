/**
 * What an owner suggests to everybody in the workspace. It stands in `.amc/ops-policy.yaml` as a name and a word for each
 * setting, the way a person types them: `look.theme: dark`, `ai.web: off`. Each person sees it as the set "Usual here" and
 * decides. It changes nobody's settings by itself and gives no right.
 *
 * Only values that AMC itself names can stand there. What a person writes, such as questions of their own, stays with them.
 */
import type { SettingsSet } from "./profiles.js";
import { isSettingId, settingAt, SETTING_IDS } from "./register.js";
import { fits, SettingsError, settingsFrom } from "./settingsStore.js";
import type { SettingControl, SettingValue } from "./settingTypes.js";
import { isOwnWay } from "../you/ownWay.js";

export const START_SETTINGS = "start.for-everybody";
export const USUAL_HERE = { id: "usual-here", title: "Usual here" } as const;

function fromWords(control: SettingControl, words: string): SettingValue | undefined {
  switch (control.kind) {
    case "switch": return words === "on" ? true : words === "off" ? false : undefined;
    case "choice": return words;
    case "number": return words.trim() === "" ? undefined : Number(words);
    case "list": return control.values === undefined ? undefined : words.split(",").map(one => one.trim()).filter(Boolean);
    default: return undefined;
  }
}
/** The value behind the words, or undefined when this AMC has no such setting, does not take the value, or the setting holds words of a person. */
function startValue(id: string, words: string): SettingValue | undefined {
  if (!isSettingId(id) || settingAt(id).once) return undefined;
  const { control } = settingAt(id), value = fromWords(control, words);
  return fits(control, value) && !isOwnWay(id, value) ? value : undefined;
}

const entries = (kept: SettingValue | null | undefined): readonly (readonly [string, string])[] =>
  typeof kept === "object" && kept !== null && !Array.isArray(kept) ? Object.entries(kept as Readonly<Record<string, string>>) : [];

/** Refuses a suggestion that nobody could use, before an owner signs it. */
export function assertStartSettings(kept: SettingValue | null): void {
  for (const [id, words] of entries(kept)) {
    if (startValue(id, words) !== undefined) continue;
    const known = SETTING_IDS.find(one => one === id);
    throw new SettingsError("VALUE_REFUSED", 400, known === undefined ? `AMC has no setting ${id}, so you cannot suggest it. See them all: amc settings list`
      : `AMC cannot suggest this for "${settingAt(known).title}". Suggest on or off, a number, or a value that AMC names. Words that a person writes stay with that person.`);
  }
}

/** The suggestion as a set, with what this AMC knows and the organisation does not decide. Null: the owner suggests nothing. */
export function startSet(kept: SettingValue | null | undefined): SettingsSet | null {
  const { source } = settingsFrom({});
  const values = Object.fromEntries(entries(kept).flatMap(([id, words]) => {
    const value = startValue(id, words);
    return value === undefined || (isSettingId(id) && source(id) === "organisation") ? [] : [[id, value]];
  }));
  return Object.keys(values).length === 0 ? null : { ...USUAL_HERE, about: "What an owner of this workspace suggests to everybody who works here.", values };
}
