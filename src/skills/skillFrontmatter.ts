import YAML from "yaml";
import { inAmcNames } from "./claudeToolNames.js";
import { collapseStars, PATH_GLOB_LIMITS, pathGlobProblem } from "./skillPathGlob.js";

/**
 * SKILL.md and command-file frontmatter (SH-EXT-05), parsed as YAML with the installed `yaml` package so block lists
 * work, and validated field by field. A list field that cannot be read is a reported PROBLEM, never an empty list: a
 * `disallowed-tools` that silently restricts nothing is worse than none.
 *
 * Fields follow Claude Code's names. `allowed-tools`, `model` and `effort` are parsed and shown but never applied:
 * workspace text cannot widen a signed tool policy or pick a route. So `allowed-tools` may name anything, as other programs
 * write it (`Bash(git diff:*)`). `disallowed-tools` only narrows, and is obeyed: every item names a tool, of AMC or of
 * Claude Code (./claudeToolNames.ts), and one with a pattern behind it closes the whole tool.
 */
export interface SkillFields {
  readonly name?: string;
  readonly description?: string;
  readonly disableModelInvocation?: true;
  readonly userInvocable?: false;
  readonly argumentHint?: string;
  readonly whenToUse?: string;
  /** Declared names for `$name` substitution; also fed positionally. */
  readonly argumentNames?: readonly string[];
  /** Reported only; never widens policy. */
  readonly allowedTools?: readonly string[];
  /** Narrows the turn's toolset. By the names of AMC. */
  readonly disallowedTools?: readonly string[];
  /** Its `disallowed-tools` name only some uses of a tool, and AMC closes the whole tool. */
  readonly closesWholeTools?: true;
  /** HP-29: workspace-relative globs; the model is offered the skill only after the session read or edited a matching file. */
  readonly paths?: readonly string[];
  /** Reported only. */
  readonly model?: string;
  readonly effort?: string;
}

/** The fields that narrow what a skill may do. One that is written but not read would be lost without a word. */
const NARROWING: readonly string[] = ["disallowed-tools", "disable-model-invocation", "user-invocable", "paths"];
/** A line that begins with one of them, in any case and with or without quotes. */
const NARROWING_LINE = new RegExp(`^\\s*["']?(?:${NARROWING.join("|")})["']?\\s*:`, "i");
const visible = (raw: string): string => raw.replace(/\p{Cf}/gu, "");
/** A field's name by its letters alone, so one of the four is known however it is written: `Disallowed Tools`, `disallowed_tools`, a quote too few. */
const letters = (key: string): string => visible(key).normalize("NFKC").toLowerCase().replace(/[^a-z]/g, "");
const NARROWING_BY_LETTERS: ReadonlyMap<string, string> = new Map(NARROWING.map(name => [letters(name), name]));
/** Latin letters and letters of another script in one name: a Cyrillic a in `disallowed-tools` looks like the real one. */
const MIXED = /^(?=.*\p{Script=Latin}).*(?!\p{Script=Latin})\p{L}/su;

/**
 * Text that has no readable block at its top, but that a person would read as having one: its first line is a `---` line
 * (behind blank lines, HTML comments or invisible characters too), or a line in it begins with a narrowing field. Read as
 * plain text, its limit would be lost without a word.
 */
