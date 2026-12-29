import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { assertHoursAllowed } from "./auth/signInTime.js";
import { registerSettingsSetsCommands } from "./cli-settings-sets-commands.js";
import { settingsAt, type SettingsThen } from "./evidence/settingsAt.js";
import { changeKept, keptSetting, keptView, looserSettings, type KeptSettingView } from "./settings/keptSettings.js";
import { nearestSettings } from "./settings/nearestSetting.js";
import { isSettingId, settingAt } from "./settings/register.js";
import { changeSettings, resetSettings, SettingsError, settingsEverywhere, startsWith } from "./settings/settingsStore.js";
import { ORGANISATION_BEGAN } from "./settings/startValues.js";
import { settingsView, type SettingView } from "./settings/settingsView.js";
import { inWords, SETTING_GROUPS, type Setting, type SettingValue } from "./settings/settingTypes.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { VAULT_LOCKED_MESSAGE } from "./vault/vaultLockedError.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { THIS_COMPUTER } from "./you/personalFile.js";

/** `amc settings`: the settings of the person at this terminal and of the workspace in this folder (docs/SETTINGS.md), with the files and the rules of the settings page. */
const NOBODY_HERE = "AMC cannot check the accounts of this folder, so it does not know which settings are yours. Look at them with: amc user verify";

function whose(workspace: string): string {
  const person = terminalPerson(workspace);
  if (person === null) throw new Error(NOBODY_HERE);
  return person;
}

/** A value as a person types it. */
export function shown({ control }: Pick<Setting, "control">, value: SettingValue | null): string {
  return control.kind === "choice" && value !== null ? `${String(value)} (${inWords(control, value)})` : inWords(control, value);
}
/** The values of a setting that takes only certain ones, each with its words. */
const choicesOf = ({ control }: Pick<Setting, "control">): readonly (readonly [string, string])[] =>
  control.kind === "choice" || control.kind === "list" ? Object.entries(control.values ?? {}) : [];

const ON_OFF: Readonly<Record<string, boolean>> = { on: true, yes: true, true: true, off: false, no: false, false: false };

/** The typed words as a value of this setting. A word that does not fit goes on as it is, and the store says what fits. */
export function typed({ control }: Pick<Setting, "control">, words: readonly string[]): SettingValue {
  const text = words.join(" ");
  switch (control.kind) {
    case "switch": return ON_OFF[text.toLowerCase()] ?? text;
    case "number": return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
    case "list": return [...words];
    case "map": {
      // "name = value" and "name=value", one or several, also with a comma between them.
      const entries = text.trim().split(/[\s,]+(?=[^\s,=]+\s*=)/u).map(entry => entry.split("=").map(part => part.trim()).join("="));
      return entries.length > 0 && entries.every(entry => entry.includes("=") && !/[\s,]/u.test(entry)) ? Object.fromEntries(entries.map(entry => [entry.split("=", 1)[0]!, entry.slice(entry.indexOf("=") + 1)])) : text;
    }
    default: return text;
  }
}

/** The way to the right name. */
function maybe(typed: string, all: readonly { readonly id: string }[]): string {
  const near = nearestSettings(typed, all.map(({ id }) => id));
  return near.length > 0 ? `Did you mean ${near.join(" or ")}?` : "See all of them: amc settings list";
}

/** A person's own setting, or one that counts for everybody in the workspace of this folder. */
type Row = SettingView | KeptSettingView;
const FROM = { default: "", you: " · your choice", organisation: " · set by your organisation", workspace: " · set for this workspace" } as const;
/** The value that counts without a choice of the person, and whether the organisation gave it. */
const startOf = (row: Row): SettingValue | undefined => "start" in row ? row.start : undefined;
const began = (row: Row): boolean => row.from === "default" && startOf(row) !== undefined;
const short = (row: Row): string => `${row.id}  ${shown(row, row.value)}${FROM[row.from]}\n   ${row.title}. ${row.help}${began(row) ? ` ${ORGANISATION_BEGAN}` : ""}`;

/** Why this value does nothing yet, for example without an account. */
const noted = (row: Row): readonly string[] => "note" in row && row.note !== undefined ? [`   ${row.note}`] : [];

/** Every word must be found somewhere in the setting. */
function found(row: Row, words: readonly string[]): boolean {
  const text = [row.id, row.title, row.help, row.find ?? "", ...choicesOf(row).map(([, label]) => label)].join(" ").toLowerCase();
  return words.every(word => text.includes(word.toLowerCase()));
}

