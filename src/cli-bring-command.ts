/**
 * `amc bring`: what this folder and the home folder have from Claude Code, Codex and pi, one line for each kind, with the
 * command that goes on (docs/NATIVE_SKILLS.md). The list only reads. At a terminal a person can go through all of it: each
 * step is the command of that kind, with its own questions and its own yes, so nothing comes along by this one alone.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import inquirer from "inquirer";
import { claudeHelpers } from "./agent/agentDefinitionImport.js";
import { planHelperKind } from "./agent/agentDefinitionWriter.js";
import { filesIn } from "./cli-old-chats-commands.js";
import { carryOut, catalogHere, waits } from "./cli-skills-commands.js";
import { readHooksHere } from "./extensions/hookDesk.js";
import { hooksLeftThere } from "./extensions/hooksLeftThere.js";
import { bringThings } from "./importers/bringApply.js";
import { bringPlaces, lookInto } from "./importers/bringFinder.js";
import { planBring, type PlannedThing } from "./importers/bringPlan.js";
import { programsToBring, recordBrought } from "./mcp/mcpBringCli.js";
import { mcpWaiting } from "./mcp/mcpForChat.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "./mcp/mcpScopes.js";
import { quietly } from "./net/companyNetwork.js";
import { FOLDER_FILE_NAMES } from "./prompt/context/instructionPrecedence.js";
import { readContainedOrNull } from "./utils/containedFs.js";
import { loadInstructionFiles } from "./prompt/context/instructionFiles.js";
import { rulesView } from "./rules/listView.js";
import { rulesAt } from "./rules/ruleImport.js";
import { countsWithTrust, noRecordsHere, trustPaper } from "./security/folderTrustPrompt.js";
import { folderContentVerdict, workspaceTrustVerdict } from "./security/workspaceTrust.js";
import { PROGRAM_FILES } from "./settings/otherPrograms.js";
import { toErrorMessage } from "./utils/errors.js";
import { stateRootHome } from "./utils/machineStateRoots.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { askBeforeSigning, interactiveOperator, operatorRefusalText } from "./vault/operatorContext.js";

interface Kind {
  readonly name: string;
  /** How many there are and how they stand. Null: there is nothing of this kind. */
  readonly state: string | null;
  /** The commands that go on, as the words after `amc`. "Go through them" starts these, and nothing else. */
  readonly steps?: readonly (readonly string[])[];
  /** What has no command that a list may start. */
  readonly more?: readonly string[];
}
const say = (text: string): void => { console.log(escapeTerminalControls(text)); };
const home = (...inner: string[]): string => join(stateRootHome(), ...inner);
const some = (parts: readonly (string | false)[], between = ", "): string | null => { const said = parts.filter(Boolean); return said.length === 0 ? null : `${said.join(between)}.`; };
const wait = (count: number, what: string): string | false => count > 0 && `${count} ${count === 1 ? "waits" : "wait"} for ${what}`;
const can = (count: number): string | false => count > 0 && `${count} can come along`;
/** A command as a person types it: `~` for the home folder, and quotes around a word with a space in it. */
const typed = (words: readonly string[]): string => `amc ${words.map(word => word.startsWith(`${stateRootHome()}/`) ? word.replace(stateRootHome(), "~") : word).map(word => /\s/.test(word) ? JSON.stringify(word) : word).join(" ")}`;
/** Reads a place that may be damaged or closed. One that AMC cannot read must not hide the other kinds. */
function look<T>(read: () => T, otherwise: T): T { try { return read(); } catch { return otherwise; } }

const FROM_OTHERS: ReadonlySet<string> = new Set(["agents-home", "pi-home", "claude-home", "pi-project", "claude-project"]);

/** Skills and commands that only Codex reads: AMC reads the others where they are, and copies these. */
async function ofCodex(workspace: string): Promise<readonly PlannedThing[]> {
  const places = bringPlaces(workspace), ids = (lookInto("codex", places)?.things ?? []).map(one => one.item).filter(({ kind, id }) => (kind === "skill" || kind === "command") && id.startsWith(`${kind}:.codex/`)).map(one => one.id);
  return ids.length === 0 ? [] : (await planBring(workspace, "codex", ids, places)).things.filter(one => one.shown.comes);
}

