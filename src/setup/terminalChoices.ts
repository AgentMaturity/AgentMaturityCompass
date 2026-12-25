/** What a person usually wants of AMC in a terminal (docs/SETTINGS.md). A switch or a variable of one call counts more. */
import { settingsOf, type Settings } from "../settings/settingsStore.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

// A start of AMC reads this several times, before the folder may be one that it can read. The usual way is good then.
const mine = (workspace: string): Settings | null => { try { return settingsOf(terminalPerson(workspace), { workspace }); } catch { return null; } };

let never: boolean | null = null;
/** No colours, as the person usually wants it. Read once for each start of AMC. */
export function coloursOff(): boolean {
  return never ??= mine(process.cwd())?.get("terminal.colour") === "never";
}

export function menuWanted(workspace = process.cwd()): boolean {
  return mine(workspace)?.get("terminal.menu") !== false;
}

/** "How much you see" on Pro: the chat in a terminal then shows the lines for experts too. */
export const seesAll = (workspace: string): boolean => mine(workspace)?.get("look.depth") === "pro";

/** Lines without moving signs. `SCREEN_READER` says so for one call, and so the programs of the chat learn it. */
export function plainLines(workspace: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!env.SCREEN_READER && mine(workspace)?.get("terminal.screen-reader") === true) env.SCREEN_READER = "1";
  return env.TERM === "dumb" || !!env.SCREEN_READER;
}
