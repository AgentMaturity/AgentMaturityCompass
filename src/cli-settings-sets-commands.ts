import type { Command } from "commander";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keptView } from "./settings/keptSettings.js";
import { forgetSet, keepSet, settingsSets, type SettingsSet } from "./settings/profiles.js";
import { isSettingId, settingAt, type SettingId } from "./settings/register.js";
import { changeSettings, lastChange, SettingsError, settingsOf, settingsPath, startsWith } from "./settings/settingsStore.js";
import { settingsFromText, settingsText } from "./settings/handEdit.js";
import { USUAL_HERE } from "./settings/startSettings.js";
import { inWords, type SettingValue } from "./settings/settingTypes.js";
import { PROGRAM_FILES, readAnySettings } from "./settings/otherPrograms.js";
import { bringLines, MOST_FILE_CHARACTERS, settingsFile } from "./settings/transfer.js";
import { assertAboutYouAllowed } from "./you/aboutYouPerson.js";
import { editWords } from "./setup/nativeChatEditor.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** The commands of `amc settings` that change several settings at once, or take a change back (docs/SETTINGS.md). */
export interface SettingsCommandParts {
  /** Runs one command for the person here and prints its answer, or what went wrong. */
  readonly answer: (work: (person: string, options: { readonly workspace: string }) => string | Promise<string>) => Promise<void>;
  /** One setting as it stands now, in two lines. */
  readonly row: (person: string, workspace: string, id: string) => string;
}
type Values = Readonly<Record<string, SettingValue | null>>;

/** The set of this workspace, when an owner suggests one, then the ready ones and the person's own. */
function setsHere(person: string, workspace: string): readonly SettingsSet[] {
  const start = existsSync(join(workspace, ".amc")) ? keptView(workspace).start : null;
  return [...(start === null ? [] : [start]), ...settingsSets(person)];
}

/** Shows what these values would change, asks, and changes it. Without a terminal it changes nothing unless `yes` says so. */
async function useValues(person: string, workspace: string, values: Values, { yes, done, again, lines = [], also }: { readonly yes: boolean; readonly done: string; readonly again: string; readonly lines?: readonly string[]; readonly also?: () => void }): Promise<string> {
  const now = settingsOf(person), start = startsWith(person);
  const rows = Object.entries(values).flatMap(([id, value]) => {
    if (!isSettingId(id)) return [];
    const { control, title, asks, careful } = settingAt(id), next = value ?? start[id] ?? control.default, held = now.get(id) as SettingValue | null;
    return JSON.stringify(held) === JSON.stringify(next) ? [] : [{ id, value, line: `${id}  ${inWords(control, held)} -> ${inWords(control, next)}\n   ${title}.${careful === undefined || value === null ? "" : ` ${asks ?? careful}`}` }];
  });
  if (rows.length === 0 && lines.length === 0) return "Nothing would change. You have all of this already.";
  console.log(escapeTerminalControls(["This would change:", ...rows.map(({ line }) => line), ...lines, ""].join("\n")));
  if (!yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return `Nothing changed. To do it: ${again} --yes`;
    const { default: inquirer } = await import("inquirer");
    const { go } = await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: "Change this?", default: true }]);
    if (!go) return "Nothing changed.";
  }
  also?.();
  if (rows.length > 0) changeSettings(person, Object.fromEntries(rows.map(({ id, value }) => [id, value])), { workspace });
  return `${done} To take it back: amc settings undo`;
}

