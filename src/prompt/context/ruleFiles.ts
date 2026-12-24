/**
 * Rule files of the top folder: `.claude/rules/**\/*.md`, as Claude Code has them, and `.amc/rules/*.md`. A file without
 * `paths:` in its head counts from the start. One with `paths:` counts once the AI has read or changed a file that fits.
 *
 * The patterns are the folder's words, so they never become a regular expression: braces are written out here, and the
 * matcher of the skills does the rest (src/skills/skillPathGlob.ts). AMC follows no link here, neither to a file nor to a
 * folder. What does not count comes back with its reason, for the person and for the AI.
 */
import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { parseSkillFrontmatter } from "../../skills/skillFrontmatter.js";
import { compilePathGlob, matchPathGlob } from "../../skills/skillPathGlob.js";
import { DEFAULT_MAX_INSTRUCTION_FILE_BYTES, readBoundedInstructionText } from "./instructionFiles.js";

/** Weakest first. AMC's own folder has no folders in it that are read. */
const PLACES = [{ folder: ".claude/rules", depth: 8 }, { folder: ".amc/rules", depth: 0 }] as const;
export const RULE_FOLDERS: readonly string[] = PLACES.map(({ folder }) => folder);
const MOST_FILES = 32, MOST_ENTRIES = 2_000, MOST_PATTERNS = 64;
/** Stands for a comma inside braces while the head of a file is read: a list there may be one line with commas. */
const COMMA = "\uE000";

export interface RuleFile {
  readonly name: string;
  /** The patterns as they stand in the file. Null: it counts for the whole folder. */
  readonly paths: readonly string[] | null;
  /** `waits`: no file that fits was touched yet. */
  readonly state: "counts" | "waits";
}
export interface RuleProblem { readonly name: string; readonly why: string }
export interface RuleFiles { readonly files: readonly RuleFile[]; readonly problems: readonly RuleProblem[] }

/** `src/{a,b}.ts` as `src/a.ts` and `src/b.ts`, or null when it says too many files. */
function writtenOut(pattern: string): string[] | null {
  let all = [pattern];
  for (;;) {
    const next = all.flatMap(one => {
      const group = new RegExp(`\\{([^{}]*${COMMA}[^{}]*)\\}`).exec(one);
      return group === null ? [one] : group[1]!.split(COMMA).map(part => one.slice(0, group.index) + part + one.slice(group.index + group[0].length));
    });
    if (next.length > MOST_PATTERNS) return null;
    if (next.length === all.length && next.every((one, index) => one === all[index])) return next;
    all = next;
  }
}

/** The reasons of the skill reader, for a person. The words of the file are in none of them. */
const WHY: readonly (readonly [RegExp, string])[] = [
  [/wildcards/, "one of its patterns has more than 8 wildcards"], [/more than \d+ globs/, "it has more than 16 patterns"],
  [/longer than/, "one of its patterns is too long"], [/relative path glob/, "one of its patterns leads out of the folder or is no pattern"]
];

/** For which files a rule file counts, or why AMC cannot tell. A head that cannot be read never means "for all files". */
function pathsOf(content: string): { readonly paths: readonly string[] | null } | { readonly why: string } {
  const text = content.replace(/^\uFEFF/, "");
  if (!/^---[ \t]*(?:\r?\n|$)/.test(text)) return { paths: null };
  const head = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (head === null) return { why: "its head begins with --- and has no end" };
  const read = parseSkillFrontmatter((head[1] ?? "").replace(/\{[^{}\n]*\}/g, group => group.replace(/\s*,\s*/g, COMMA)));
  if ("reason" in read) return { why: WHY.find(([known]) => known.test(read.reason))?.[1] ?? "AMC cannot read its head, so it cannot tell for which files it counts" };
  const { paths } = read.fields;
  return { paths: paths === undefined || paths.length === 0 ? null : paths };
}

function fits(paths: readonly string[], touched: readonly string[]): boolean {
  const matchers = paths.flatMap(pattern => writtenOut(pattern) ?? []).map(compilePathGlob);
  return touched.some(file => matchers.some(matcher => matchPathGlob(matcher, file)));
}

/** The names of the rule files, in a fixed order, and every link on the way. */
function found(workspace: string): { readonly names: readonly string[]; readonly problems: RuleProblem[] } {
  const names: string[] = [], problems: RuleProblem[] = [];
  let left = MOST_ENTRIES;
  const link = (name: string): void => { problems.push({ name, why: "it is a link, and AMC follows no link here" }); };
  const walk = (name: string, depth: number): void => {
    let entries: Dirent[];
    try { entries = readdirSync(join(workspace, name), { withFileTypes: true }); } catch { problems.push({ name, why: "AMC cannot open this folder" }); return; }
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      const at = `${name}/${entry.name}`;
      if (--left < 0) return;
      if (entry.isSymbolicLink()) link(at);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) names.push(at);
      else if (entry.isDirectory() && depth > 0) walk(at, depth - 1);
    }
  };
  for (const { folder, depth } of PLACES) {
    // `.claude` itself may be a link too.
    const way = [folder.split("/")[0]!, folder].map(name => ({ stat: lstatSync(join(workspace, name), { throwIfNoEntry: false }) }));
    if (way[1]!.stat === undefined) continue;
    if (way.some(({ stat }) => stat?.isSymbolicLink())) link(folder); else if (way[1]!.stat.isDirectory()) walk(folder, depth);
  }
  if (left < 0) problems.push({ name: RULE_FOLDERS[0]!, why: `AMC looks at ${MOST_ENTRIES.toLocaleString("en-US")} names there, and there are more` });
  return { names, problems };
}

/** Reads the heads of the rule files. `touched`: the files that the AI has read or changed so far, from the top folder on. */
export function ruleFiles(workspace: string, touched: readonly string[] = []): RuleFiles {
  const { names, problems } = found(workspace), files: RuleFile[] = [];
  for (const name of names.slice(0, MOST_FILES)) {
    const read = readBoundedInstructionText(workspace, name, DEFAULT_MAX_INSTRUCTION_FILE_BYTES);
    // Too long, or no text: the loader says that in its own words, as for every other file.
    const head = read === null || read.content === "" ? { paths: null } : pathsOf(read.content);
    if ("why" in head) { problems.push({ name, why: head.why }); continue; }
    if (head.paths?.some(pattern => writtenOut(pattern) === null)) { problems.push({ name, why: `one of its patterns stands for more than ${MOST_PATTERNS} patterns` }); continue; }
    files.push({ name, paths: head.paths?.map(pattern => pattern.replaceAll(COMMA, ",")) ?? null, state: head.paths === null || fits(head.paths, touched) ? "counts" : "waits" });
  }
  for (const name of names.slice(MOST_FILES)) problems.push({ name, why: `at most ${MOST_FILES} rule files count` });
  return { files, problems };
}