function whole(row: Row): string {
  const { control } = row;
  return [short(row),
    ...(choicesOf(row).length > 0 ? [`   Choices: ${choicesOf(row).map(([value, label]) => `${value} (${label})`).join(", ")}`] : []),
    ...(control.kind === "number" ? [`   From ${control.min} to ${control.max}`] : []),
    `   Without your choice: ${shown(row, startOf(row) ?? control.default)}`, `   Counts: ${row.takesEffect.toLowerCase()}`,
    ...("file" in row ? [`   For everybody in this workspace. It stands in ${row.file} under ${row.at}, and only an owner changes it.`] : []),
    ...(row.careful === undefined ? [] : [`   Before you change it: ${row.careful}`]), ...noted(row)].join("\n");
}

/** `--json` belongs to `amc settings` too, which takes it before its own commands see it. */
export const wantsJson = (command: Command): boolean => command.opts<{ json?: boolean }>().json === true || command.parent?.opts<{ json?: boolean }>().json === true;

/** Whoever types here holds the folder with the records. */
const HERE = new Set(["AUDITOR"]);
function stood({ day, settings, unread }: SettingsThen, words: readonly string[], json: boolean): string {
  const hits = settings.filter(row => words.every(word => `${row.id} ${row.title}`.toLowerCase().includes(word.toLowerCase())));
  if (json) return JSON.stringify({ day, settings: hits.map(({ id, title, file, known, value }) => ({ id, title, file, known, value })), unread }, null, 2);
  return [`How the settings of this workspace stood at the end of ${day}, by the signed notes of each change:`,
    ...hits.map(row => `${row.id}  ${row.known ? shown(row, row.value) : "not known"}\n   ${row.title}`),
    ...(hits.some(({ known }) => !known) ? ["Not known: this file was signed later without a note, or a note does not pass its check. See the notes: amc settings history"] : []),
    "Your own settings have no history, because AMC does not sign them."].join("\n");
}

/** Changes one signed setting of the workspace here, with the checks of the settings page. The key store says who may sign. */
async function changeHere(workspace: string, id: string, value: SettingValue | null, confirmed: boolean): Promise<void> {
  const { files, settings } = keptView(workspace), { file } = settings.find(row => row.id === id)!;
  try {
    await changeKept({ workspace, ownerId: null, checkOwner: () => undefined, values: { [id]: value }, seen: files.find(one => one.file === file)!.seen, confirmed });
  } catch (error) {
    if (error instanceof SettingsError && error.code === "WEAKER_NEEDS_YES") throw new Error(`${error.message} To do it anyway, add --yes.`, { cause: error });
    if (error instanceof SettingsError && error.code === "VAULT_LOCKED") throw new Error(VAULT_LOCKED_MESSAGE, { cause: error });
    throw error;
  }
}

