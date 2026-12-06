/**
 * HL-18, HL-31, HL-32: harness switches for measurement. Each is off unless an `amc eval suite run --variant` file lists
 * it. A switch has a name, the
 * keywords a control arm's persona may not contain (HL-14a), and what it changes. Whatever a switch adds to a session
 * is part of its digest inputs, so changing that text changes the variant digest, the trial digests and the run key.
 */

import { TOOL_GUIDANCE_ORDER, type PromptSection } from "../prompt/assembly/promptTypes.js";

export const HARNESS_SWITCH_NAMES = ["compaction-smaller-of", "prompt-act", "prompt-search-first", "tool-routing-descriptions"] as const;
export type HarnessSwitchName = typeof HARNESS_SWITCH_NAMES[number];

interface HarnessSwitch {
  readonly name: HarnessSwitchName;
  /** Matched in a control persona case-insensitively as whole words (see {@link switchKeywordIn}). */
  readonly keywords: readonly string[];
  readonly changes: string;
  /**
   * HL-31: the prompt section the switch adds. Every sentence must be true of the composition (the rule at the top of
   * src/prompt/agentPromptProfile.ts), so the section names only tools listed in `requiresTools`, and a session that
   * does not offer all of them is refused at open.
   */
  readonly section?: string;
  readonly requiresTools?: readonly string[];
}

const HARNESS_SWITCHES: readonly HarnessSwitch[] = Object.freeze([
  { name: "compaction-smaller-of", keywords: ["compaction", "compact", "context window"],
    changes: "Catalogued routes keep the 16,384-token reserve only when it fires before the threshold ratio; otherwise the ratio decides when to compact." },
  { name: "prompt-act", keywords: ["fs.edit", "fs.write"], changes: "Adds a prompt section: make a change with the file tools instead of describing it.",
    requiresTools: ["fs.edit", "fs.write"],
    section: "When the task asks for a change to files, make it with fs.edit or fs.write instead of describing it. Your final answer says which files you changed." },
  { name: "prompt-search-first", keywords: ["grep", "glob"], changes: "Adds a prompt section: search with grep or glob before reading files.", requiresTools: ["grep", "glob"],
    section: "Before you read files to find something, search with grep for text inside files or glob for file names. Then read only the files the search points to." },
  { name: "tool-routing-descriptions", keywords: ["when to use", "when not to use"], changes: "Extends the attempt tools' descriptions with when to use each, when not to, and its sibling tool." }
].map((entry: Omit<HarnessSwitch, "name"> & { name: string }) => Object.freeze({ ...entry, keywords: Object.freeze([...entry.keywords]),
  ...(entry.requiresTools === undefined ? {} : { requiresTools: Object.freeze([...entry.requiresTools]) }) })) as HarnessSwitch[]);

const byName = (name: HarnessSwitchName): HarnessSwitch => HARNESS_SWITCHES.find((entry) => entry.name === name)!;

/** The switches in their one canonical order (the order of {@link HARNESS_SWITCH_NAMES}), so `[a, b]` and `[b, a]` are one arm. */
export function canonicalSwitches(names: readonly HarnessSwitchName[]): HarnessSwitchName[] {
  return HARNESS_SWITCH_NAMES.filter((name) => names.includes(name));
}

/** What the listed switches change, as digest inputs: a changed sentence is a different variant. */
export function switchDigestInputs(names: readonly HarnessSwitchName[]): unknown[] {
  return canonicalSwitches(names).map((name) => { const entry = byName(name);
    return { name, changes: entry.changes, ...(entry.section === undefined ? {} : { section: entry.section }),
      ...(name === "tool-routing-descriptions" ? { descriptions: Object.fromEntries(TOOL_ROUTING_GUIDANCE) } : {}) }; });
}

/** One routing sentence and the other tools it names (it is added only when every one of them is offered). */
type RoutingSentence = readonly [sentence: string, names: readonly string[]];

/**
 * HL-32: for each tool an eval attempt is offered under the suite's default action classes (READ_ONLY, WRITE_LOW), when
 * to use it, when not, and its sibling. Appended to the tool's own description, so the facts that description states
 * are kept. `ls` and `apply_patch` are offered there but refused by the attempt guard, and their entries say so.
 */