async function skills(workspace: string): Promise<Kind> {
  const { skills: here, held } = catalogHere(workspace), codex = await ofCodex(workspace), waiting = held.filter(waits);
  const works = here.filter(one => FROM_OTHERS.has(one.governance.scope)).length, closed = held.filter(one => !waiting.includes(one) && FROM_OTHERS.has(one.governance.scope)).length;
  return { name: "Skills and commands", state: some([wait(waiting.length, "your yes"), codex.length > 0 && `${codex.length} of Codex can be copied`, works > 0 && `${works} work`, closed > 0 && `${closed} cannot be used`]),
    steps: codex.length > 0 ? [["bring", "skills"]] : waiting.length > 0 ? [["skills", "review"]] : [], more: closed > 0 ? ["Why not: amc skills list"] : [] };
}

async function programs(workspace: string): Promise<Kind> {
  const { all } = await programsToBring(workspace, undefined, false), coming = all.filter(one => one.thing.shown.comes).length;
  const { entries } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace)), { look: saved } = mcpWaiting(workspace, entries), codex = existsSync(home(".codex", "config.toml"));
  const here = all.filter(({ thing }) => !thing.shown.comes && entries.some(one => one.id === thing.item.name && one.here === "allowed")).length;
  return { name: "Tool programs", state: some([can(coming), wait(saved.length, `your look at ${saved.length === 1 ? "its" : "their"} tools`), here > 0 && `${here} ${here === 1 ? "is" : "are"} in AMC`, codex && coming === 0 && "Codex has a list of its own"]),
    steps: [...(coming > 0 || codex ? [["mcp", "bring"]] : []), ...(coming > 0 ? [] : saved.map(({ scope, id }) => ["mcp", "review", `${scope}:${id}`]))] };
}

function helpers(workspace: string): Kind {
  const found = claudeHelpers(workspace), here = found.filter(one => one.problem?.startsWith("You have it")), stay = found.filter(one => one.kind === null && !here.includes(one));
  const coming = found.length - here.length - stay.length;
  return { name: "Helpers (your own agents)", state: some([can(coming), here.length > 0 && `${here.length} ${here.length === 1 ? "is" : "are"} in AMC`, stay.length > 0 && `${stay.length} cannot come along`]),
    steps: coming > 0 ? [["bring", "helpers"]] : [], more: coming > 0 ? [] : stay.map(({ from, problem }) => `${from}: ${problem}`) };
}

/** Its own ones that wait for a look, and those of another program that nobody took over. */
function hooks(workspace: string): Kind {
  const { left, taken } = hooksLeftThere(workspace), { state } = readHooksHere(workspace), waiting = state === "waiting" || state === "changed", fit = left.filter(one => one.verdict !== "no").length;
  return { name: "Hooks", state: some([waiting && "the ones of this folder wait for your look", left.length > 0 && `${left.length} of ${[...new Set(left.map(one => one.program))].join(" and ")} ${left.length === 1 ? "does" : "do"} not run in AMC`, left.length > 0 && fit < left.length && `${left.length - fit} of them ${left.length - fit === 1 ? "does" : "do"} not fit`, taken > 0 && `${taken} ${taken === 1 ? "is" : "are"} in AMC`]),
    more: [...(waiting ? ["To read and trust them: amc native-extension hooks inspect"] : []), ...(fit > 0 ? ['Type amc up, open the page Hooks and press "Take over hooks".'] : [])] };
}

function rules(workspace: string, trusted: boolean): Kind {
  const places = [home(".claude"), home(".codex"), ...(trusted ? [join(workspace, ".claude"), join(workspace, ".codex")] : [])].map(path => ({ path, found: look(() => rulesAt(workspace, path), []) }));
  const count = (path: typeof places[number]): number => path.found.reduce((sum, one) => sum + one.rules.length, 0), had = places.reduce((sum, { found }) => sum + found.reduce((all, one) => all + one.had, 0), 0);
  return { name: "Rules that forbid", state: some([can(places.reduce((sum, one) => sum + count(one), 0)), had > 0 && `${had} stand here already`]),
    steps: places.filter(one => count(one) > 0).map(({ path }) => ["rules", "bring", path.startsWith(workspace) ? path.slice(workspace.length + 1) : path]) };
}

