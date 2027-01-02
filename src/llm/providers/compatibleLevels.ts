/**
 * Which levels of thinking a model takes at the companies that share OpenAI's older form, and in the model servers of this
 * computer. What the list of the company, or the server itself, says about a model comes first (../modelAbilities.ts). The
 * tables below are for the lists that say nothing. Sources, read 2026-12-25, not verified with a key:
 * - xAI, "Reasoning" (docs.grok.com). Grok 4.5 takes "xhigh" as "high" without a word, so AMC does not offer it there. For
 *   the model with several agents the level is the number of its agents, so AMC leaves it out.
 * - Mistral, "Reasoning" (docs.mistral.ai). - Groq, "Reasoning" (console.groq.com/docs/reasoning).
 * Together and Fireworks name levels for some of their models, and AMC reads no list of them, so a person can only try.
 */
import { LlmCapabilityError } from "../adapter/providerCapabilities.js";
import { abilitiesOf } from "../modelAbilities.js";
import { EFFORT_LEVELS, type Effort } from "../reasoningParams.js";

export interface CompatibleLevels {
  readonly offered: readonly Effort[];
  readonly known: readonly Effort[];
  /** The level the model takes when nobody chooses, or null. */
  readonly usual: Effort | null;
}

type Named = readonly [model: RegExp, levels: readonly Effort[], usual?: Effort];
const BY_NAME: Readonly<Record<string, readonly Named[]>> = {
  xai: [
    [/multi-agent/, []],
    [/^grok-4\.[67](?:-|$)/, ["low", "medium", "high", "xhigh"], "high"],
    [/^grok-4\.5(?:-|$)/, ["low", "medium", "high"], "high"],
    [/^grok-4\.3(?:-|$)/, ["off", "low", "medium"], "low"]
  ],
  mistral: [
    [/^mistral-(?:small-2603|medium-3-5)$/, ["off", "high"]],
    [/^mistral-large-4-0$/, ["low", "medium", "high"], "high"],
    [/^zai-glm-5-3(?:-flash)?$/, ["low", "high", "max"]]
  ],
  groq: [
    [/^openai\/gpt-oss-(?:20|120)b$/, ["low", "medium", "high"]],
    [/^qwen\/qwen3\.8-27b$/, ["off", "low", "medium", "high"]],
    [/^meta-models\/muse-spark-open$/, ["low", "medium", "high", "xhigh"], "xhigh"],
    [/^(?:llama|meta-llama\/|minimaxai\/)|safeguard/, []]
  ]
};
/** What a person may try where nobody named the levels of the model. */
const TO_TRY: Readonly<Record<string, readonly Effort[]>> = { ollama: ["off", "low", "medium", "high", "max"], vllm: ["off", "low", "medium", "high"] };
const USUALLY_TRIED: readonly Effort[] = ["low", "medium", "high"];

/** What the company or the server says about this model, or what its page says, or null. */
function named(provider: string, model: string): Omit<CompatibleLevels, "known"> | null {
  const row = Object.hasOwn(BY_NAME, provider) ? BY_NAME[provider]!.find(([name]) => name.test(model)) : undefined;
  if (row?.[1].length === 0) return { offered: [], usual: null };
  const said = abilitiesOf(provider, model);
  if (said?.levels) return { offered: EFFORT_LEVELS.filter(level => level === "off" ? said.stops === true : said.levels!.includes(level)), usual: said.usual };
  return row === undefined ? null : { offered: row[1], usual: row[2] ?? null };
}

export function compatibleLevels(provider: string, model: string | null): CompatibleLevels {
  const said = model === null ? null : named(provider, model);
  return said === null ? { offered: TO_TRY[provider] ?? USUALLY_TRIED, known: [], usual: null } : { ...said, known: said.offered };
}

class LevelRefused extends LlmCapabilityError {
  constructor(words: string) { super("thinking-output", "unsupported"); this.message = words; this.name = "LevelRefused"; }
}

/** Refuses, before anything is sent, a level that the company or the server does not name for this model. */
export function assertNamedLevel(provider: string, model: string, params: Readonly<Record<string, unknown>>): void {
  const asked = params.reasoning_effort ?? (params.reasoning as { effort?: unknown } | undefined)?.effort ?? params.think;
  const level = EFFORT_LEVELS.find(one => one === (asked === "none" || asked === false ? "off" : asked)), said = named(provider, model);
  if (level === undefined || said === null || said.offered.includes(level)) return;
  throw new LevelRefused(`${said.offered.length === 0 ? `${model} takes no level of thinking.` : level === "off" ? `${model} cannot turn thinking off.`
    : `${model} does not take the level ${level}. It takes ${said.offered.join(", ")}.`} No request was sent.`);
}
