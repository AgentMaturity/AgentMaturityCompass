/**
 * The helpers of Claude Code as kinds of helper of AMC (docs/HELPERS.md), for a person to read before anything is saved.
 * AMC looks into `.claude/agents` of the folder and of the person, and only when the person asks. It writes nothing here,
 * follows no link, and starts nothing. Every limit comes along, or the person reads that it does not. A file that wanted
 * more than AMC gives, for example work without questions, never gets it.
 */
import { basename, dirname } from "node:path";
import YAML from "yaml";
import { bringPlaces, type BringPlaces } from "../importers/bringFinder.js";
import type { Stays } from "../importers/bringTypes.js";
import { keyLineOf } from "../skills/skillTreeScan.js";
import { StepRefusal } from "../studio/localOwner.js";
import { listContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { listHelperKinds, planHelperKind, type HelperKindWords } from "./agentDefinitionWriter.js";
import { MAX_AGENT_DEFINITION_STEPS, MAX_DESCRIPTION_CHARS } from "./agentDefinitions.js";

const MOST = 100, FILE_BYTES = 64 * 1024;
/** The names of Claude Code's tools, and the tool of AMC that does the same. */
const TOOLS: Readonly<Record<string, string>> = { Read: "fs.read", LS: "ls", Glob: "glob", Grep: "grep", Edit: "fs.edit", MultiEdit: "fs.edit", Write: "fs.write", Bash: "bash", WebFetch: "web_fetch", WebSearch: "web_search", TodoWrite: "todo", Skill: "skill.load" };
const MODES: Readonly<Record<string, string>> = { plan: "plan", default: "default" };
const WITHOUT_ASKING = new Set(["bypassPermissions", "dontAsk", "auto"]);
/** Lines of a file that AMC does not follow. */
const STAYS: Readonly<Record<string, string>> = {
  hooks: "Hooks start programs on their own. AMC copies none of them.", mcpServers: "A helper gets no tool programs of its own in AMC.",
  memory: "A helper in AMC begins without a memory.", initialPrompt: "A helper in AMC begins with the task that the AI gives it.",
  background: "In AMC the chat waits for its helpers.", isolation: "A helper works in the folder of the chat."
};
const READ_HERE = new Set(["name", "description", "tools", "disallowedTools", "model", "permissionMode", "maxTurns", "skills", "color"]);

export interface ClaudeHelper {
  /** Where it stands, as a person knows it. */
  readonly from: string;
  /** The fingerprint of the file, or "" when AMC could not read it. */
  readonly sha256: string;
  /** What AMC would save. Null: this one cannot come along, and `problem` says why. */
  readonly kind: HelperKindWords | null;
  readonly problem: string | null;
  readonly leftOut: readonly Stays[];
}

/**
 * What stands between the two lines of dashes. Claude Code also takes a sentence with a colon in it, which is no YAML.
 * AMC then reads line by line, and only where each line is one key with its value: a line that it does not understand may
 * be the one that takes a tool away.
 */
function topOf(text: string): { readonly top: Record<string, unknown>; readonly body: string } | null {
  const [, head, body] = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text) ?? [];
  if (head === undefined) return null;
  let top: unknown;
  try { top = YAML.parse(head, { maxAliasCount: 0 }); }
  catch {
    const lines = head.split(/\r?\n/).filter(line => !/^\s*(?:#|$)/.test(line)).map(line => /^([\w-]+):[ \t]*(.*)$/.exec(line));
    if (lines.includes(null)) return null;
    const pairs = lines.map(line => [line![1]!, line![2]!] as const);
    if (new Set(pairs.map(([key]) => key)).size < pairs.length) return null; // of two equal keys one would be lost
    top = Object.fromEntries(pairs);
  }
  return top !== null && typeof top === "object" && !Array.isArray(top) ? { top: top as Record<string, unknown>, body: body ?? "" } : null;
}

/** A list, or names with commas between them. A comma inside brackets belongs to its name: `Bash(git log, git diff)`. */
const namesIn = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/,(?![^(]*\))/) : []).map(one => one.trim()).filter(Boolean);

/** Whether AMC understands each name in such a list: a tool, perhaps with its limit in brackets. */
const readable = (value: unknown): boolean => value === undefined || value === null
  || (typeof value === "string" || Array.isArray(value)) && namesIn(value).every(one => /^[\w.:*-]+(?:\(.*\))?$/.test(one));

function whyNoTool(name: string): string {
  if (/^(?:Task|Agent)\b/.test(name)) return "A helper in AMC sends out no helpers.";
  if (name.startsWith("mcp__")) return STAYS.mcpServers!;
  return name.includes("(") ? "Here it had a limit that AMC cannot keep, so AMC leaves the whole tool out." : "AMC has no tool of this name.";
}

