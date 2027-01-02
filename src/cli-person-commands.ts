import type { Command } from "commander";
import { registerComputerCommands } from "./cli-computer-commands.js";
import { registerEvidenceSummaryCommands } from "./cli-evidence-summary-commands.js";
import { registerLeavesCommands } from "./cli-leaves-commands.js";
import { registerSettingHistoryCommands } from "./cli-setting-history-commands.js";
import { registerTakeOutCommands } from "./cli-take-out-commands.js";

/** The commands about this AMC and its settings, for the person who types: one line here for each, so that cli.ts does not grow. */
export function registerPersonCommands(program: Command): void {
  registerComputerCommands(program);
  registerSettingHistoryCommands(program);
  registerEvidenceSummaryCommands(program);
  registerTakeOutCommands(program);
  registerLeavesCommands(program);
}