function instructions(workspace: string): Kind {
  const here = loadInstructionFiles({ workspace, workspaceOnly: true }).included.map(one => one.candidate.displayPath), own = [home(".claude", "CLAUDE.md"), home(".codex", "AGENTS.md"), home(".pi", "agent", "AGENTS.md")].filter(path => existsSync(path));
  return { name: "Instruction files", state: some([here.length > 0 && `${here.join(", ")} ${here.length === 1 ? "goes" : "go"} along in this folder`, own.length > 0 && `${own.length} of your home folder ${own.length === 1 ? "does" : "do"} not`]),
    more: own.map(path => `To give one text to every AI: ${typed(["me", "always", "--file", path])}`) };
}

function chats(): Kind {
  const places = ([["Claude Code", home(".claude", "projects")], ["Codex", home(".codex", "sessions")], ["pi", home(".pi", "agent", "sessions")]] as const).map(([name, path]) => ({ name, path, files: look(() => filesIn(path), []).length })).filter(one => one.files > 0);
  return { name: "Old chats", state: some(places.map(({ name, files }) => `${name} has ${files === 1 ? "1 file" : `${files} files`}`)), steps: places.map(({ path }) => ["sessions", "bring", path]) };
}

function settings(): Kind {
  const names = { claude: "Claude Code", codex: "Codex", pi: "pi" } as const, found = (["claude", "codex", "pi"] as const).filter(id => look(() => existsSync(PROGRAM_FILES[id]!()), false));
  return { name: "Settings", state: found.length === 0 ? null : `${found.map(id => names[id]).join(" and ")} ${found.length === 1 ? "has" : "have"} some. AMC shows each change first.`, steps: found.map(id => ["settings", "import", "--from", id]) };
}

type Settings = { readonly env?: Record<string, unknown>; readonly hooks?: unknown };
/** The home folder is the person's own, so a file there may be a link. */
const atHome = (path: string): Settings => JSON.parse(readFileSync(path, "utf8")) as Settings;
/** An AI can write in this folder, so AMC follows no link here. */
const inFolder = (workspace: string, file: string): Settings => JSON.parse(readContainedOrNull(workspace, file, 1_048_576)?.toString("utf8") ?? "{}") as Settings;

/** What stands under `env` in the settings of Claude Code: the names, and never a value. */
function values(workspace: string, trusted: boolean): Kind {
  const files = [() => atHome(home(".claude", "settings.json")), ...(trusted ? [".claude/settings.json", ".claude/settings.local.json"].map(file => () => inFolder(workspace, file)) : [])];
  const names = new Set(files.flatMap(read => look(() => Object.keys(read().env ?? {}).filter(name => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)), [])));
  const open = new Set(trusted ? look(() => rulesView(workspace).limits?.names?.map(one => one.name) ?? [], []) : []), missing = [...names].filter(name => !open.has(name));
  return { name: "Values for commands", state: missing.length === 0 ? null : `${missing.join(", ")} ${missing.length === 1 ? "does" : "do"} not come along from Claude Code. AMC copies no value.`,
    more: missing.length === 0 ? [] : [`Set ${missing.length === 1 ? "it" : "them"} in your shell. Then type in a chat: /rules value ${missing[0]!}`] };
}

/** Before trust, look at home sources without asking the project readers to plan an import. */
function homePrograms(): Kind[] {
  const places = bringPlaces(), tools = ["claude-code", "codex"] as const;
  const count = tools.flatMap(id => lookInto(id, places)?.things ?? []).filter(one => one.item.kind === "tool").length;
  return [
    { name: "Tool programs", state: some([count > 0 && `${count} listed at home`, existsSync(join(places.codex, "config.toml")) && "Codex has a list of its own"]), steps: [["mcp", "bring"]] },
    { name: "Helpers (your own agents)", state: existsSync(join(places.claude, "agents")) ? "Claude Code has a folder of helpers at home." : null, more: ["See them in Helpers and schedules."] },
    { name: "Hooks", state: [join(places.claude, "settings.json"), join(places.codex, "hooks.json")].some(path => look(() => Boolean(atHome(path).hooks), false)) ? "See the hooks of your home folder on the page Hooks." : null }
  ];
}