export function registerSettingsCommands(program: Command): void {
  /** Runs one command for the person here and prints its answer, or what went wrong. */
  const answer = async (work: (person: string, options: { readonly workspace: string }) => string | Promise<string>): Promise<void> => {
    const workspace = process.cwd();
    try { console.log(escapeTerminalControls(await work(whose(workspace), { workspace }))); } catch (error) {
      console.error(escapeTerminalControls(toErrorMessage(error)));
      process.exitCode = 1;
    }
  };
  const rows = (person: string, workspace: string): readonly Row[] => [...settingsView(person).settings, ...(existsSync(join(workspace, ".amc")) ? keptView(workspace).settings : [])];
  const one = (person: string, workspace: string, id: string): Row => {
    const row = rows(person, workspace).find(setting => setting.id === id);
    if (row === undefined) throw new SettingsError("SETTING_UNKNOWN", 404, keptSetting(id) === undefined ? `AMC has no setting ${id}. ${maybe(id, rows(person, workspace))}` : `${id} belongs to a workspace. Go to the folder of the workspace first.`);
    return row;
  };
  const change = (id: string, value: SettingValue | null, yes = false): Promise<void> => answer(async (person, { workspace }) => {
    const row = one(person, workspace, id);
    if (person !== THIS_COMPUTER) assertHoursAllowed(workspace, { [id]: value });
    if ("file" in row) await changeHere(workspace, id, value, yes);
    else if (row.asks !== undefined && value !== null && value !== row.control.default && !yes) throw new Error(`${row.asks} To do it anyway, add --yes.`);
    else changeSettings(person, { [id]: value }, { workspace });
    const now = one(person, workspace, id);
    return [short(now), ...(value === null ? [] : noted(now))].join("\n");
  });
  const YES = ["--yes", "change it also when AMC would ask first"] as const;

  const settings = program.command("settings").description("Show and change how AMC looks and works for you").option("--json", "JSON output")
    .action(({ json }: { json?: boolean }) => answer((person, { workspace }) => {
      const view = settingsView(person), all = rows(person, workspace), chosen = all.filter(row => row.from !== "default" || began(row));
      if (json) return JSON.stringify({ ...view, settings: all }, null, 2);
      return [person === THIS_COMPUTER ? "Your settings, for the terminal of this computer. An account in the browser has its own."
        : settingsEverywhere(person) ? "Your settings. They count in every folder on this computer, here and on the page." : "Your settings, for your account in this folder.",
        ...(view.problem === null ? [] : [view.problem]), ...chosen.map(short), ...(chosen.every(began) ? ["You changed nothing yet."] : []),
        `AMC has ${all.length} settings. See them all: amc settings list`, "Look for one: amc settings list thinking"].join("\n");
    }));
  settings.command("list [words...]").description("Show all settings, or the ones with these words").option("--json", "JSON output")
    .option("--weaker", "only the ones that make AMC less strict than it came").option("--at <day>", "how the settings of the workspace stood at the end of a day, such as 2026-12-01")
    .action((words: string[], { weaker, at }: { weaker?: boolean; at?: string }, command: Command) => answer((person, { workspace }) => {
      const here = existsSync(join(workspace, ".amc"));
      if ((weaker || at !== undefined) && !here) throw new SettingsError("NO_FILE", 404, "There is no workspace here. Go to its folder first.");
      if (weaker && at !== undefined) throw new SettingsError("INPUT_INVALID", 400, "Use --weaker or --at, not both.");
      if (at !== undefined) return stood(settingsAt(workspace, at, HERE), words, wantsJson(command));
      const looser = weaker ? looserSettings(workspace) : null;
      if (looser !== null) for (const { problem } of keptView(workspace).files) if (problem !== null) throw new SettingsError("NOT_CHECKED", 409, problem);
      const hits = rows(person, workspace).filter(row => found(row, words) && (looser === null || looser.has(row.id)));
      if (wantsJson(command)) return JSON.stringify(hits, null, 2);
      if (looser !== null) return [hits.length === 0 ? "No setting of this workspace makes AMC less strict than it came." : "These settings make AMC less strict than it came:",
        ...hits.map(row => `${short(row)}\n   AMC came with: ${shown(row, row.control.default)}`), "Your own settings are not in this list, because they never make a rule of the workspace less strict."].join("\n");
      if (hits.length === 0) return `No setting has the words ${words.join(" ")}.`;
      return Object.entries(SETTING_GROUPS).flatMap(([id, { title }]) => { const own = hits.filter(row => row.group === id); return own.length === 0 ? [] : [`${title}\n`, ...own.map(short), ""]; }).join("\n");
    }));
  settings.command("get <name>").description("Show one setting with everything it can be").option("--json", "JSON output")
    .action((name: string, _options: unknown, command: Command) => answer((person, { workspace }) => {
      const row = one(person, workspace, name);
      if (wantsJson(command)) return JSON.stringify(row, null, 2);
      const problem = "file" in row ? keptView(workspace).files.find(({ file }) => file === row.file)?.problem ?? null : null;
      return problem === null ? whole(row) : `${whole(row)}\n   ${problem}`;
    }));
  settings.command("set <name> <value...>").description("Change one setting").option(...YES)
    .action((name: string, words: string[], { yes }: { yes?: boolean }) => {
      const setting = isSettingId(name) ? settingAt(name) : keptSetting(name);
      return change(name, setting === undefined ? null : typed(setting, words), yes);
    });
  settings.command("reset [name]").description("Put one setting back, or all of your own").option("--all", "put every setting of yours back").option(...YES)
    .action((name: string | undefined, { all, yes }: { all?: boolean; yes?: boolean }) => {
      if (name !== undefined && !all) return change(name, null, yes);
      return answer((person, options) => {
        if (name !== undefined || !all) throw new SettingsError("INPUT_INVALID", 400, "Say which setting to put back: amc settings reset look.theme. To put everything back: amc settings reset --all");
        resetSettings(person, options);
        return `All your settings are back to what AMC came with.${Object.keys(startsWith(person)).length === 0 ? "" : " Where your organisation chose a value to begin with, that one counts."}`;
      });
    });
  registerSettingsSetsCommands(settings, { answer, row: (person, workspace, id) => short(one(person, workspace, id)) });
}
