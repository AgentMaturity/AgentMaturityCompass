/**
 * Claude thinking and effort settings Anthropic documents as returning a 400, refused before any request (review M6).
 *
 * Only what the person explicitly asked is checked; nothing is added to a request. Sources, read 2026-11-23:
 * - Anthropic, "Troubleshooting thinking" (platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting):
 *   "Models marked `Always on` cannot turn thinking off" (Fable 5, 5.1, 5.2, Mythos 5, 5.1, 5.2 and Preview, Opus 5.5);
 *   Claude Sonnet 5.5 returns a 400 on `"disabled"` at every effort level; Opus 5 and Haiku 5.5 accept `"disabled"`
 *   only "at effort `high` or below".
 * - Anthropic, "Effort" (platform.claude.com/docs/en/build-with-claude/effort): the models that take
 *   `output_config.effort`; `max` is listed for all of them except Claude Opus 4.5.
 * Models that think by default are otherwise left as they are. Their thinking blocks are recorded with their signature
 * and sent back unchanged within a tool-use turn (HP-53); earlier turns' blocks are omitted. Not verified against the API.
 */
import { LlmCapabilityError } from "../adapter/providerCapabilities.js";

const ALWAYS_ON = ["claude-fable-5-2", "claude-mythos-5-2", "claude-fable-5-1", "claude-mythos-5-1", "claude-fable-5", "claude-mythos-5",
  "claude-mythos-preview", "claude-opus-5-5", "claude-sonnet-5-5"] as const;
/** Footnote 2 of the same table: these reject `disabled` beside effort `xhigh` or `max`. */
const DISABLED_ONLY_AT_HIGH_OR_BELOW = ["claude-opus-5", "claude-haiku-5-5"] as const;

/**
 * Anthropic, "Effort" (platform.claude.com/docs/en/build-with-claude/effort, read 2026-11-23): the models that take
 * `output_config.effort`; `max` is listed for all of them except Claude Opus 4.5. Effort on any other model is not
 * verified, so it is refused rather than sent.
 */
const EFFORT_MODELS = ["claude-fable-5-2", "claude-mythos-5-2", "claude-fable-5-1", "claude-mythos-5-1", "claude-fable-5", "claude-mythos-5",
  "claude-mythos-preview", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-haiku-5-5", "claude-opus-4-8",
  "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6", "claude-opus-4-5"] as const;
const NO_MAX_EFFORT = ["claude-opus-4-5"] as const;

/** Exactly the documented id, or that id with a date suffix: `claude-opus-5` never matches `claude-opus-5-5`. */
const named = (ids: readonly string[], model: string): boolean => ids.some(id => model === id || new RegExp(`^${id}-\\d{8}$`).test(model));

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
  if (effort !== undefined && (!named(EFFORT_MODELS, model) || (effort === "max" && named(NO_MAX_EFFORT, model)))) {
    throw new AnthropicThinkingRefused(`Effort ${String(effort)} is not documented for Claude model ${model}, so AMC does not send it. `
      + "Remove --effort or --reasoning-effort, or choose a model the Anthropic effort documentation lists. No request was sent.");
  }
  if (thinking !== "disabled") return;
  if (named(ALWAYS_ON, model)) {
    throw new AnthropicThinkingRefused(`Claude model ${model} cannot turn thinking off, so --effort off and --thinking disabled are refused for it. No request was sent.`);
  }
  if (named(DISABLED_ONLY_AT_HIGH_OR_BELOW, model) && (effort === "xhigh" || effort === "max")) {
    throw new AnthropicThinkingRefused(`Claude model ${model} turns thinking off only at effort high or below, so thinking disabled with effort ${String(effort)} `
      + "is refused. Choose a lower effort, or leave thinking on. No request was sent.");
  }
}
