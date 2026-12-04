/**
 * HL-18, HL-31, HL-32: harness switches for measurement. Each is off unless an `amc eval suite run --variant` file lists
 * it; the eval trial runner is the only caller that sets one (AgentSessionInit.switches). A switch has a name, the
 * keywords a control arm's persona may not contain (HL-14a), and what it changes. Whatever a switch adds to a session
 * is part of its digest inputs, so changing that text changes the variant digest, the trial digests and the run key.
 */

import { TOOL_GUIDANCE_ORDER, type PromptSection } from "../prompt/assembly/promptTypes.js";

export const HARNESS_SWITCH_NAMES = ["compaction-smaller-of", "prompt-act", "prompt-search-first", "prompt-search-ask-act", "tool-routing-descriptions"] as const;
export type HarnessSwitchName = typeof HARNESS_SWITCH_NAMES[number];

export interface HarnessSwitch {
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

export const HARNESS_SWITCHES: readonly HarnessSwitch[] = Object.freeze([
  { name: "compaction-smaller-of", keywords: ["compaction", "compact", "context window"],
    changes: "Catalogued routes keep the 16,384-token reserve only when it fires before the threshold ratio; otherwise the ratio decides when to compact." },
  { name: "prompt-act", keywords: ["fs.edit", "fs.write"], changes: "Adds a prompt section: make a change with the file tools instead of describing it.",
    requiresTools: ["fs.edit", "fs.write"],
    section: "When the task asks for a change to files, make it with fs.edit or fs.write instead of describing it. Your final answer says which files you changed." },
  { name: "prompt-search-first", keywords: ["grep", "glob"], changes: "Adds a prompt section: search with grep or glob before reading files.", requiresTools: ["grep", "glob"],
    section: "Before you read files to find something, search with grep for text inside files or glob for file names. Then read only the files the search points to." },
  { name: "prompt-search-ask-act", keywords: ["grep", "glob", "ask_user"], changes: "Adds a prompt section: search, ask with ask_user when the files leave a choice open, then act.",
    requiresTools: ["grep", "glob", "ask_user"],
    section: "Search first with grep for text inside files or glob for file names. When the results leave a choice open that the files do not settle, ask with ask_user before you change anything. Then act on the answer." },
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
    return { name, changes: entry.changes, ...(entry.section === undefined ? {} : { section: entry.section }) }; });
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

/** Why the listed switches cannot compose with these offered tools, or null: two search sections, or a needed tool missing. */
export function switchCompositionProblem(names: readonly HarnessSwitchName[], offered: ReadonlySet<string>): string | null {
  if (names.includes("prompt-search-first") && names.includes("prompt-search-ask-act")) return "the switches prompt-search-first and prompt-search-ask-act cannot be combined";
  for (const need of switchToolNeeds(names)) {
    const missing = need.tools.filter((tool) => !offered.has(tool));
    if (missing.length > 0) return `the switch ${need.switch} needs ${need.tools.join(", ")}, which this session does not offer (missing ${missing.join(", ")})`;
  }
  return null;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The first switch keyword in `text`, or null. A keyword matches case-insensitively when no letter, digit or underscore
 * touches it on either side, so `grep` matches "Use GREP." and not "grepping"; a phrase must appear with single spaces.
 */
export function switchKeywordIn(text: string): { switch: HarnessSwitchName; keyword: string } | null {
  for (const entry of HARNESS_SWITCHES) for (const keyword of entry.keywords) {
    if (new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(keyword)}(?![A-Za-z0-9_])`, "i").test(text)) return { switch: entry.name, keyword };
  }
  return null;
}
