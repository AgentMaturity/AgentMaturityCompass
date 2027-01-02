import { lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bringPlaces, type BringPlaces } from "../importers/bringFinder.js";
import { nativeMcpToolName } from "../mcp/nativeMcpClient.js";
import { CLAUDE_TOOLS } from "../skills/claudeToolNames.js";
import { keyLineOf } from "../skills/skillTreeScan.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { commandsIn, type LineCommand, type LineWord } from "./hookLine.js";
import { resolveHookProgram } from "./nativeCommandHookArgv.js";
import { NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOK_LIMITS, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";
import { startForAllFolders } from "./personHooks.js";

/**
 * The hooks that a person has in Claude Code or Codex, and what each would do in AMC (docs/NATIVE_HOOKS.md). This file reads
 * and starts nothing. What a person takes over goes through the same steps as a new hook (hookForm.ts): AMC shows the exact
 * files, asks for the password, writes them and trusts that version. The files of the other program stay as they are.
 */
type ImportVerdict = "fits" | "changed" | "no";
export interface FoundHook {
  /** Another one when anything of the hook changed over there. */
  readonly id: string;
  readonly program: "Claude Code" | "Codex";
  readonly place: string;
  readonly event: string;
  /** Its tools, as they are written there. */
  readonly tools: string;
  /** The line as it is written there, or null when AMC does not show it because of a key. */
  readonly line: string | null;
  readonly verdict: ImportVerdict;
  readonly notes: readonly string[];
  /** It starts a program out of this folder: the ready hook for changed files may do the same work. */
  readonly ready: boolean;
  /** It stands in the home folder, takes no file from this folder, and starts only programs that stand where no AI works. So it can count in all folders of the person. */
  readonly everywhere: boolean;
}
export interface ImportFinds { readonly hooks: readonly FoundHook[]; readonly closed: readonly { readonly place: string; readonly why: string }[] }

/** One file that goes with the hook. `name` is what it is called there. */
interface Copy { readonly name: string; readonly text: string }
/** `line` gets the names that the copies have in AMC, in their order. */
export interface TakenHook { readonly found: FoundHook; readonly event: NativeCommandHookEvent; readonly matcher: string; readonly seconds: number; readonly copies: readonly Copy[]; readonly line: (names: readonly string[]) => string }

const FOLDER = "This hook starts a program from the folder where the AI works. An AI could change it, and it would run with your rights.";
const ONE_PROGRAM = "AMC starts one program and waits for it.";
const LOST = "AMC could not find the program of this hook.";
const UNCLEAR = "AMC cannot tell which program this line starts. Put the line into a script, or make the hook by the form.";
const BESIDE = "Its script needs files that stand beside it. AMC copies single files only.";
/** Why a hook does not fit. */
class Unfit extends Error { constructor(why: string, readonly ready = false) { super(why); } }

const SHELL = /^(?:ba|da|z|k)?sh$/, OTHER = /^(?:node(?:js)?|python|pypy|ruby|perl)(?:\d+(?:\.\d+)*)?$/;
/** Programs that take code or programs from the folder they run in. */
const FROM_HERE = new Set(["npx", "npm", "pnpm", "pnpx", "yarn", "bun", "bunx", "deno", "corepack", "prettier", "eslint", "tsc", "tsx", "ts-node", "jest", "vitest", "make", "gmake", "just", "task", "rake", "bundle", "composer", "php",
  "cargo", "go", "mvn", "gradle", "pytest", "tox", "nox", "uv", "uvx", "poetry", "pipenv", "pdm", "hatch", "black", "pre-commit", "lefthook", "husky"]);
/** Words that start another program, which AMC then does not see. */
const STARTERS = new Set(["eval", "source", ".", "env", "xargs", "sudo", "doas", "su", "timeout", "gtimeout", "nohup", "exec", "command", "builtin", "nice", "setsid", "watch", "parallel", "function", "for", "select", "coproc", "trap", "alias", "[["]);

const inside = (root: string, path: string): boolean => { const rel = relative(root, path); return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); };
/** The bytes of a program that stands in a usual file. Null: no text that AMC could show. */
function textAt(path: string): string | null {
  let bytes: Buffer | null;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Unfit(LOST);
    if (stat.size > 262_144) return null;
    bytes = readContainedOrNull(dirname(path), basename(path), 262_144);
  } catch { throw new Unfit(LOST); }
  if (bytes === null) throw new Unfit(LOST);
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