export function hidesFrontmatter(raw: string): boolean {
  const shown = visible(raw);
  let top = shown.trimStart();
  while (top.startsWith("<!--") && top.includes("-->")) top = top.slice(top.indexOf("-->") + 3).trimStart();
  return top.startsWith("---") || shown.split(/[\r\n\u2028\u2029]/).some(line => NARROWING_LINE.test(line));
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
/** A relative glob: no leading slash, no `..` segment, no control characters, at most 256 characters. */
const PATH_GLOB = /^(?![\\/])(?!(?:.*[\\/])?\.\.(?:[\\/]|$))[^\u0000-\u001f]{1,256}$/;
/** A tool, and perhaps the uses that are meant: `Bash(rm *)`. A bracket inside the brackets is not understood. */
const TOOL_USE = /^([A-Za-z0-9_.:-]{1,128})(\([^()]*\))?$/;
const TEXT_MAX = 1_024;

class FieldError extends Error {}
const fail = (message: string): never => { throw new FieldError(message); };

function text(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return fail(`${key} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > TEXT_MAX) return fail(`${key} exceeds ${TEXT_MAX} characters`);
  return trimmed;
}
function flag(fields: Record<string, unknown>, key: string): boolean | undefined {
  const value = fields[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fail(`${key} must be true or false`);
}
/** A YAML list, or one string (a `[a, b]` flow list read as text included) split on commas and whitespace; every item must look like a name. */
function list(fields: Record<string, unknown>, key: string, pattern: RegExp, what: string): readonly string[] | undefined {
  const value = fields[key];
  if (value === undefined || value === null) return undefined;
  const items = typeof value === "string" ? value.replace(/^\[(.*)\]$/, "$1").split(/[\s,]+/).filter(item => item.length > 0)
    : Array.isArray(value) ? value : fail(`${key} must be a list or a string`);
  if (items.length > 64) return fail(`${key} lists more than 64 items`);
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string" || !pattern.test(item)) return fail(`${key} contains an item that is not a ${what}`);
    out.push(item);
  }
  return Object.freeze(out);
}

const isText = (value: unknown): value is string | string[] =>
  typeof value === "string" || (Array.isArray(value) && value.every(item => typeof item === "string"));

/** Cut at commas and spaces, never inside brackets: `Bash(git diff:*), Read` is two items. */
function outsideBrackets(text: string): string[] {
  const items = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    else if (char === ")" && depth > 0) depth -= 1;
    if (depth === 0 && /[\s,]/.test(char)) items.push("");
    else items[items.length - 1] += char;
  }
  return items.filter(item => item.length > 0);
}

/** `allowed-tools` as written, for showing only. What YAML reads as something else (`- Bash(git log: x)`) is taken from the lines. */
function reportedTools(value: unknown, written: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const tools = isText(value) ? value : isText(written) && written.length > 0 ? written : fail("allowed-tools must be a list or a string");
  return Object.freeze(typeof tools === "string" ? outsideBrackets(tools.replace(/^\[(.*)\]$/, "$1")) : [...tools]);
}

/** `disallowed-tools` by the names of AMC, and whether one of them named only some uses. What cannot be read fails, so no limit is lost. */
function closedTools(value: unknown): Pick<SkillFields, "disallowedTools" | "closesWholeTools"> {
  if (value === undefined || value === null) return {};
  if (!isText(value)) return fail(Array.isArray(value) ? "disallowed-tools contains an item that is not a tool name" : "disallowed-tools must be a list or a string");
  const items = typeof value === "string" ? outsideBrackets(value.replace(/^\[(.*)\]$/, "$1")) : value;
  if (items.length > 64) return fail("disallowed-tools lists more than 64 items");
  const uses = items.map(item => TOOL_USE.exec(item.trim()) ?? fail("disallowed-tools contains an item that is not a tool name"));
  return { disallowedTools: inAmcNames(uses.map(use => use[1]!)), ...(uses.some(use => use[2] !== undefined) ? { closesWholeTools: true as const } : {}) };
}

/** HP-29 `paths`: relative globs, at most 16, each within the matcher's limits (runs of `*` collapsed first). */
function pathGlobs(fields: Record<string, unknown>): readonly string[] | undefined {
  const globs = list(fields, "paths", PATH_GLOB, "relative path glob");
  if (globs === undefined) return undefined;
  if (globs.length > PATH_GLOB_LIMITS.globs) return fail(`paths lists more than ${PATH_GLOB_LIMITS.globs} globs`);
  const collapsed = globs.map(collapseStars);
  const problem = collapsed.map(pathGlobProblem).find(one => one !== null);
  return problem === undefined || problem === null ? Object.freeze(collapsed) : fail(problem);
}

const TEXT_FIELDS = ["name", "description", "argument-hint", "when_to_use", "model", "effort"] as const;
const unquote = (value: string): string => /^(["'])(.*)\1$/.exec(value)?.[2] ?? value;

/**
 * The reader skills were written against before YAML: `key: rest of line`, plus `- item` lines under a `key:` with no
 * value. Null when a key repeats, which is a problem under both readers.
 */
function lineFields(front: string): Record<string, unknown> | null {
  const fields: Record<string, unknown> = {};
  let open: string[] | undefined;
  for (const line of front.split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item !== null && open !== undefined) { open.push(unquote(item[1]!.trim())); continue; }
    open = undefined;
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const key = unquote(line.slice(0, at).trim()), value = line.slice(at + 1).trim();
    if (Object.hasOwn(fields, key)) return null;
    if (value.length > 0) fields[key] = value;
    else { open = []; fields[key] = open; }
  }
  for (const [key, value] of Object.entries(fields)) if (Array.isArray(value) && value.length === 0) fields[key] = "";
  return fields;
}

/**
 * Parse one frontmatter block. Returns the fields, or the reason it cannot be read.
 *
 * LEGACY TEXT STILL LOADS. Skills were written for a `key: rest of line` reader, under which `description: Deploy:
 * ships it`, `*important* tool` and `#1 helper` were plain text; YAML rejects the first two and reads the third as a
 * comment. So when YAML cannot read the block, the line reader decides; and when YAML reads a text field as something
 * other than a string, the line as written wins for that field. A repeated key stays a problem either way.
 */
export function parseSkillFrontmatter(front: string): { fields: SkillFields } | { reason: string } {
  let raw: unknown, yamlProblem: string | undefined;
  try { raw = YAML.parse(front, { maxAliasCount: 8, uniqueKeys: true }); }
  catch (error) { yamlProblem = `frontmatter is not valid YAML: ${error instanceof Error ? error.message.split("\n")[0] : "parse error"}`; }
  const lines = lineFields(front);
  if (yamlProblem !== undefined) {
    if (lines === null) return { reason: yamlProblem };
    raw = lines;
  }
  if (raw === null || raw === undefined) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) return { reason: "frontmatter must be a YAML mapping" };
  let fields = raw as Record<string, unknown>;
  if (yamlProblem === undefined && lines !== null) {
    for (const key of TEXT_FIELDS) {
      const written = lines[key];
      if (typeof fields[key] !== "string" && typeof written === "string" && written.length > 0) fields = { ...fields, [key]: written };
    }
  }
  try {
    for (const key of Object.keys(fields)) {
      const meant = NARROWING_BY_LETTERS.get(letters(key));
      if (meant !== undefined && key !== meant) fail(`it has a setting that looks like ${meant} but is written in another way`);
      if (MIXED.test(visible(key).normalize("NFKC"))) fail("a field name mixes two alphabets");
    }
    const disable = flag(fields, "disable-model-invocation");
    const invocable = flag(fields, "user-invocable");
    const allowedTools = reportedTools(fields["allowed-tools"], lines?.["allowed-tools"]);
    return { fields: {
      ...(text(fields, "name") === undefined ? {} : { name: text(fields, "name")! }),
      ...(text(fields, "description") === undefined ? {} : { description: text(fields, "description")! }),
      ...(disable === true ? { disableModelInvocation: true as const } : {}),
      ...(invocable === false ? { userInvocable: false as const } : {}),
      ...(text(fields, "argument-hint") === undefined ? {} : { argumentHint: text(fields, "argument-hint")! }),
      ...(text(fields, "when_to_use") === undefined ? {} : { whenToUse: text(fields, "when_to_use")! }),
      ...(list(fields, "arguments", NAME, "argument name") === undefined ? {} : { argumentNames: list(fields, "arguments", NAME, "argument name")! }),
      ...(allowedTools === undefined ? {} : { allowedTools }),
      ...closedTools(fields["disallowed-tools"]),
      ...(pathGlobs(fields) === undefined ? {} : { paths: pathGlobs(fields)! }),
      ...(text(fields, "model") === undefined ? {} : { model: text(fields, "model")! }),
      ...(text(fields, "effort") === undefined ? {} : { effort: text(fields, "effort")! })
    } };
  } catch (error) {
    if (error instanceof FieldError) return { reason: error.message };
    throw error;
  }
}
