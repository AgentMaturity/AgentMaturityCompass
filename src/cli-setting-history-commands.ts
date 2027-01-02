import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { wantsJson } from "./cli-settings-commands.js";
import { settingHistory } from "./evidence/settingChanges.js";
import { assertChatPerson } from "./session/chatRows.js";
import { keptSetting } from "./settings/keptSettings.js";
import { SettingsError } from "./settings/settingsStore.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** Whoever types here holds the folder with the records, so the answer names the owners as it does for an auditor. */
const HERE = new Set(["AUDITOR"]);

/** `amc settings history`: who changed which setting of this workspace (docs/SETTINGS.md). */
export function registerSettingHistoryCommands(program: Command): void {
  program.commands.find(command => command.name() === "settings")!.command("history [name]").description("Show who changed the settings of this workspace").option("--json", "JSON output")
    .action((name: string | undefined, _options: unknown, command: Command) => {
      const workspace = process.cwd();
      try {
        assertChatPerson(workspace);
        if (!existsSync(join(workspace, ".amc"))) throw new SettingsError("NO_FILE", 404, "There is no workspace here. Go to its folder first.");
        const history = settingHistory(workspace, HERE), changes = history.changes.filter(({ id }) => name === undefined || id === name);
        if (name !== undefined && changes.length === 0 && keptSetting(name) === undefined) throw new SettingsError("SETTING_UNKNOWN", 404, `This workspace has no setting ${name}. Your own settings have no history, because AMC does not sign them.`);
        if (wantsJson(command)) { console.log(JSON.stringify({ changes, unread: history.unread }, null, 2)); return; }
        console.log(escapeTerminalControls([
          changes.length === 0 ? "Nobody changed this." : "What changed for everybody in this workspace, newest first:",
          ...changes.flatMap(({ id, title, from, to, weaker, at, who, through, record }) => [`${id}  from ${from} to ${to}${weaker ? " · less strict" : ""}`,
            `   ${title}. ${new Date(at).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" })}, ${who ?? (through === "terminal" ? "in a terminal" : "by an owner")}. Record ${record}`]),
          ...(history.unread === 0 ? [] : [`${history.unread} ${history.unread === 1 ? "record does" : "records do"} not pass the check, so AMC shows nothing of ${history.unread === 1 ? "it" : "them"}. Type: amc verify`])
        ].join("\n")));
      } catch (error) {
        console.error(escapeTerminalControls(toErrorMessage(error)));
        process.exitCode = 1;
      }
    });
}
