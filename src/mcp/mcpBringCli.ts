import type { Command } from "commander";
import inquirer from "inquirer";
import { bringThings } from "../importers/bringApply.js";
import { askCodex, CODEX_ASKS } from "../importers/bringCodexTools.js";
import { bringPlaces, findPrograms } from "../importers/bringFinder.js";
import { planBring, type PlannedThing } from "../importers/bringPlan.js";
import { PROGRAM_IDS, type ProgramId } from "../importers/bringTypes.js";
import { noRecordsHere } from "../security/folderTrustPrompt.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { agentMarker, askBeforeSigning } from "../vault/operatorContext.js";
import { jsonForTerminal, shownServerText } from "./mcpAddReview.js";
import { McpScopeError } from "./mcpScopes.js";
import { fail } from "./mcpScopesCli.js";
import { reviewTogether } from "./mcpAddReviewCli.js";

/**
 * `amc mcp bring`: copies the tool programs that Claude Code, Codex and the open folder's .mcp.json name. The page "Bring
 * your things" uses the same plan and the same copy. A copy starts nothing, and is off until a person allowed its tools.
 */
interface BringOptions { from?: string; yes?: boolean; json?: boolean }
export interface Listed { readonly from: ProgramId; readonly program: string; readonly thing: PlannedThing }
const NOTHING = "Nothing was copied.";
const shown = (text: string): string => shownServerText(text, 4_096);