export function registerSettingsSetsCommands(settings: Command, { answer, row }: SettingsCommandParts): void {
  settings.command("undo").description("Take back the last change of your own settings").option("--yes", "also when words of chats go by it").action(({ yes = false }: { yes?: boolean }) => answer((person, { workspace }) => {
    const before = lastChange(person);
    if (before === null) throw new SettingsError("NOTHING_TO_UNDO", 409, "There is no change to take back.");
    const asking = Object.entries(before).map(([id, value]) => ({ value, ...settingAt(id as SettingId) })).find(({ asks, value, control }) => asks !== undefined && value !== null && value !== control.default);
    if (asking !== undefined && !yes) throw new SettingsError("INPUT_INVALID", 409, `${asking.asks} To take the change back anyway: amc settings undo --yes`);
    changeSettings(person, before, { workspace });
    return ["Taken back. Now:", ...Object.keys(before).map(id => row(person, workspace, id)), ...(lastChange(person) === null ? [] : ["Type it once more to take back the change before that."])].join("\n");
  }));
  settings.command("sets").description("Show the ready sets of settings and your own").option("--keep <name>", "keep your settings as they are now as a set").option("--remove <name>", "remove a set of your own")
    .action(({ keep, remove }: { keep?: string; remove?: string }) => answer((person, options) => {
      if (keep !== undefined && remove !== undefined) throw new SettingsError("INPUT_INVALID", 400, "Use --keep or --remove, not both.");
      if (keep !== undefined) return `AMC keeps your settings as ${keepSet(person, keep, options)}.`;
      if (remove !== undefined) { forgetSet(person, remove, options); return `The set ${remove} is gone. Your settings stay as they are.`; }
      return [...setsHere(person, options.workspace).map(({ id, about }) => `${id}\n   ${about}`), "", "See what one changes, and use it: amc settings use careful"].join("\n");
    }));
  settings.command("use <set>").description("Show what a set of settings changes, and use it").option("--yes", "use it without a question")
    .action((name: string, { yes = false }: { yes?: boolean }) => answer((person, { workspace }) => {
      const set = setsHere(person, workspace).find(({ id, title }) => id === name || title.toLowerCase() === name.toLowerCase());
      if (set === undefined) throw new SettingsError("SET_UNKNOWN", 404, `AMC has no set called ${name}. See them all: amc settings sets`);
      return useValues(person, workspace, set.id === USUAL_HERE.id ? nothingCareful(set.values) : set.values, { yes, done: `You use ${set.title} now.`, again: `amc settings use ${JSON.stringify(set.id)}` });
    }));
  settings.command("edit").description("Change all your settings as text in your own editor").action(() => answer(async (person, { workspace }) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new SettingsError("NO_TERMINAL", 409, "This opens your editor, so type it yourself in a terminal. For one setting: amc settings set look.theme dark");
    let text = settingsText(person);
    for (;;) {
      const edited = await editWords(text, process.env, "amc-settings.jsonc");
      if (edited.problem !== undefined) console.log(escapeTerminalControls(edited.problem.replace("Your words are still here.", "Nothing changed.")));
      if (edited.text === null) return "Your settings stay as they are.";
      text = edited.text;
      try { return await useValues(person, workspace, settingsFromText(text, person), { yes: false, done: "Your settings are changed.", again: "amc settings edit" }); } catch (error) {
        if (!(error instanceof SettingsError) || !["TEXT_REFUSED", "SETTING_UNKNOWN", "VALUE_REFUSED"].includes(error.code)) throw error;
        console.log(escapeTerminalControls(error.message));
      }
      const { default: inquirer } = await import("inquirer");
      if (!(await inquirer.prompt<{ again: boolean }>([{ type: "confirm", name: "again", message: "Open the editor again with your text?", default: true }])).again) return "Nothing changed. Your settings stay as they are.";
    }
  }));
  settings.command("path").description("Show the file with your settings").action(() => answer(person => `${settingsPath(person)}\n${existsSync(settingsPath(person)) ? "" : "It is not there yet, because you changed nothing. "}AMC writes this file itself. Change your settings with: amc settings edit`));
  settings.command("export [file]").description("Save your settings in a file, or show them").option("--about-me", "also take your lines of About you, your name for commits and the words that an AI does not see")
    .action((path: string | undefined, { aboutMe = false }: { aboutMe?: boolean }) => answer(person => {
      const text = settingsFile(person, aboutMe);
      if (path === undefined) return text.trimEnd();
      try { writeFileSync(path, text, { mode: 0o600, flag: "wx" }); } catch (error) {
        throw new SettingsError("FILE_NOT_SAVED", 409, (error as NodeJS.ErrnoException).code === "EEXIST" ? `${path} is there already. Choose another name.` : `AMC could not write ${path}.`, { cause: error });
      }
      return `Your settings are in ${path}. The file holds no key and no password. Bring them to another AMC with: amc settings import ${path}`;
    }));
  settings.command("import [file]").description("Show what a file with settings changes, and use it").option("--from <program>", "read the settings of claude, codex or pi on this computer").option("--yes", "use it without a question").option("--about-me", "also take the lines about you in it")
    .action((named: string | undefined, { yes = false, aboutMe = false, from }: { yes?: boolean; aboutMe?: boolean; from?: string }) => answer((person, { workspace }) => {
      const usual = from === undefined ? undefined : Object.hasOwn(PROGRAM_FILES, from) ? PROGRAM_FILES[from]!() : null, path = named ?? usual;
      if (typeof path !== "string" || (named !== undefined && from !== undefined)) throw new SettingsError("INPUT_INVALID", 400, "Name a file, or a program: amc settings import --from codex. AMC knows claude, codex and pi.");
      const { title, values, lines, left } = readAnySettings(fileText(path));
      const taken = aboutMe ? lines : [];
      if (taken.length > 0) assertAboutYouAllowed(workspace);
      for (const { what, why } of left) console.log(escapeTerminalControls(`Stays behind: ${what}. ${why}`));
      const free = nothingCareful(values);
      if (lines.length > taken.length) console.log(`The file has ${lines.length} lines about you. Take them with --about-me.`);
      return useValues(person, workspace, free, { yes, done: `${title} are here now.`, again: `amc settings import ${from === undefined ? JSON.stringify(path) : `--from ${from}`}`,
        lines: taken.map(({ text }) => `About you: ${text}`), also: () => bringLines(person, taken, { workspace }) });
    }));
}

/** The words of a file that the person named. */
function fileText(path: string): string {
  try {
    if (statSync(path).size > MOST_FILE_CHARACTERS) throw new SettingsError("FILE_REFUSED", 400, "This file is too large for a file with settings.");
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof SettingsError) throw error;
    throw new SettingsError("FILE_REFUSED", 400, `AMC cannot open ${path}.`, { cause: error });
  }
}

/** A setting that costs something or sends words to a company does not come along from elsewhere: AMC names it, and the person chooses it by itself. */
function nothingCareful(values: Values): Values {
  const careful = Object.entries(values).flatMap(([id, value]) => isSettingId(id) && settingAt(id).careful !== undefined && JSON.stringify(value) !== JSON.stringify(settingAt(id).control.default) ? [id] : []);
  for (const id of careful) console.log(`Stays behind: ${id}. ${settingAt(id).careful} Change it yourself with: amc settings set ${id}`);
  return Object.fromEntries(Object.entries(values).filter(([id]) => !careful.includes(id as SettingId)));
}
