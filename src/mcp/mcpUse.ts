/**
 * Which tool programs are on in a folder, and which of them a chat needs: `<AMC home>/state/mcp-use/this-computer.json`
 * (src/you/personalFile.ts). The terminal and the page share this one list. It stands outside the project, so neither a Git
 * file nor an agent in the fence can switch something on.
 *
 * The list only chooses among servers that have a yes in the folder. It gives no right, and each start checks the yes again.
 */
import { z } from "zod";
import { workspaceScope } from "../keys/highWater.js";
import { PersonalFile, THIS_COMPUTER, type PersonalFileRefusal } from "../you/personalFile.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";

/** `user:notes` or `project:notes`, so that two servers with one name stay apart. */
export const mcpUseName = z.string().regex(/^(?:user|project):[a-zA-Z0-9_-]{1,32}$/);
const fileSchema = z.strictObject({ type: z.literal("amc.mcp-use"), version: z.literal(1),
  folders: z.record(z.string().regex(/^[a-f0-9]{16}$/), z.record(mcpUseName, z.enum(["on", "must"]))),
  /** Off in all folders, whatever a folder says. Only servers of the person: one of a project stands in its own folder. */
  nowhere: z.array(z.string().regex(/^user:[a-zA-Z0-9_-]{1,32}$/)).max(256).optional() });
type McpUse = Readonly<z.infer<typeof fileSchema>>;
/** `must`: a chat does not start without it. */
export type McpUseState = "on" | "must" | "off";

/** A refusal with a sentence for the person. */
export class McpUseError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "McpUseError"; }
}
const REFUSED: Readonly<Record<PersonalFileRefusal, string>> = {
  AGENT_PROCESS: "An AI started this AMC, so AMC does not switch tool programs on or off. Do it in a terminal of your own.",
  BUSY: "Another AMC window is saving which tool programs are on. Try again.",
  NO_ACCESS: "AMC could not change the list of the tool programs that are on. Look at the folder state/mcp-use in the AMC home folder. Your computer account must be able to read and write there.",
  DAMAGED: "AMC cannot read which tool programs are on, so none starts by itself. Move the file state/mcp-use/this-computer.json in the AMC home folder away. Then switch them on again.",
  TOO_MUCH_KEPT: "AMC cannot keep more tool programs switched on. Switch some off first."
};
export const MCP_USE_UNREADABLE = "AMC cannot read which tool programs are on, so none starts by itself. See them: amc mcp list";
const file = new PersonalFile<McpUse>({ folder: "mcp-use", maxBytes: 256 * 1024, schema: fileSchema,
  nothing: Object.freeze({ type: "amc.mcp-use", version: 1, folders: {} }), refused: why => new McpUseError(why, REFUSED[why]) });

const options = (workspace: string, amcHome: string | undefined) => ({ workspace, ...(amcHome === undefined ? {} : { amcHome }) });

/** The servers that are on in this folder, by name, or "damaged": then none starts. */
export function mcpInUse(workspace: string, amcHome?: string): Readonly<Record<string, "on" | "must">> | "damaged" {
  const use = file.read(THIS_COMPUTER, options(workspace, amcHome));
  return use === "damaged" ? use : Object.fromEntries(Object.entries(use.folders[workspaceScope(workspace)] ?? {}).filter(([name]) => !use.nowhere?.includes(name)));
}

/** The servers that the person switched off in all folders. A list that AMC cannot read names none, and then none starts by itself. */
export function mcpOffEverywhere(amcHome?: string): readonly string[] {
  const use = file.read(THIS_COMPUTER, amcHome === undefined ? {} : { amcHome });
  return use === "damaged" ? [] : use.nowhere ?? [];
}
export const offEverywhereWords = (id: string): string => `${id} is off in all folders. Switch it on again first: amc mcp on ${id} --everywhere`;

/** Off in all folders, or back: then each folder counts again as it was. The same rules for the row as below. */
export function switchMcpEverywhere(workspace: string, name: string, off: boolean, amcHome?: string): { readonly recorded: boolean } {
  let recorded = true;
  file.change(THIS_COMPUTER, use => {
    const { nowhere = [], ...rest } = use;
    if (nowhere.includes(name) === off) return use;
    try { recordNativeMcpPinAudit(workspace, { serverId: name.slice(name.indexOf(":") + 1), status: off ? "off-everywhere" : "counts-again" }); }
    catch {
      if (!off) throw new McpUseError("NO_RECORD", "AMC could not write its record, so nothing was switched on (is the vault unlocked? amc vault unlock).");
      recorded = false;
    }
    const now = off ? [...nowhere, name].sort() : nowhere.filter(one => one !== name);
    return now.length === 0 ? rest : { ...rest, nowhere: now };
  }, options(workspace, amcHome));
  return { recorded };
}

/**
 * Switches one server and leaves a signed row. On and must need the row, so they wait for an open vault. Off only takes
 * something away: it works with a locked vault too, and `recorded` says whether the row could be written.
 */
export function switchMcp(workspace: string, name: string, to: McpUseState, amcHome?: string): { readonly recorded: boolean } {
  const scope = workspaceScope(workspace);
  let recorded = true;
  file.change(THIS_COMPUTER, use => {
    if (to !== "off" && use.nowhere?.includes(name)) throw new McpUseError("OFF_EVERYWHERE", offEverywhereWords(name.slice(name.indexOf(":") + 1)));
    const { [name]: now, ...others } = use.folders[scope] ?? {};
    if ((now ?? "off") === to) return use;
    try { recordNativeMcpPinAudit(workspace, { serverId: name.slice(name.indexOf(":") + 1), status: ({ on: "switched-on", must: "needed", off: "switched-off" } as const)[to] }); }
    catch {
      if (to !== "off") throw new McpUseError("NO_RECORD", "AMC could not write its record, so nothing was switched on (is the vault unlocked? amc vault unlock).");
      recorded = false;
    }
    const { [scope]: _before, ...elsewhere } = use.folders, here = to === "off" ? others : { ...others, [name]: to };
    return { ...use, folders: Object.keys(here).length === 0 ? elsewhere : { ...elsewhere, [scope]: here } };
  }, options(workspace, amcHome));
  return { recorded };
}
