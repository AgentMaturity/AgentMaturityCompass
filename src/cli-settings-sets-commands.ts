import type { Command } from "commander";
import { forgetSet, keepSet, settingsSets } from "./settings/profiles.js";
import { isSettingId, settingAt } from "./settings/register.js";
import { changeSettings, lastChange, SettingsError, settingsOf } from "./settings/settingsStore.js";
import { inWords, type SettingValue } from "./settings/settingTypes.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** The commands of `amc settings` that change several settings at once, or take a change back (docs/SETTINGS.md). */
export interface SettingsCommandParts {
  /** Runs one command for the person here and prints its answer, or what went wrong. */
  readonly answer: (work: (person: string, options: { readonly workspace: string }) => string | Promise<string>) => Promise<void>;
  /** One setting as it stands now, in two lines. */
  readonly row: (person: string, workspace: string, id: string) => string;
}
type Values = Readonly<Record<string, SettingValue | null>>;

/** Shows what these values would change, asks, and changes it. Without a terminal it changes nothing unless `yes` says so. */
async function useValues(person: string, workspace: string, values: Values, { yes, done, again }: { readonly yes: boolean; readonly done: string; readonly again: string }): Promise<string> {
  const now = settingsOf(person);
  const rows = Object.entries(values).flatMap(([id, value]) => {
    if (!isSettingId(id)) return [];
    const { control, title, careful } = settingAt(id), next = value ?? control.default, held = now.get(id) as SettingValue | null;
    return JSON.stringify(held) === JSON.stringify(next) ? [] : [{ id, value, line: `${id}  ${inWords(control, held)} -> ${inWords(control, next)}\n   ${title}.${careful === undefined || value === null ? "" : ` ${careful}`}` }];
  });
  if (rows.length === 0) return "Nothing would change. You have all of this already.";
  console.log(escapeTerminalControls(["This would change:", ...rows.map(({ line }) => line), ""].join("\n")));
  if (!yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return `Nothing changed. To do it: ${again} --yes`;
    const { default: inquirer } = await import("inquirer");
    const { go } = await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: "Change this?", default: true }]);
    if (!go) return "Nothing changed.";
  }
  changeSettings(person, Object.fromEntries(rows.map(({ id, value }) => [id, value])), { workspace });
  return `${done} To take it back: amc settings undo`;
}

export function registerSettingsSetsCommands(settings: Command, { answer, row }: SettingsCommandParts): void {
  settings.command("undo").description("Take back the last change of your own settings").action(() => answer((person, { workspace }) => {
    const before = lastChange(person);
    if (before === null) throw new SettingsError("NOTHING_TO_UNDO", 409, "There is no change to take back.");
    changeSettings(person, before, { workspace });
    return ["Taken back. Now:", ...Object.keys(before).map(id => row(person, workspace, id)), ...(lastChange(person) === null ? [] : ["Type it once more to take back the change before that."])].join("\n");
  }));
  settings.command("sets").description("Show the ready sets of settings and your own").option("--keep <name>", "keep your settings as they are now as a set").option("--remove <name>", "remove a set of your own")
    .action(({ keep, remove }: { keep?: string; remove?: string }) => answer((person, options) => {
      if (keep !== undefined && remove !== undefined) throw new SettingsError("INPUT_INVALID", 400, "Use --keep or --remove, not both.");
      if (keep !== undefined) return `AMC keeps your settings as ${keepSet(person, keep, options)}.`;
      if (remove !== undefined) { forgetSet(person, remove, options); return `The set ${remove} is gone. Your settings stay as they are.`; }
      return [...settingsSets(person).map(({ id, about }) => `${id}\n   ${about}`), "", "See what one changes, and use it: amc settings use careful"].join("\n");
    }));
  settings.command("use <set>").description("Show what a set of settings changes, and use it").option("--yes", "use it without a question")
    .action((name: string, { yes = false }: { yes?: boolean }) => answer((person, { workspace }) => {
      const set = settingsSets(person).find(({ id, title }) => id === name || title.toLowerCase() === name.toLowerCase());
      if (set === undefined) throw new SettingsError("SET_UNKNOWN", 404, `AMC has no set called ${name}. See them all: amc settings sets`);
      return useValues(person, workspace, set.values, { yes, done: `You use ${set.title} now.`, again: `amc settings use ${JSON.stringify(set.id)}` });
    }));
}
