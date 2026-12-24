/**
 * Which levels of thinking a Claude takes, and the settings Anthropic documents as returning a 400, refused before any
 * request (review M6).
 *
 * The lists hold only what older models lack, so they never grow: a new Claude takes every level on its first day. What
 * Anthropic's own list of models says about a model comes first (../modelAbilities.ts). Sources, read 2026-12-25:
 * - Anthropic, "Effort" (platform.claude.com/docs/en/build-with-claude/effort): Claude 4.7 and later take low, medium,
 *   high, xhigh and max. Mythos Preview, Opus 4.6 and Sonnet 4.6 lack xhigh, Opus 4.5 lacks xhigh and max. Haiku 4.5,
 *   Sonnet 4.5, Opus 4.1 and older take no effort.
 * - Anthropic, "Troubleshooting thinking" (platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting):
 *   Haiku 4.5 and 5.5, Sonnet 4.5 to 5, Opus 4.5 to 5 and older accept `thinking: disabled`; Opus 5 and Haiku 5.5 "at
 *   effort `high` or below". Every other Claude thinks always.
 * Only what the person explicitly asked is checked; nothing is added to a request. Models that think by default are
 * otherwise left as they are. Their thinking blocks are recorded with their signature and sent back unchanged within a
 * tool-use turn (HP-53); earlier turns' blocks are omitted. Not verified against the API.
 */
import { LlmCapabilityError } from "../adapter/providerCapabilities.js";
import { abilitiesOf } from "../modelAbilities.js";
import { EFFORT_LEVELS, type Effort } from "../reasoningParams.js";

/** Claude 3 and before, whose names carry the number first. */
const FIRST_NAMES = /^claude-(?:instant|\d)(?:[-.]|$)/;
const NO_EFFORT = ["claude-haiku-4-5", "claude-sonnet-4-5", "claude-sonnet-4", "claude-sonnet-4-0", "claude-opus-4-1", "claude-opus-4", "claude-opus-4-0"] as const;
const NO_XHIGH = ["claude-mythos-preview", "claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-4-5"] as const;
const NO_MAX = ["claude-opus-4-5"] as const;
/** Besides the ones without effort. */
const CAN_STOP = ["claude-haiku-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5"] as const;
/** Footnote 2 of the same page: these reject `disabled` beside effort `xhigh` or `max`. */
const DISABLED_ONLY_AT_HIGH_OR_BELOW = ["claude-opus-5", "claude-haiku-5-5"] as const;
/** "Effort" names medium for these when nobody chooses, and high for every other one that takes a level. */
const USUALLY_MEDIUM = ["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] as const;
/** "Troubleshooting thinking": these can stop, and think when nobody says anything. */
const THINK_UNLESS_STOPPED = ["claude-opus-5", "claude-sonnet-5", "claude-haiku-5-5"] as const;
/** The newest version on the pages above: 5.6. */
const READ_UP_TO = 5.6;

/** Exactly the documented id, or that id with a date suffix: `claude-opus-5` never matches `claude-opus-5-5`. */
const named = (ids: readonly string[], model: string): boolean => ids.some(id => model === id || new RegExp(`^${id}-\\d{8}$`).test(model));

/** The version in a name like claude-opus-5-6 or claude-opus-5-20260601, or null. */
export function claudeVersion(model: string): number | null {
  const [, major, minor] = /^claude-[a-z]+-(\d)(?:-(\d))?(?:-\d{8})?$/.exec(model) ?? [];
  return major === undefined ? null : Number(`${major}.${minor ?? 0}`);
}

export interface ClaudeLevels {
  /** What AMC can ask this model for. */
  readonly offered: readonly Effort[];
  /** What Anthropic names for it. */
  readonly known: readonly Effort[];
  /** The level it takes when nobody chooses, or null. */
  readonly usual: Effort | null;
}

export function claudeLevels(model: string): ClaudeLevels {
  // Another name at an address that speaks Anthropic's language: nothing is known, so a person may try every level.
  if (!model.startsWith("claude-")) return { offered: EFFORT_LEVELS, known: [], usual: null };
  const said = abilitiesOf("anthropic", model), older = FIRST_NAMES.test(model) || named(NO_EFFORT, model);
  const stops = said?.stops ?? (older || named(CAN_STOP, model));
  const lacks = (level: Effort): boolean => older || (level === "xhigh" && named(NO_XHIGH, model)) || (level === "max" && named(NO_MAX, model));
  const offered = EFFORT_LEVELS.filter(level => level === "off" ? stops : said?.levels ? said.levels.includes(level) : !lacks(level));
  const sure = Boolean(said?.levels) || older || named(NO_XHIGH, model) || (claudeVersion(model) ?? Infinity) <= READ_UP_TO;
  return { offered, known: sure ? offered : offered.filter(level => level !== "xhigh" && level !== "max"),
    usual: !sure || !offered.includes("medium") ? null : named(USUALLY_MEDIUM, model) ? "medium" : "high" };
}

/** Whether this Claude thinks in a request that says nothing about thinking. */
export const thinksByItself = (model: string): boolean => !claudeLevels(model).offered.includes("off") || named(THINK_UNLESS_STOPPED, model);

/** A refusal in words, typed as the capability refusal the loop and failover already handle. */
class AnthropicThinkingRefused extends LlmCapabilityError {
  constructor(words: string) {
    super("thinking-replay", "unsupported");
    this.message = words;
    this.name = "AnthropicThinkingRefused";
  }
}

/** Refuses, in words, a thinking or effort setting the person asked for that Anthropic documents as a 400 for `model`. */
export function assertAnthropicThinkingParams(model: string, params: Record<string, unknown>): void {
  const thinking = (params.thinking as { type?: unknown } | undefined)?.type;
  const effort = (params.output_config as { effort?: unknown } | undefined)?.effort;
  const { offered } = claudeLevels(model);
  if (effort !== undefined && !offered.some(level => level === effort)) {
    throw new AnthropicThinkingRefused(`Effort ${String(effort)} is not documented for Claude model ${model}, so AMC does not send it. `
      + `${offered.some(level => level !== "off") ? `It takes ${offered.filter(level => level !== "off").join(", ")}.` : "It takes no effort setting."} No request was sent.`);
  }
  if (thinking !== "disabled") return;
  if (!offered.includes("off")) {
    throw new AnthropicThinkingRefused(`Claude model ${model} cannot turn thinking off, so --effort off and --thinking disabled are refused for it. No request was sent.`);
  }
  if (named(DISABLED_ONLY_AT_HIGH_OR_BELOW, model) && (effort === "xhigh" || effort === "max")) {
    throw new AnthropicThinkingRefused(`Claude model ${model} turns thinking off only at effort high or below, so thinking disabled with effort ${String(effort)} `
      + "is refused. Choose a lower effort, or leave thinking on. No request was sent.");
  }
}
