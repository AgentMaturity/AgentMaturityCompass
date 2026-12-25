/** docs/SETTINGS_LIST.md is written from the registers. After a change: npx vitest run tests/settings/docs.test.ts -u */
import { expect, test } from "vitest";
import { shown } from "../../src/cli-settings-commands.js";
import { KEEPERS } from "../../src/settings/keptSettings.js";
import { settingAt, SETTING_IDS } from "../../src/settings/register.js";
import { SETTING_GROUPS, TAKES_EFFECT, type Setting, type SettingControl } from "../../src/settings/settingTypes.js";

type Row = Omit<Setting, "page" | "chat"> & { readonly id: string; readonly file?: string; readonly at?: string };
const ROWS: readonly Row[] = [...SETTING_IDS.filter(id => id !== "chat.private").map(id => ({ ...settingAt(id), id })), ...KEEPERS.flatMap(({ file, settings }) => Object.entries(settings).map(([id, setting]) => ({ ...setting, id, file })))];

function values(control: SettingControl): string {
  switch (control.kind) {
    case "switch": return "on or off";
    case "choice": return Object.entries(control.values).map(([value, words]) => `\`${value}\` (${words})`).join(", ");
    case "number": return `a number from ${control.min} to ${control.max}${control.unit === undefined ? "" : ` ${control.unit}`}`;
    case "text": return `up to ${control.longest} characters`;
    case "list": return `up to ${control.most} entries`;
    default: return `up to ${control.most} entries with a name`;
  }
}

const lines = (row: Row): string[] => [`### ${row.title}`, "", row.help, ...(row.careful === undefined ? [] : ["", row.careful]), "", `- Name: \`${row.id}\``, `- Can be: ${values(row.control)}`,
  `- Without your choice: ${shown(row, row.control.default)}`, `- Counts: ${TAKES_EFFECT[row.takesEffect].toLowerCase()}`,
  ...(row.file === undefined ? [] : [`- For everybody in the workspace. It stands in \`${row.file}\` under \`${row.at}\`. Only an owner changes it.`]), ""];

test("the list of every setting", async () => {
  const groups = Object.entries(SETTING_GROUPS).flatMap(([id, { title, about }]) => {
    const own = ROWS.filter(({ group }) => group === id);
    return own.length === 0 ? [] : [`## ${title}`, "", about, "", ...own.flatMap(lines)];
  });
  const page = ["# Every setting of AMC", "",
    "[Settings](SETTINGS.md) says how settings work, who may change them and where AMC keeps them. This list is written from the program itself.", "", ...groups].join("\n");
  await expect(page).toMatchFileSnapshot("../../docs/SETTINGS_LIST.md");
});