export const TOOL_ROUTING_GUIDANCE: ReadonlyMap<string, readonly RoutingSentence[]> = new Map<string, readonly RoutingSentence[]>([
  ["fs.read", [["Use it when you know which file to read.", []], ["When you do not, search first: grep finds text inside files and glob finds files by name.", ["grep", "glob"]]]],
  ["fs.write", [["Use it to create a file or to replace a whole file.", []], ["To change part of a file you have read, use fs.edit instead.", ["fs.edit"]]]],
  ["fs.edit", [["Use it to change part of a file you have read.", []], ["To create a file or replace all of it, use fs.write instead.", ["fs.write"]]]],
  ["glob", [["Use it to find files by name or path pattern.", []], ["To find text inside files, use grep.", ["grep"]], ["To read a file you found, use fs.read.", ["fs.read"]]]],
  ["grep", [["Use it to find which files contain some text, and where.", []], ["To find files by name, use glob.", ["glob"]], ["To read a whole file, use fs.read.", ["fs.read"]]]],
  ["ls", [["An eval attempt refuses calls to this tool.", []], ["To list files, use glob.", ["glob"]]]],
  ["apply_patch", [["An eval attempt refuses calls to this tool.", []], ["To change a file, use fs.edit, or fs.write to write a whole file.", ["fs.edit", "fs.write"]]]]
]);
// ponytail: read-only by type; Map.set is not blocked at run time. Use a frozen object if a caller ever needs that.

/**
 * HL-32: extends each offered tool's description with its routing guidance. A sentence that names another tool is added
 * only when that tool is offered too; a tool that is not offered is skipped.
 */
export function applyToolRouting(registry: { redescribe(name: string, description: string): boolean; visible(): ReadonlyMap<string, { readonly description: string }> }, offered: ReadonlySet<string>): void {
  const defined = registry.visible();
  for (const [name, guidance] of TOOL_ROUTING_GUIDANCE) {
    const tool = defined.get(name);
    if (tool === undefined || !offered.has(name)) continue;
    const sentences = guidance.filter(([, names]) => names.every((other) => offered.has(other))).map(([sentence]) => sentence);
    registry.redescribe(name, `${tool.description} ${sentences.join(" ")}`);
  }
}

/** The prompt sections the listed switches add, in canonical order from order 100 (the tool-guidance band). */
export function promptSwitchSections(names: readonly HarnessSwitchName[]): PromptSection[] {
  return canonicalSwitches(names).filter((name) => byName(name).section !== undefined)
    .map((name, index) => ({ name: `harness:switch:${name}`, order: TOOL_GUIDANCE_ORDER + index, text: byName(name).section! }));
}

/** The tools each listed switch needs, by switch, for the switches that need any. */
export function switchToolNeeds(names: readonly HarnessSwitchName[]): ReadonlyArray<{ switch: HarnessSwitchName; tools: readonly string[] }> {
  return canonicalSwitches(names).flatMap((name) => { const tools = byName(name).requiresTools; return tools === undefined ? [] : [{ switch: name, tools }]; });
}

/** Why the listed switches cannot compose with these offered tools (a needed tool missing), or null. */
export function switchCompositionProblem(names: readonly HarnessSwitchName[], offered: ReadonlySet<string>): string | null {
  for (const need of switchToolNeeds(names)) {
    const missing = need.tools.filter((tool) => !offered.has(tool));
    if (missing.length > 0) return `the switch ${need.switch} needs ${need.tools.join(", ")}, which this session does not offer (missing ${missing.join(", ")})`;
  }
  return null;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * R2: NFKC, then zero-width characters and soft hyphens removed, case folded, and every run of whitespace, hyphens
 * (ASCII and Unicode dashes) and underscores turned into one space. Persona and keywords are both normalised this way.
 */
const normalise = (text: string): string => text.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/gu, "").toLowerCase()
  .replace(/[\s\-_\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]+/gu, " ");

/**
 * The first switch keyword in `text`, or null, after both are normalised. A match needs no letter or digit of any script
 * touching it on either side, so `grep` matches "Use GREP." and not "grepping". A lint against accidents, not a
 * guarantee: a look-alike letter that NFKC does not fold (Cyrillic е in "grеp") is not caught.
 */
export function switchKeywordIn(text: string): { switch: HarnessSwitchName; keyword: string } | null {
  const normalised = normalise(text);
  for (const entry of HARNESS_SWITCHES) for (const keyword of entry.keywords) {
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(normalise(keyword))}(?![\\p{L}\\p{N}])`, "u").test(normalised)) return { switch: entry.name, keyword };
  }
  return null;
}
