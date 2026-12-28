/**
 * The highest level of thinking in a workspace. Its owner sets it in the signed .amc/ops-policy.yaml, and an organisation
 * sets one for a whole computer in its own policy. The lower one of the two counts.
 *
 * What a person can choose is cut in src/settings/chat/thinking.ts. The runtime checks every request again with
 * {@link withinHighest}, so a typed flag, a schedule or an older chat does not go around it.
 */
import { isDeepStrictEqual } from "node:util";
import { loadManagedState } from "../managed/managedPolicy.js";
import { loadOpsPolicy, verifyOpsPolicySignature } from "../ops/policy.js";
import { LlmCapabilityError } from "./adapter/providerCapabilities.js";
import { effortLevels, type EffortLevels } from "./effortLevels.js";
import { EFFORT_LEVELS, reasoningParamsFor, type Effort } from "./reasoningParams.js";

/** The words of the chat (src/settings/register/chat.ts). */
export const EFFORT_WORDS: Readonly<Record<Effort, string>> = { off: "No thinking", low: "A little", medium: "Medium", high: "Hard", xhigh: "Very hard", max: "As hard as it can" };

export interface HighestEffort {
  readonly level: Effort;
  /** Who set it, as a sentence begins. */
  readonly by: "The owner of this workspace" | "Your organisation";
  /** False: the signature of the workspace's file does not check out, so nobody knows whether the owner wrote this. */
  readonly checked: boolean;
}

const rank = (level: Effort): number => EFFORT_LEVELS.indexOf(level);

function fromOwner(workspace: string): HighestEffort | null {
  let level: Effort | "any" | undefined;
  // A session reads this file for each of its rows, so a file that nobody can read stops it there, with its own words.
  try { level = loadOpsPolicy(workspace).opsPolicy.ais?.highestThinking; } catch { return null; }
  if (level === undefined || level === "any") return null;
  return { level, by: "The owner of this workspace", checked: verifyOpsPolicySignature(workspace).valid };
}

/** Null where nobody set one. */
export function highestEffort(workspace: string | undefined): HighestEffort | null {
  const managed = loadManagedState(), theirs = managed.state === "active" ? managed.policy.floor.thinking?.highest : undefined;
  const own = workspace === undefined ? null : fromOwner(workspace);
  if (theirs === undefined || (own !== null && (!own.checked || rank(own.level) <= rank(theirs)))) return own;
  return { level: theirs, by: "Your organisation", checked: true };
}

export const atMost = ({ by, level }: HighestEffort): string => `${by} allows at most "${EFFORT_WORDS[level]}".`;

/**
 * What AMC asks an AI for when nobody chose a level: null where the AI stays below the highest one by itself, or where AMC
 * cannot set its level; "none" where every level of this AI is higher.
 */
export function askedInstead(provider: string, { offered, known, usual }: EffortLevels, highest: HighestEffort, replacing = false): Effort | "none" | null {
  const fits = (level: Effort): boolean => rank(level) <= rank(highest.level);
  if (!replacing && (offered.every(fits) || (usual !== null && fits(usual)))) return null;
  // Nobody knows whether this model on this computer thinks at all, and it costs nothing there.
  if (!replacing && known.length === 0 && ["ollama", "vllm", "llamacpp"].includes(provider)) return null;
  return (known.length > 0 ? known : offered).filter(fits).at(-1) ?? "none";
}

class HighestEffortRefused extends LlmCapabilityError {
  constructor(words: string) { super("thinking-output", "unsupported"); this.message = `${words} No request was sent.`; this.name = "HighestEffortRefused"; }
}

type Params = Readonly<Record<string, unknown>>;
const inside = (value: unknown, ...names: readonly string[]): unknown =>
  names.reduce<unknown>((at, name) => typeof at === "object" && at !== null ? (at as Params)[name] : undefined, value);

/** The level that a request asks for, in the form of any company. Null: the AI decides. "tokens": a number instead of a level. */
export function levelIn(params: Params): Effort | "tokens" | null {
  const asked = inside(params, "output_config", "effort") ?? inside(params, "reasoning", "effort") ?? params.reasoning_effort ?? params.think
    ?? inside(params, "generationConfig", "thinkingConfig", "thinkingLevel");
  const word = typeof asked === "string" ? asked.toLowerCase() : asked;
  if (word === "minimal") return "low";
  const level = EFFORT_LEVELS.find(one => one === word);
  if (level !== undefined) return level;
  const tokens = inside(params, "thinking", "budget_tokens") ?? inside(params, "generationConfig", "thinkingConfig", "thinkingBudget");
  if (word === "none" || word === false || tokens === 0 || inside(params, "thinking", "type") === "disabled") return "off";
  return tokens === undefined ? null : "tokens";
}

/** Whether this request lets the AI think before it answers. Null: neither the request nor its catalog says it. */
export function asksToThink(params: Params, known: boolean | null): boolean | null {
  const level = levelIn(params), type = inside(params, "thinking", "type");
  if (level !== null) return level !== "off";
  return type === "adaptive" || type === "enabled" || inside(params, "generationConfig", "thinkingConfig", "includeThoughts") === true ? true : known;
}

const isRecord = (value: unknown): value is Params => typeof value === "object" && value !== null && !Array.isArray(value);
/** `more` over `params`, also inside the parts that both have. */
const together = (params: Params, more: Params): Record<string, unknown> => ({ ...params,
  ...Object.fromEntries(Object.entries(more).map(([name, value]) => [name, isRecord(value) && isRecord(params[name]) ? together(params[name], value) : value])) });

/**
 * The params of a request below the highest level: as they are, with a level where nobody chose one, or a refusal in words.
 * `fromRecord`: the level stands in the signed record of a chat. A limit that came later lowers it there, or the chat ended.
 */
export function withinHighest(workspace: string | undefined, provider: string, model: string, params: Record<string, unknown>, fromRecord = false): Record<string, unknown> {
  const highest = highestEffort(workspace);
  if (highest === null) return params;
  const levels = effortLevels(provider, model), asked = levelIn(params);
  if (levels.offered.length === 0 && asked === null) return params;
  if (!highest.checked) throw new HighestEffortRefused("AMC cannot check the signature of .amc/ops-policy.yaml, so it does not know how hard an AI may think here. An owner looks at the file and signs it with: amc ops sign.");
  if (asked === "tokens") throw new HighestEffortRefused(`${atMost(highest)} A number of tokens for thinking cannot be compared with that. Choose a level with --effort.`);
  if (asked !== null && rank(asked) <= rank(highest.level)) return params;
  if (asked !== null && !fromRecord) throw new HighestEffortRefused(`${atMost(highest)} Choose that level or a lower one.`);
  const instead = askedInstead(provider, levels, highest, asked !== null);
  if (instead === null) return params;
  if (instead === "none") throw new HighestEffortRefused(`${atMost(highest)} ${model} always thinks harder than that. Choose another AI.`);
  const changed = together(params, reasoningParamsFor(provider, { effort: instead }, { maxTokens: Number.MAX_SAFE_INTEGER }));
  return isDeepStrictEqual(changed, params) ? params : changed;
}