const BRINGS = [".mcp.json", ".claude", ".codex", ".pi", ".agents", ".env", ".amc/skills", ".amc/commands", ".amc/hooks.json", ".amc/agents", ".amc/mcp", ...FOLDER_FILE_NAMES];
/** A folder that nobody trusts keeps its own files closed, so only the home folder counts. */
async function kindsHere(workspace: string): Promise<readonly Kind[]> {
  const trusted = folderContentVerdict(workspace).loaded, closed = !trusted && BRINGS.some(name => existsSync(join(workspace, name))), all = [
    { name: "This folder", state: closed ? "You do not trust it yet, so AMC leaves its own skills, helpers and programs closed." : null, steps: [["trust", "workspace"]] },
    await skills(workspace), ...(trusted ? [await programs(workspace), helpers(workspace), hooks(workspace)] : homePrograms()),
    rules(workspace, trusted), ...(trusted ? [instructions(workspace)] : []), chats(), settings(), values(workspace, trusted)];
  return all.filter(one => one.state !== null);
}

const linesOf = ({ name, state, steps = [], more = [] }: Kind): string => [`${name}: ${state}`, ...steps.map(step => `  ${typed(step)}`), ...more.map(line => `  ${line}`)].join("\n");
/** What waits for a yes of its own in a folder that somebody trusts. */
const WAIT_ALONE: ReadonlySet<string> = new Set(["Skills and commands", "Tool programs", "Helpers (your own agents)", "Hooks"]);

/** Stands in the environment of what `amc bring` starts after its first yes: the list is on the screen then, and nobody has to say yes to it again. A new folder is set up then (cli.ts). */
const GOES_ON = "AMC_BRING_GOES_ON";

/** After the yes to a folder: what counts from now on, and what still waits, each with its command. */
export async function trustedWords(workspace: string): Promise<string> {
  const counts = countsWithTrust(workspace), waits = process.env[GOES_ON] === "1" ? [] : (await kindsHere(workspace)).filter(({ name, steps = [], more = [] }) => WAIT_ALONE.has(name) && steps.length + more.length > 0);
  return ["You trust this folder on this computer.", ...(counts.length === 0 ? ["It has no file for an AI at its top yet, such as AGENTS.md."] : counts),
    ...(waits.length === 0 ? [] : ["These wait for a yes of their own:", ...waits.map(linesOf), "To go through all of it: amc bring"])].join("\n");
}

