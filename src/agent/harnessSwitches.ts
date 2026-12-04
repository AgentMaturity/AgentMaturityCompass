/**
 * HL-18, HL-31, HL-32: harness switches for measurement. Each is off unless an `amc eval suite run --variant` file lists
 * it; the eval trial runner is the only caller that sets one (AgentSessionInit.switches). A switch has a name, the
 * keywords a control arm's persona may not contain (HL-14a), and what it changes. Whatever a switch adds to a session
 * is part of its digest inputs, so changing that text changes the variant digest, the trial digests and the run key.
 */

export const HARNESS_SWITCH_NAMES = ["compaction-smaller-of", "prompt-act", "prompt-search-first", "prompt-search-ask-act", "tool-routing-descriptions"] as const;
export type HarnessSwitchName = typeof HARNESS_SWITCH_NAMES[number];

export interface HarnessSwitch {
  readonly name: HarnessSwitchName;
  /** Matched in a control persona case-insensitively as whole words (see {@link switchKeywordIn}). */
  readonly keywords: readonly string[];
  readonly changes: string;
}

export const HARNESS_SWITCHES: readonly HarnessSwitch[] = Object.freeze([
  { name: "compaction-smaller-of", keywords: ["compaction", "compact", "context window"],
    changes: "Catalogued routes keep the 16,384-token reserve only when it fires before the threshold ratio; otherwise the ratio decides when to compact." },
  { name: "prompt-act", keywords: ["fs.edit", "fs.write"], changes: "Adds a prompt section: make a change with the file tools instead of describing it." },
  { name: "prompt-search-first", keywords: ["grep", "glob"], changes: "Adds a prompt section: search with grep or glob before reading files." },
  { name: "prompt-search-ask-act", keywords: ["grep", "glob", "ask_user"], changes: "Adds a prompt section: search, ask with ask_user when the files leave a choice open, then act." },
  { name: "tool-routing-descriptions", keywords: ["when to use", "when not to use"], changes: "Extends the attempt tools' descriptions with when to use each, when not to, and its sibling tool." }
].map((entry) => Object.freeze({ ...entry, keywords: Object.freeze([...entry.keywords]) })) as HarnessSwitch[]);

const byName = (name: HarnessSwitchName): HarnessSwitch => HARNESS_SWITCHES.find((entry) => entry.name === name)!;

/** The switches in their one canonical order (the order of {@link HARNESS_SWITCH_NAMES}), so `[a, b]` and `[b, a]` are one arm. */
export function canonicalSwitches(names: readonly HarnessSwitchName[]): HarnessSwitchName[] {
  return HARNESS_SWITCH_NAMES.filter((name) => names.includes(name));
}

/** What the listed switches change, as digest inputs: a changed sentence is a different variant. */
export function switchDigestInputs(names: readonly HarnessSwitchName[]): unknown[] {
  return canonicalSwitches(names).map((name) => ({ name, changes: byName(name).changes }));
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
