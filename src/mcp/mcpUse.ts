/**
 * Which tool programs are on in a folder, and which of them a chat needs: `<AMC home>/state/mcp-use/this-computer.json`
 * (src/you/personalFile.ts). The terminal and the page share this one list. It stands outside the project, so neither a Git
 * file nor an agent in the fence can switch something on.
 *
 * The list only chooses among servers that have a yes in the folder. It gives no right, and each start checks the yes again.
 * It also names the person's own servers that are off in all folders. While AMC cannot read it, no server starts by itself,
 * and each of the person's own counts as kept off ({@link mcpKeptOff}).
 *
 * These ask whether a server is kept off, and start nothing when it is:
 * - a command that names a server to start, by its name or by the place of its settings, when it begins (mcpScopes.ts);
 * - each run and each session of an editor, right before its servers start, once more when the keys of one are read, and before
 *   one that ended by itself starts again (mountChosenServers.ts);
 * - a run with a prepared request, right before the server starts for it (refuseKeptOffRequest in mcpScopes.ts);
 * - a prepared request or a page that a person takes into a message, and the lists of them, before and after the keys are read
 *   (serverExtras.ts).
 *
 * A test that a person starts with the name of one server (mcpCheck.ts) does not ask, and neither does a look at its tools or
 * a sign-in: these are steps of the person, and they hand nothing to an AI. `amc mcp test` without a name leaves out the ones
 * that are kept off and says so (mcpDailyCli.ts).
 */
import { readdirSync, statSync, type BigIntStats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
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
/** The list also holds what is off in all folders, so a person who moves it away has to hear this. */
export const MCP_OFF_FORGOTTEN = "Without the file AMC also does not know which ones were off in all folders, so switch those off again.";
/** What a person can do about a list that AMC cannot read. */
export const MCP_USE_DAMAGED = `AMC cannot read which tool programs are on, so none starts by itself. Move the file state/mcp-use/this-computer.json in the AMC home folder away. Then switch them on again. ${MCP_OFF_FORGOTTEN}`;
const REFUSED: Readonly<Record<PersonalFileRefusal, string>> = {
  AGENT_PROCESS: "An AI started this AMC, so AMC does not switch tool programs on or off. Do it in a terminal of your own.",
  BUSY: "Another AMC window is saving which tool programs are on. Try again.",
  NO_ACCESS: "AMC could not change the list of the tool programs that are on. Look at the folder state/mcp-use in the AMC home folder. Your computer account must be able to read and write there.",
  DAMAGED: MCP_USE_DAMAGED,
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

/** With the full name, because this folder can have one of its own with the same name. */
const offEverywhereWords = (id: string): string => `${id} is off in all folders. Switch it on again first: amc mcp on user:${id} --everywhere`;

/**
 * Is this server kept off, and why? One of the person's own that is off in all folders is, and so is each of the person's own
 * while AMC cannot read the list. One of a project is never on the list. `words` is the sentence for a terminal, and
 * mcpWordsInChat (mcpNeeds.ts) turns it into the one for a chat.
 */
export function mcpKeptOff(name: string, amcHome?: string): { readonly code: "mcp-off-everywhere" | "mcp-use-unreadable"; readonly words: string } | null {
  if (!name.startsWith("user:")) return null;
  const use = file.read(THIS_COMPUTER, amcHome === undefined ? {} : { amcHome }), id = name.slice("user:".length);
  if (use === "damaged") return { code: "mcp-use-unreadable", words: `AMC cannot read which tool programs are off in all folders, so ${id} does not start. What to do: amc mcp list` };
  return use.nowhere?.includes(name) ? { code: "mcp-off-everywhere", words: offEverywhereWords(id) } : null;
}

const SAVED_UNREADABLE = "AMC cannot read the folder mcp in the AMC home folder, so it cannot tell whether a tool program that is named by its file is off in all folders. Your computer account must be able to read that folder.";
/** The file on the disk at a place. Undefined: there is none, and with `orNone` also when nobody can look at it. */
function fileAt(place: string, orNone = false): BigIntStats | undefined {
  try { return statSync(place, { bigint: true, throwIfNoEntry: false }); }
  catch (error) { if (orNone) return undefined; throw error; }
}
/**
 * The saved files that are the same file on the disk as the one at `path`. Null: AMC cannot look into their folder.
 * ponytail: the same file is known by the number of its disk and its own number there. A disk that gives no steady numbers
 * leaves only the letters of the path to compare; read and compare the bytes when such a disk has to count.
 */
function savedAt(path: string, saved: string): readonly string[] | null {
  const asked = fileAt(path, true); // Without it a command reads no settings, and a program that ended does not start again (mountChosenServers.ts).
  try {
    if (asked === undefined || fileAt(saved) === undefined) return [];
    return readdirSync(saved).filter(one => { const there = one.endsWith(".json") ? fileAt(join(saved, one)) : undefined; return there !== undefined && there.dev === asked.dev && there.ino === asked.ino; });
  } catch { return null; }
}

/**
 * The same question for settings that are named by their place. `<AMC home>/mcp/<id>.json` is the person's own saved file of
 * `<id>`. A path counts as that file as it is written, and when the disk says that it is the same file: through a link of
 * either kind, with other letters in its name, or over another way to the folder. Each name that fits is asked. While AMC
 * cannot look into that folder it cannot tell, and that counts as kept off. Any other file is nobody's saved server.
 */
export function mcpKeptOffAt(path: string, amcHome?: string): ReturnType<typeof mcpKeptOff> {
  const home = resolveAmcHome(amcHome === undefined ? {} : { homeDir: amcHome }), saved = join(home, "mcp"), same = savedAt(path, saved);
  if (same === null) return { code: "mcp-use-unreadable", words: SAVED_UNREADABLE };
  for (const settings of new Set([...(dirname(resolve(path)) === saved ? [basename(path)] : []), ...same])) {
    const name = `user:${basename(settings, ".json")}`;
    const kept = settings.endsWith(".json") && mcpUseName.safeParse(name).success ? mcpKeptOff(name, home) : null;
    if (kept !== null) return kept;
  }
  return null;
}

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
 * For a server of the person whose file is gone: its name leaves the ones that are off in all folders, and with it its
 * place in this folder's list, which that hid. A server that is added later under the name begins like any new one. No row
 * of its own: the removal has one. Call it only after the file is gone: until then the name on the list is what keeps the
 * server off in every folder.
 */
export function forgetRemovedMcp(workspace: string, name: string, amcHome?: string): void {
  const before = file.read(THIS_COMPUTER, amcHome === undefined ? {} : { amcHome });
  if (before === "damaged" || !before.nowhere?.includes(name)) return;
  const scope = workspaceScope(workspace);
  file.change(THIS_COMPUTER, use => {
    const { nowhere = [], ...rest } = use, left = nowhere.filter(one => one !== name);
    if (left.length === nowhere.length) return use;
    const { [name]: _hidden, ...here } = use.folders[scope] ?? {}, { [scope]: _before, ...elsewhere } = use.folders;
    return { ...rest, folders: Object.keys(here).length === 0 ? elsewhere : { ...elsewhere, [scope]: here }, ...(left.length === 0 ? {} : { nowhere: left }) };
  }, options(workspace, amcHome));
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
