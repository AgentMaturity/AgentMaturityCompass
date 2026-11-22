/**
 * Claude models that think without being asked, and what AMC does about it before any request (review M6).
 *
 * Source: Anthropic, "Troubleshooting thinking" (platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting,
 * read 2026-11-23), table "Thinking support, defaults, and rejected configurations by model":
 * "Models marked `Always on` cannot turn thinking off. Models marked `On` default to thinking. Claude Opus 5, Claude
 * Sonnet 5, and Claude Haiku 5.5 accept `thinking: {type: "disabled"}`." Opus 5 and Haiku 5.5 accept it only "at effort
 * `high` or below". Claude Sonnet 5.5 rejects `"disabled"`; its `"between_tools"` mode still returns "short updates it
 * writes between tool calls ... as thinking blocks".
 *
 * The recorded rule (D-01): AMC does not record a thinking block's signature, so a thinking block can never be sent
 * back beside tool calls or in a later turn. A model that thinks by default would return such blocks on every tools
 * request. So, before any header:
 * - a model that can turn thinking off is sent the explicit `thinking: {type: "disabled"}` unless the request asked for
 *   thinking itself (which reasoningParams admits only for a single tools-free turn);
 * - a model that cannot turn it off is refused for a request that offers tools or carries earlier turns, in words;
 *   a single tools-free turn stays admitted, as the recorded rule allows.
 * Models not named here follow their documented default (off, or no thinking at all) and are unchanged.
 */
import { LlmCapabilityError } from "../adapter/providerCapabilities.js";

const ALWAYS_ON = ["claude-fable-5-2", "claude-mythos-5-2", "claude-fable-5-1", "claude-mythos-5-1", "claude-fable-5", "claude-mythos-5",
  "claude-mythos-preview", "claude-opus-5-5", "claude-sonnet-5-5"] as const;
const DISABLEABLE = ["claude-opus-5", "claude-sonnet-5", "claude-haiku-5-5"] as const;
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
export class AnthropicThinkingRefused extends LlmCapabilityError {
  constructor(words: string) {
    super("thinking-replay", "unsupported");
    this.message = words;
    this.name = "AnthropicThinkingRefused";
  }
}

/**
 * The params to send to Anthropic `model`, or a refusal. `continues`: the request offers tools or carries earlier turns.
 * Pure; the caller passes what it knows before any header.
 */
export function anthropicThinkingParams(model: string, params: Record<string, unknown>, continues: boolean): Record<string, unknown> {
  const thinking = (params.thinking as { type?: unknown } | undefined)?.type;
  const effort = (params.output_config as { effort?: unknown } | undefined)?.effort;
  if (effort !== undefined && (!named(EFFORT_MODELS, model) || (effort === "max" && named(NO_MAX_EFFORT, model)))) {
    throw new AnthropicThinkingRefused(`Effort ${String(effort)} is not documented for Claude model ${model}, so AMC does not send it. `
      + "Remove --effort or --reasoning-effort, or choose a model the Anthropic effort documentation lists. No request was sent.");
  }
  if (named(ALWAYS_ON, model)) {
    if (thinking === "disabled") throw new AnthropicThinkingRefused(`Claude model ${model} cannot turn thinking off, so --effort off and --thinking disabled are refused for it. No request was sent.`);
    if (continues) {
      throw new AnthropicThinkingRefused(`Claude model ${model} always thinks, and AMC does not yet keep the signature a thinking block needs to be sent back `
        + "beside tool calls or in a later turn. Run it with --tools none for a single turn, or choose a model that can turn thinking off. No request was sent.");
    }
    return params;
  }
  if (named(DISABLEABLE, model) && (thinking === undefined || thinking === "disabled")) {
    if (named(DISABLED_ONLY_AT_HIGH_OR_BELOW, model) && (effort === "xhigh" || effort === "max")) {
      throw new AnthropicThinkingRefused(`Claude model ${model} thinks by default and turns it off only at effort high or below; effort ${String(effort)} `
        + "would leave it thinking, which AMC cannot send back yet. Choose --effort high or lower. No request was sent.");
    }
    return thinking === "disabled" ? params : { ...params, thinking: { type: "disabled" } };
  }
  return params;
}