export async function recordBrought(workspace: string, auditType: string, payload: Record<string, unknown>): Promise<void> {
  try { await writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload: { by: "terminal", ...payload } }); }
  catch { throw new McpScopeError(`AMC could not write its record, so it stopped here (is the vault unlocked? amc vault unlock). ${NOTHING}`); }
}
const yes = async (message: string): Promise<boolean> => (await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", default: false, message }])).go;

/** All tool programs that a copy could bring, in the order of the page. Codex is asked only by a person, or by a script that names it. */
export async function programsToBring(workspace: string, from: ProgramId | undefined, asking: boolean): Promise<{ readonly all: readonly Listed[]; readonly notes: readonly string[] }> {
  const places = bringPlaces(workspace), wanted = ({ id }: { readonly id: ProgramId }): boolean => from === undefined || id === from;
  if (asking && findPrograms(places).some(one => wanted(one) && one.asks !== null)) {
    if (process.stdin.isTTY === true) console.error(CODEX_ASKS);
    if (process.stdin.isTTY !== true || await yes("Ask Codex for its list?")) {
      await askBeforeSigning(workspace, "mcp bring", NOTHING);
      await recordBrought(workspace, "BRING_ASKED", { from: "codex" });
      // Without its list the other programs still come, except when somebody asked for Codex alone.
      try { await askCodex(places.codex, workspace); } catch (error) { if (from === "codex") throw error; console.error((error as Error).message); }
    }
  }
  const all: Listed[] = [], notes: string[] = [];
  for (const { id, name, items, stays } of findPrograms(places).filter(wanted)) {
    const tools = items.filter(item => item.kind === "tool").map(item => item.id);
    if (tools.length > 0) all.push(...(await planBring(workspace, id, tools, places)).things.map(thing => ({ from: id, program: name, thing })));
    notes.push(...stays.filter(one => /tool program/i.test(one.what)).map(({ what, why }) => `${name}: ${shown(what)}. ${why}`));
  }
  return { all, notes };
}

function describe({ program, thing: { item, shown: { comes, why, text, needsKey, changed, leftOut, warnings } } }: Listed): string {
  const name = `${shown(item.name)} (${program})`;
  if (!comes) return `- ${name} stays there. ${why}`;
  return [`+ ${name}: ${shown(text ?? "")}`, ...[...warnings, ...changed, ...leftOut.map(one => `${one.what} stays there. ${one.why}`), ...(needsKey.length === 0 ? [] : [`It needs ${needsKey.map(key => key.name).join(", ")}. AMC copies no value.`])].map(line => `    ${shown(line)}`)].join("\n");
}

const asJson = ({ from, thing: { item: { name }, shown: { comes, why, text, needsKey, changed, leftOut, warnings } } }: Listed) => ({ from, name, comes, why, text, needsKey, changed, leftOut, warnings });

export function registerMcpBringCommand(mcp: Command): void {
  mcp.command("bring [names...]")
    .description("Copy the MCP servers that you use in Claude Code, Codex or this folder's .mcp.json; each is off until you allow its tools")
    .option("--from <program>", "only from claude-code, codex or folder (the file .mcp.json here)")
    .option("--yes", "copy without the question; Codex is asked for its list only with --from codex").option("--json", "machine-readable output; without --yes it copies nothing")
    .action(async (names: string[], opts: BringOptions) => {
      try {
        const workspace = process.cwd(), from = PROGRAM_IDS.find(id => id === opts.from), person = process.stdin.isTTY === true && opts.json !== true && opts.yes !== true;
        if (opts.from !== undefined && from === undefined) throw new McpScopeError("--from takes claude-code, codex or folder.");
        if (agentMarker() !== null) throw new McpScopeError(`An AI agent started this command. Type it yourself, in your own terminal. ${NOTHING}`);
        const { all, notes } = await programsToBring(workspace, from, person || (opts.yes === true && from === "codex")), known = (name: string) => all.filter(one => one.thing.item.name === name);
        const unknown = names.filter(name => known(name).length === 0);
        if (unknown.length > 0) throw new McpScopeError(`There is no ${unknown.map(name => shownServerText(name, 80)).join(", ")} to copy. See what is there: amc mcp bring`);
        const listed = names.length === 0 ? all : all.filter(one => names.includes(one.thing.item.name)), coming = listed.filter(one => one.thing.shown.comes);
        if (opts.json !== true) for (const one of listed) console.log(describe(one));
        if (names.length === 0) for (const note of notes) console.error(note);
        if (all.length === 0 && opts.json !== true) console.log("There are no tool programs to copy here.");
        const closed = coming.length > 0 && (person || opts.yes === true) ? noRecordsHere(workspace) : null;
        if (closed !== null) throw new McpScopeError(`${closed} ${NOTHING}`);
        let chosen = opts.yes === true ? coming : [];
        if (person && coming.length > 0) {
          chosen = (await inquirer.prompt<{ chosen: Listed[] }>([{ type: "checkbox", name: "chosen", message: "Which ones? The space bar ticks one, Enter goes on.",
            choices: coming.map(one => ({ name: `${shown(one.thing.item.name)} (${one.program})`, value: one, checked: names.length > 0 })) }])).chosen;
        }
        if (chosen.length > 0) await askBeforeSigning(workspace, "mcp bring", NOTHING);
        const copied: { name: string; id: string; keys: string[] }[] = [], left: { name: string; why: string }[] = [];
        for (const id of PROGRAM_IDS) {
          const things = chosen.filter(one => one.from === id).map(one => one.thing);
          if (things.length === 0) continue;
          const done = await bringThings(workspace, id, things, (auditType, payload) => recordBrought(workspace, auditType, payload));
          left.push(...done.left);
          for (const one of done.added) copied.push({ name: one.name, id: one.rel.slice("mcp/".length, -".json".length), keys: things.find(thing => thing.item.name === one.name)!.shown.needsKey.map(key => key.saveAs) });
        }
        if (opts.json) { console.log(jsonForTerminal({ ok: left.length === 0, found: listed.map(asJson), copied, left })); }
        else {
          for (const { name, why } of left) console.error(`${shown(name)} was not copied. ${why}`);
          // One that waits for its key would not start, so a person looks at it when the key is there.
          const now = person ? copied.filter(one => one.keys.length === 0) : [];
          for (const one of copied) console.log([`Copied ${one.id}. It is off until you allow its tools.`, ...one.keys.map(key => `  Save its key: amc credentials set ${key}`), ...(now.includes(one) ? [] : [`  Look at its tools: amc mcp review ${one.id}`])].join("\n"));
          if (now.length > 0) await reviewTogether(workspace, now.map(one => one.id));
          if (copied.length === 0 && listed.length > 0) console.log(coming.length === 0 || person ? NOTHING : `${NOTHING} Type amc mcp bring in a terminal and choose, or add --yes.`);
        }
        if (left.length > 0) process.exitCode = 1;
      } catch (error) { fail(error, opts.json === true); }
    });
}
