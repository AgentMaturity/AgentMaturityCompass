/**
 * All own settings of a person as text for an editor: one line for each, with what it does above it, and back again.
 * Lines that begin with // are for the reader. A line that is not there means what the setting began with.
 */
import { assertFits, SettingsError, settingsOf } from "./settingsStore.js";
import { isSettingId, settingAt, SETTINGS, type SettingId } from "./register.js";
import { SETTING_GROUPS, type SettingControl, type SettingValue } from "./settingTypes.js";
import { nearestSettings } from "./nearestSetting.js";

const takes = (control: SettingControl): string => {
  switch (control.kind) {
    case "switch": return "true or false";
    case "choice": return Object.keys(control.values).map(one => JSON.stringify(one)).join(", ");
    case "number": return `${control.min} to ${control.max}${control.default === null ? ", or null" : ""}`;
    case "text": return `up to ${control.longest} characters`;
    case "list": return `a list, for example ${JSON.stringify(control.values === undefined ? ["one", "two"] : Object.keys(control.values).slice(0, 2))}`;
    case "map": return "names with a word for each, for example {\"name\": \"word\"}";
  }
};

/** What a person may change by hand: not what counts for one chat only, and not what the organisation decides. */
export function settingsText(person: string): string {
  const now = settingsOf(person), mine = (Object.keys(SETTINGS) as SettingId[]).filter(id => !settingAt(id).once && now.source(id) !== "organisation");
  const lines = Object.entries(SETTING_GROUPS).flatMap(([group, { title }]) => {
    const own = mine.filter(id => settingAt(id).group === group);
    return own.length === 0 ? [] : [`  // ---- ${title} ----`, ...own.flatMap(id => {
      const { title: name, careful, control } = settingAt(id);
      return [`  // ${name}: ${takes(control)}.${careful === undefined ? "" : ` ${careful}`}`, `  ${JSON.stringify(id)}: ${JSON.stringify(now.get(id))},`];
    }), ""];
  });
  return ["// Your AMC settings. Change the values, save, and close the editor. AMC shows what changes before it counts.", "// A line that you take out goes back to what the setting began with.", "{", ...lines, "}"].join("\n");
}

/** The values in the text, null for what is not there. A refusal names the line. */
export function settingsFromText(text: string, person: string): Readonly<Record<string, SettingValue | null>> {
  const rows = text.split("\n").map(row => row.trimStart().startsWith("//") ? "" : row), plain = rows.join("\n").replace(/,(\s*\}\s*)$/, "$1");
  let found: unknown;
  try { found = JSON.parse(plain); } catch (error) {
    const at = /position (\d+)/.exec(String(error))?.[1], line = at === undefined ? null : plain.slice(0, Number(at)).split("\n").length;
    throw new SettingsError("TEXT_REFUSED", 400, `AMC cannot read this${line === null ? "" : ` from line ${line} on`}. Look for a missing comma, quotation mark or bracket there or just before it.`, { cause: error });
  }
  if (typeof found !== "object" || found === null || Array.isArray(found)) throw new SettingsError("TEXT_REFUSED", 400, "The settings must stand between { and }.");
  const place = (id: string): string => { const at = rows.findIndex(row => row.includes(JSON.stringify(id))); return at < 0 ? "" : `Line ${at + 1}: `; };
  const values = found as Readonly<Record<string, SettingValue | null>>, now = settingsOf(person);
  for (const [id, value] of Object.entries(values)) {
    if (!isSettingId(id) || settingAt(id).once) { const near = nearestSettings(id, (Object.keys(SETTINGS) as SettingId[]).filter(one => !settingAt(one).once)); throw new SettingsError("SETTING_UNKNOWN", 404, `${place(id)}AMC has no setting ${id}.${near.length === 0 ? "" : ` Did you mean ${near.join(" or ")}?`}`); }
    try { assertFits(settingAt(id), value); } catch (error) { throw new SettingsError("VALUE_REFUSED", 400, `${place(id)}${(error as Error).message}`, { cause: error }); }
  }
  return Object.fromEntries((Object.keys(SETTINGS) as SettingId[]).filter(id => !settingAt(id).once && now.source(id) !== "organisation").map(id => [id, values[id] ?? null]));
}