/** Files beside it, by the ways in which scripts name them. */
const NEEDS_OTHERS = /require\(\s*["']\.|(?:from|import)\s*\(?\s*["']\.|BASH_SOURCE|dirname\s+(?:--\s+)?["']?\$0|\$\{0[%#]|__dirname|__file__|import\.meta|__import__|^\s*from\s+\.|^\s*(?:source|\.)\s/m;
function pythonNeedsOthers(path: string, text: string): boolean {
  const names = new Set(readdirSync(dirname(path)).map(name => name.replace(/\.py$/, "")));
  return [...text.matchAll(/^\s*(?:from\s+([A-Za-z_]\w*)|import\s+(.+))/gm)].some(([, from, list]) => (from === undefined ? list!.split(",").map(one => one.trim().split(/[\s.]/)[0]!) : [from]).some(name => names.has(name)));
}
function checkScript(path: string, text: string): void {
  if (keyLineOf(text) !== null) throw new Unfit("A line in its script looks like a key or a password. AMC does not copy it.");
  if (NEEDS_OTHERS.test(text) || ((path.endsWith(".py") || /^#!.*python/.test(text)) && pythonNeedsOthers(path, text))) throw new Unfit(BESIDE);
}
/** The program that its first line names, when somebody starts the script itself. */
function interpreterOf(text: string, workspace: string): string {
  const first = /^#!\s*(\S+)(?:\s+(\S+))?(.*)$/.exec(text.split("\n")[0] ?? "");
  if (first === null) return "sh";
  const program = basename(first[1]!) === "env" ? first[2] ?? "" : first[1]!, rest = basename(first[1]!) === "env" ? first[3]!.trim() : first[2] ?? "";
  if (isAbsolute(program) && inside(workspace, program)) throw new Unfit(FOLDER, true);
  if ((!SHELL.test(basename(program)) && !OTHER.test(basename(program))) || (rest !== "" && !/^-[euxl]+$/.test(rest))) throw new Unfit(UNCLEAR);
  return rest === "" ? program : `${program} ${rest}`;
}

interface Swap extends Copy { readonly start: number; readonly end: number; readonly by: string; readonly here: boolean }
function swapFor(command: LineCommand, workspace: string): Swap | null {
  const [first, ...rest] = command as [LineWord, ...LineWord[]], { value } = first;
  if (value === null || value === "") throw new Unfit(UNCLEAR);
  const name = basename(value), place = resolve(workspace, value), byPath = value.includes("/");
  if (FROM_HERE.has(name) || /(?:^|\/)node_modules\//.test(value)) throw new Unfit(FOLDER, true);
  if (STARTERS.has(value)) throw rest.some(word => word.value !== null && FROM_HERE.has(basename(word.value))) ? new Unfit(FOLDER, true) : new Unfit(UNCLEAR);
  if (SHELL.test(name) || OTHER.test(name)) {
    if (byPath && inside(workspace, place)) throw new Unfit(FOLDER, true);
    const plain = SHELL.test(name) ? /^-[eux]+$/ : /^python/.test(name) ? /^-[uBIsE]+$/ : /(?!)/;
    const script = rest.find(word => word.value === null || !plain.test(word.value));
    if (script === undefined || script.value === null || script.value.startsWith("-")) throw new Unfit(UNCLEAR);
    const at = resolve(workspace, script.value), text = textAt(at);
    if (text === null) throw new Unfit(LOST);
    checkScript(at, text);
    return { start: script.start, end: script.end, by: "", name: basename(at), text, here: inside(workspace, at) };
  }
  if (!byPath) return null;
  const text = textAt(place);
  if (text === null || !(inside(workspace, place) || text.startsWith("#!") || /\.(?:sh|bash|py|js|cjs|mjs|rb|pl)$/.test(place))) {
    if (inside(workspace, place)) throw new Unfit(FOLDER, true);
    return null; // a program of this computer: it stays where it stands
  }
  checkScript(place, text);
  return { start: first.start, end: first.end, by: `${interpreterOf(text, workspace)} `, name: basename(place), text, here: inside(workspace, place) };
}

/** A copied script travels with the hook. A project file passed to it does not. */
function projectArgument(workspace: string, line: string, { value, start, end }: LineWord): boolean {
  if (value === null) return !line.slice(start, end).startsWith('"$AMC_HOOKS/');
  const path = value.replace(/^--?[\w-]+=/, "");
  if (isAbsolute(path)) return inside(workspace, path);
  return path.includes("/") || path === "." || path === ".." || /\.[a-z0-9]+$/i.test(path);
}

/** The first plain word behind jq is what it looks for, such as .tool_input.command, and no file. With -f that word stands in a file. */
const filterOfJq = ([first, ...args]: LineCommand): LineWord | undefined => first!.value === null || basename(first!.value) !== "jq"
  || args.some(({ value }) => value === null || /^(?:-[A-Za-z]*f|--from-file)/.test(value)) ? undefined : args.find(({ value }) => !value!.startsWith("-"));

/** Can a hook for all folders start this first word of a command? A word that no program has belongs to the shell itself. */
function startsAnywhere(workspace: string, word: string | null): boolean {
  if (word === null || (word.includes("/") && !isAbsolute(word))) return false;
  if (typeof startForAllFolders(workspace, word) === "object") return true;
  if (isAbsolute(word)) return false;
  try { resolveHookProgram(word, workspace); return false; } catch { return true; }
}

/** The tools in AMC's names. A list with other signs is a pattern there, and AMC has none. */
function toolsOf(event: NativeCommandHookEvent, matcher: string, codex: boolean): string {
  if (matcher === "" || matcher === "*" || matcher === ".*") return "";
  if (event === "UserPromptSubmit" || event === "Stop") return "";
  const names = matcher.split(/[|,]/).map(name => name.trim()), pattern = new Unfit(`AMC has no patterns for tools. It cannot read ${cleanLabel(matcher)}.`);
  if (event === "PreCompact" || event === "PostCompact") {
    if (names.includes("auto")) return "automatic|overflow";
    throw new Unfit("It runs only when a person shortens the chat. AMC has no such moment.");
  }
  if (event === "SessionStart" || event === "SessionEnd" || event === "Notification") {
    const known = names.filter(name => (event === "SessionStart" ? ["startup", "resume"] : event === "Notification" ? ["permission_prompt"] : []).includes(name));
    if (known.length === 0) throw new Unfit(`AMC has no such moment: ${cleanLabel(matcher)}.`);
    return known.join("|");
  }
  if (event === "SubagentStart" || event === "SubagentStop") { if (names.some(name => !/^[A-Za-z0-9_.-]{1,64}$/.test(name))) throw pattern; return names.join("|"); }
  const ours = names.flatMap((name): readonly string[] => {
    if (codex && name === "apply_patch") return ["fs.write", "fs.edit", "apply_patch"];
    const server = /^mcp__([A-Za-z0-9_-]{1,32}?)__(.+)$/.exec(name);
    if (name === "mcp__.*") return ["mcp_*"];
    if (server?.[2] === ".*") return [`mcp_${server[1]}_*`];
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw pattern;
    if (server !== null) return [nativeMcpToolName(server[1]!, server[2]!)];
    if (name === "Bash") return ["bash", "job_start"];
    return Object.hasOwn(CLAUDE_TOOLS, name) ? CLAUDE_TOOLS[name]! : [name];
  });
  if (ours.length === 0) throw new Unfit(`AMC has no such tool: ${cleanLabel(matcher)}.`);
  const list = [...new Set(ours)].join("|");
  if (Buffer.byteLength(list) > NATIVE_COMMAND_HOOK_LIMITS.matcherBytes) throw new Unfit("It names too many tools at once.");
  return list;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const KNOWN_WORDS = new Set(["type", "command", "args", "shell", "timeout", "statusMessage", "async", "asyncRewake", "once", "onFailure", "commandWindows", "additionalContextLimit"]);
const eventIn = (name: string): NativeCommandHookEvent | undefined => NATIVE_COMMAND_HOOK_EVENTS.find(one => one === name);

/** With `args` no shell reads the line there, and only the folder is filled in. */
const quoted = (word: string): string => `"${word.replace(/[\\"`]|\$(?!\{CLAUDE_PROJECT_DIR\})/g, "\\$&")}"`;
/** What becomes of one hook. It throws an Unfit. */
function translated(workspace: string, home: string, codex: boolean, name: string, matcher: string, hook: Json): Omit<TakenHook, "found"> & { readonly notes: readonly string[]; readonly everywhere: boolean } {
  const event = eventIn(name);
  if (hook.type !== "command" || typeof hook.command !== "string" || hook.async === true || hook.asyncRewake === true) throw new Unfit(ONE_PROGRAM);
  if (event === undefined) throw new Unfit(`AMC has no such moment: ${cleanLabel(name)}.`);
  const strange = Object.keys(hook).find(word => !KNOWN_WORDS.has(word));
  if (strange !== undefined) throw new Unfit(`It uses the word ${cleanLabel(strange)}, and AMC has nothing like it.`);
  if (hook.shell !== undefined && hook.shell !== "bash") throw new Unfit(UNCLEAR);
  const line = Array.isArray(hook.args) ? [hook.command, ...hook.args.map(String)].map(quoted).join(" ") : hook.command, ours = toolsOf(event, matcher, codex), notes: string[] = [];
  if (ours.includes("mcp_")) notes.push("Tools of a server have other names in AMC. A script that compares the name does not know them.");
  if (keyLineOf(line) !== null) throw new Unfit("Its line looks as if it holds a key or a password. AMC does not copy it.");
  if (/node_modules/.test(line)) throw new Unfit(FOLDER, true);
  const folders = { CLAUDE_PROJECT_DIR: workspace, HOME: home }, commands = commandsIn(line, folders);
  if (commands === null || commands.length === 0) throw new Unfit(UNCLEAR);
  const swaps = commands.flatMap(command => swapFor(command, workspace) ?? []).sort((a, b) => a.start - b.start), all = [line, ...swaps.map(one => one.text)].join("\n");
  if (/transcript_path/.test(all)) throw new Unfit("It reads the words of the chat from a file (transcript_path). AMC has no such file.");
  if (/CLAUDE_ENV_FILE|CLAUDE_PLUGIN/.test(all)) throw new Unfit("It needs something that only Claude Code gives to a hook.");
  if (/updatedInput|additionalContext|systemMessage|updatedPermissions/.test(all)) notes.push("It can answer with a change or with words for the AI. AMC takes such an answer as a no.");
  if (["SessionStart", "UserPromptSubmit"].includes(event)) notes.push("AMC does not hand its output to the AI.");
  if (!NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(event) && /exit\s*\(?\s*2|["']?decision["']?\s*[:=]|block/.test(all)) notes.push("In AMC it can only watch at this moment. It cannot refuse or send the AI on.");
  if (swaps.some(one => /\b(?:npx|npm|pnpm|yarn|bunx|prettier|eslint)\b|node_modules/.test(one.text))) notes.push("Its script names npm, npx, Prettier or a program like them. If it starts one from this folder, an AI could change that program. Read the script before you say yes.");
  const wished = typeof hook.timeout === "number" ? hook.timeout : 60, most = NATIVE_COMMAND_HOOK_LIMITS.maxTimeoutMs / 1000;
  if (wished > most) notes.push(`It gets ${most} seconds. There it had ${Math.round(wished)}.`);
  const copied = (names: readonly string[]): string => swaps.reduceRight((now, one, at) => `${now.slice(0, one.start)}${one.by}"$AMC_HOOKS/${names[at]!}"${now.slice(one.end)}`, line);
  const portable = copied(swaps.map(one => one.name));
  const everywhere = !swaps.some(one => one.here) && !all.includes("CLAUDE_PROJECT_DIR")
    && commandsIn(portable, folders)?.every(command => startsAnywhere(workspace, command[0]!.value)
      && command.slice(1).every(word => word === filterOfJq(command) || !projectArgument(workspace, portable, word))) === true;
  return { event, matcher: ours, seconds: Math.min(most, Math.max(1, Math.round(wished))), notes, everywhere, copies: swaps.map(({ name: file, text }) => ({ name: file, text })), line: copied };
}

interface Source { readonly program: FoundHook["program"]; readonly place: string; readonly root: string; readonly rel: string }
function sourcesOf(workspace: string, { claude, codex }: BringPlaces): readonly Source[] {
  const all: Source[] = [
    { program: "Claude Code", place: "~/.claude/settings.json", root: dirname(claude), rel: `${basename(claude)}/settings.json` },
    { program: "Claude Code", place: ".claude/settings.json", root: workspace, rel: ".claude/settings.json" },
    { program: "Claude Code", place: ".claude/settings.local.json", root: workspace, rel: ".claude/settings.local.json" },
    { program: "Codex", place: "~/.codex/hooks.json", root: dirname(codex), rel: `${basename(codex)}/hooks.json` },
    { program: "Codex", place: ".codex/hooks.json", root: workspace, rel: ".codex/hooks.json" }
  ];
  return all.filter((one, at) => all.findIndex(other => join(other.root, other.rel) === join(one.root, one.rel)) === at);
}

export function lookForHooks(folder: string, places: BringPlaces = bringPlaces()): { readonly finds: ImportFinds; readonly takes: ReadonlyMap<string, TakenHook> } {
  const workspace = resolve(folder), hooks: FoundHook[] = [], closed: { place: string; why: string }[] = [], takes = new Map<string, TakenHook>();
  for (const { program, place, root, rel } of sourcesOf(workspace, places)) {
    let groups: unknown;
    try {
      const bytes = readContainedOrNull(root, rel, 1_048_576);
      if (bytes === null) continue;
      groups = (JSON.parse(bytes.toString("utf8")) as Json | null)?.hooks;
    } catch { closed.push({ place, why: "AMC could not read this file." }); continue; }
    if (!isObject(groups)) continue;
    for (const [event, list] of Object.entries(groups)) for (const [number, group] of (Array.isArray(list) ? list : []).entries()) {
      const matcher = isObject(group) && typeof group.matcher === "string" ? group.matcher : "";
      for (const [at, hook] of (isObject(group) && Array.isArray(group.hooks) ? group.hooks as unknown[] : []).entries()) {
        if (!isObject(hook) || hooks.length >= 100) continue;
        const line = typeof hook.command === "string" ? hook.command : cleanLabel(String(hook.url ?? hook.prompt ?? hook.type ?? ""));
        const about = { id: sha256Hex(JSON.stringify([place, event, number, at, matcher, hook])).slice(0, 16), program, place, event: cleanLabel(event), tools: cleanLabel(matcher), line: keyLineOf(line) === null ? line.slice(0, 2_000) : null }, ofHome = place.startsWith("~/");
        try {
          const { notes, everywhere, ...take } = translated(workspace, homedir(), program === "Codex", event, matcher, hook), found: FoundHook = { ...about, verdict: notes.length === 0 ? "fits" : "changed", notes, ready: false, everywhere: ofHome && everywhere };
          hooks.push(found); takes.set(found.id, { ...take, found });
        } catch (error) {
          if (!(error instanceof Unfit)) throw error;
          hooks.push({ ...about, verdict: "no", notes: [error.message], ready: error.ready, everywhere: ofHome });
        }
      }
    }
  }
  const config = lstatSync(join(places.codex, "config.toml"), { throwIfNoEntry: false });
  if (config !== undefined) closed.push({ place: "~/.codex/config.toml", why: "Codex can name hooks there too. AMC cannot read that kind of file and did not open it." });
  return { finds: { hooks, closed }, takes };
}

const from = ({ found }: TakenHook): string => `# From ${found.program}, ${found.place}, ${found.event}.`;
/** Is this script of AMC a copy of that line, as it stands over there now? The names that its files got do not matter. */
export function isCopyOf(hook: TakenHook, text: string): boolean {
  let at = 0;
  return text.startsWith(from(hook)) && hook.line(hook.copies.map(() => "\0")).split("\0").every(part => { at = text.indexOf(part, at) + part.length; return at >= part.length; });
}

/** The line in a small script of its own. A hook starts in an empty folder, and the line expects the one of the project. */
export function lineScript(hook: TakenHook, names: readonly string[]): string {
  return `${from(hook)} AMC copied it. The hook there stays as it is.
AMC_HOOKS=$(dirname "$0"); export AMC_HOOKS
CLAUDE_PROJECT_DIR=$AMC_WORKSPACE; export CLAUDE_PROJECT_DIR
cd "$AMC_WORKSPACE" || exit 2
${hook.line(names)}
`;
}