const yes = async (message: string, usual = false): Promise<boolean> => (await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", default: usual, message }])).go;
/** AMC once more, in this terminal, with other words. It asks its own questions. */
const amc = (workspace: string, words: readonly string[], goesOn = false): number =>
  spawnSync(process.execPath, [...quietly(process.env), process.argv[1]!, ...words], { cwd: workspace, stdio: "inherit", env: { ...process.env, ...(goesOn ? { [GOES_ON]: "1" } : {}) } }).status ?? 1;

/** What a yes to this folder does, and that yes. `amc trust workspace` is the yes of somebody who types it, so it asks nothing: here the question comes before it. */
async function trustsFolder(workspace: string): Promise<boolean> {
  // Rules that were signed on another computer would count too. The same command names them, and an AI address of this folder.
  if (workspaceTrustVerdict(workspace).state !== "trusted" && amc(workspace, ["trust", "workspace", "--status"]) !== 0) return false;
  say(trustPaper(workspace).join("\n"));
  if (await yes("Trust this folder on this computer?")) return true;
  say("Nothing was changed. The files of this folder do not count.");
  return false;
}

async function bringAll(workspace: string): Promise<void> {
  const kinds = await kindsHere(workspace), goesOn = process.env[GOES_ON] === "1";
  if (kinds.length === 0) { say("AMC found nothing from Claude Code, Codex or pi, in this folder or in your home folder."); return; }
  say(goesOn ? "Now that you trust it, this can come along:\n" : "From other tools, in this folder and in your home folder. The files there stay as they are.\n");
  for (const kind of kinds) say(linesOf(kind));
  const steps = kinds.flatMap(({ name, steps: own = [] }) => own.map(words => ({ name, words })));
  if (steps.length === 0 || !interactiveOperator({ workspace }).ok) return;
  const closed = noRecordsHere(workspace);
  if (closed !== null) { say(`\n${closed}`); return; }
  if (!goesOn) say("");
  if (!goesOn && !await yes("Go through them now? Each step asks you before it changes anything.", true)) return;
  for (const { name, words } of steps) {
    say(`\n${name}: ${typed(words)}`);
    if (words[0] === "trust" && !await trustsFolder(workspace)) continue;
    const ended = amc(workspace, words, true);
    // What this folder holds is known only now, so the list is made anew.
    if (words[0] === "trust") { if (ended === 0 && folderContentVerdict(workspace).loaded) { say(""); amc(workspace, ["bring"], true); return; } }
  }
  say("\nThat was all. See what is left: amc bring");
}

/** Copies the ones of Codex, then goes through all that wait: a copy counts for nothing before that yes. */
async function bringSkills(workspace: string): Promise<void> {
  const things = await ofCodex(workspace), names = things.map(one => one.item.name).join(", ");
  if (things.length > 0 && await yes(`Copy ${escapeTerminalControls(names)} from Codex? ${things.length === 1 ? "It then waits" : "They then wait"} for your yes.`, true)) {
    await askBeforeSigning(workspace, "bring", "Nothing was copied.");
    const { added, left } = await bringThings(workspace, "codex", things, (auditType, payload) => recordBrought(workspace, auditType, payload));
    for (const { name, why } of left) say(`${name} was not copied. ${why}`);
    if (added.length > 0) say(`Copied ${added.map(one => one.name).join(", ")}.`);
  }
  process.exitCode = amc(workspace, ["skills", "review"]);
}

/** Each helper of Claude Code with its words, its tools and what stays behind, and a y or an n. The ones with a y are saved at the end. */
async function bringHelpers(workspace: string): Promise<void> {
  const found = claudeHelpers(workspace), coming = found.flatMap(one => one.kind === null ? [] : [{ ...one, kind: one.kind }]), chosen: typeof coming = [];
  for (const { from, problem, kind } of found) if (kind === null) say(`${from}: ${problem}`);
  if (coming.length === 0) { say("There is no helper to bring."); return; }
  for (const [at, one] of coming.entries()) {
    say([`\n${at + 1} of ${coming.length}: ${one.kind.name}, from ${one.from}`, `When an AI sends it: ${one.kind.description}`, `Its tools: ${one.kind.tools?.join(", ") ?? "all that the chat lets a helper use"}`,
      ...one.leftOut.map(({ what, why }) => `Stays behind: ${what}. ${why}`), "----- its text, as it stands -----", one.kind.body, "----- end of its text -----"].join("\n"));
    if (await yes("Save this helper?")) chosen.push(one);
  }
  if (chosen.length > 0) await askBeforeSigning(workspace, "bring", "Nothing was saved.");
  for (const { kind, sha256 } of chosen) {
    const { name, place, sha256: saved, before, run } = planHelperKind(workspace, kind, null);
    await carryOut({ auditType: "HELPER_KIND_SAVED", payload: { helper: name, place, sha256: saved, before, copiedFrom: sha256 } }, "HELPER_KIND_FAILED", run);
  }
  say(chosen.length === 0 ? "Nothing was saved." : `Saved ${chosen.map(one => one.kind.name).join(", ")}. New chats that may use helpers can send ${chosen.length === 1 ? "it" : "them"}.`);
}

export function registerBringCommand(program: Command): void {
  program.command("bring [what]").description("Show what you have from Claude Code, Codex and pi, and bring it over: all of it, or only skills or helpers")
    .action(async (what: string | undefined) => {
      const workspace = process.cwd();
      try {
        if (what === undefined) return await bringAll(workspace);
        if (what !== "skills" && what !== "helpers") throw new Error("Type amc bring for all of it, or amc bring skills, or amc bring helpers.");
        const person = interactiveOperator({ workspace });
        if (!person.ok) throw new Error(`Bringing ${what} needs you at your own terminal, and ${operatorRefusalText(person)}. Nothing was changed.`);
        const closed = noRecordsHere(workspace);
        if (closed !== null) throw new Error(closed);
        await (what === "skills" ? bringSkills(workspace) : bringHelpers(workspace));
      } catch (error) { console.error(escapeTerminalControls(toErrorMessage(error))); process.exitCode = 1; }
    });
}