function kindFrom(text: string, fileName: string, taken: ReadonlySet<string>): Pick<ClaudeHelper, "kind" | "leftOut"> | string {
  const read = topOf(text);
  if (read === null) return "AMC could not read the lines at its top.";
  if (!readable(read.top.tools) || !readable(read.top.disallowedTools)) return "AMC could not read which tools it may use.";
  const { top, body } = read, leftOut: Stays[] = [], leave = (what: string, why: string): void => { leftOut.push({ what: cleanLabel(what), why }); };

  const own = (typeof top.name === "string" ? top.name : fileName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "helper";
  let name = own;
  for (let next = 2; taken.has(name); next += 1) name = `${own}-${next}`;
  if (name !== own) leave(own, `There is a helper with this name already, so this one would be called ${name}.`);

  let description = (typeof top.description === "string" ? top.description : "").replace(/\\n/g, " ").replace(/\s+/g, " ").trim();
  if (description.length > MAX_DESCRIPTION_CHARS) {
    leave("When to use it", `It has more than ${MAX_DESCRIPTION_CHARS} letters. AMC keeps the beginning.`);
    description = description.slice(0, MAX_DESCRIPTION_CHARS).trim();
  }

  let tools: string[] | null = top.tools === undefined || top.tools === null ? null : namesIn(top.tools).flatMap(one => { if (Object.hasOwn(TOOLS, one)) return TOOLS[one]!; leave(one, whyNoTool(one)); return []; });
  // A tool that was taken away stays away, also when the file names no others.
  const away = new Set(namesIn(top.disallowedTools).map(one => TOOLS[one.replace(/\(.*$/, "")]));
  if (away.size > 0) tools = (tools ?? Object.values(TOOLS)).filter(tool => !away.has(tool));
  if (tools !== null) tools = [...new Set(tools)];
  if (tools?.length === 0) return "It works only with tools that AMC does not give to a helper.";

  const mode = typeof top.permissionMode === "string" ? top.permissionMode : undefined, permissionMode = mode !== undefined && Object.hasOwn(MODES, mode) ? MODES[mode]! : null;
  if (mode !== undefined && permissionMode === null) leave("When it asks you", WITHOUT_ASKING.has(mode) ? "This helper wanted to work without asking. AMC leaves that out."
    : mode === "acceptEdits" ? "This helper wanted to change files without asking. AMC leaves that out, and the helper asks as the chat does." : "AMC does not know this way of asking.");
  if (top.model !== undefined && top.model !== "inherit") leave("Its own AI", "A helper works with the AI of the chat.");

  const turns = Number(top.maxTurns), maxSteps = top.maxTurns !== undefined && Number.isSafeInteger(turns) && turns >= 1 ? Math.min(turns, MAX_AGENT_DEFINITION_STEPS) : null;
  if (top.maxTurns !== undefined && maxSteps !== turns) leave("Most steps", maxSteps === null ? "AMC cannot use this number." : `${MAX_AGENT_DEFINITION_STEPS} are the most in AMC.`);
  const skills = namesIn(top.skills).filter(one => { const fits = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(one); if (!fits) leave(one, "AMC has no skills with a name like this."); return fits; });
  for (const key of Object.keys(top)) if (!READ_HERE.has(key)) leave(key, Object.hasOwn(STAYS, key) ? STAYS[key]! : "AMC does not know this line.");
  return { leftOut, kind: { name, description, body: body.trim(), tools, maxSteps, minutes: null, permissionMode, skills: skills.length > 0 ? skills : null } };
}

/** Everything about a helper but its name: two that agree in it are the same helper. */
const wordsOf = ({ description, body, tools, maxSteps, permissionMode, skills }: HelperKindWords): string => JSON.stringify([description, body.trim(), tools, maxSteps, permissionMode, skills]);

/** One after the other, so that two files with the same name get two names. */
export function claudeHelpers(workspace: string, { claude }: Pick<BringPlaces, "claude"> = bringPlaces()): ClaudeHelper[] {
  const kinds = listHelperKinds(workspace), taken = new Set(kinds.map(({ name }) => name)), found: ClaudeHelper[] = [];
  for (const [root, folder, said] of [[workspace, ".claude/agents", ".claude/agents"], [dirname(claude), `${basename(claude)}/agents`, "~/.claude/agents"]] as const) {
    const stays = (from: string, problem: string, sha256 = ""): void => { found.push({ from: cleanLabel(from), sha256, kind: null, problem, leftOut: [] }); };
    let files: string[];
    try { files = listContainedDir(root, folder).filter(file => file.endsWith(".md") && !file.startsWith(".")).sort(); }
    catch { stays(said, "AMC could not open this folder. It may be a link, and AMC follows none."); continue; }
    if (files.length > MOST) stays(said, `It holds more than ${MOST} files. AMC looks at the first ${MOST}.`);
    for (const file of files.slice(0, MOST)) {
      const from = `${said}/${file}`;
      let bytes: Buffer | null;
      try { bytes = readContainedOrNull(root, `${folder}/${file}`, FILE_BYTES); }
      catch { stays(from, "AMC could not read it. It may be a link, or longer than 64 KB."); continue; }
      if (bytes === null) continue;
      const text = bytes.toString("utf8"), sha256 = sha256Hex(bytes), key = keyLineOf(text);
      if (key !== null) { stays(from, `It holds what looks like a key (line ${key}), so AMC leaves it there.`, sha256); continue; }
      const read = kindFrom(text, file.slice(0, -3), taken);
      if (typeof read === "string") { stays(from, read, sha256); continue; }
      const same = kinds.find(one => wordsOf(one) === wordsOf(read.kind!));
      if (same !== undefined) { stays(from, `You have it in AMC already, as ${same.name}.`, sha256); continue; }
      try { planHelperKind(workspace, read.kind!, null); }
      catch (error) { if (!(error instanceof StepRefusal)) throw error; stays(from, error.message, sha256); continue; }
      taken.add(read.kind!.name);
      found.push({ from: cleanLabel(from), sha256, problem: null, ...read });
    }
  }
  return found;
}
