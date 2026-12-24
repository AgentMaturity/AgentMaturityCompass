import type { Command } from "commander";
import { changeSettings, lastChange, SettingsError } from "./settings/settingsStore.js";

/** The commands of `amc settings` that change several settings at once, or take a change back (docs/SETTINGS.md). */
export interface SettingsCommandParts {
  /** Runs one command for the person here and prints its answer, or what went wrong. */
  readonly answer: (work: (person: string, options: { readonly workspace: string }) => string | Promise<string>) => Promise<void>;
  /** One setting as it stands now, in two lines. */
  readonly row: (person: string, workspace: string, id: string) => string;
}

export function registerSettingsSetsCommands(settings: Command, { answer, row }: SettingsCommandParts): void {
  settings.command("undo").description("Take back the last change of your own settings").action(() => answer((person, { workspace }) => {
    const before = lastChange(person);
    if (before === null) throw new SettingsError("NOTHING_TO_UNDO", 409, "There is no change to take back.");
    changeSettings(person, before, { workspace });
    return ["Taken back. Now:", ...Object.keys(before).map(id => row(person, workspace, id)), ...(lastChange(person) === null ? [] : ["Type it once more to take back the change before that."])].join("\n");
  }));
}
