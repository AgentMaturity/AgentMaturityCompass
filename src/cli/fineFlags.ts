/** `--temperature`, `--top-p`, `--top-k` and `--seed` of `amc chat` and `amc agent-loop run` (src/llm/fineValues.ts). */
import type { Command } from "commander";
import { FINE_LIMITS, FINE_NAMES, fineRule, type FineFlags } from "../llm/fineValues.js";

export function withFineOptions(command: Command): Command {
  return command
    .option("--temperature <number>", "how varied the answers are, 0 to 2, for an AI that takes it (Claude, Gemini and GPT from 5 on take none)")
    .option("--top-p <share>", "choose only among the likeliest words up to this share, 0.05 to 1, for an AI that takes it")
    .option("--top-k <count>", "choose only among this many of the likeliest words, 1 to 100, for an AI that takes it")
    .option("--seed <number>", "the same seed can give the same answer again; the company does not promise it");
}
export const fineFlags = (options: FineFlags): FineFlags => ({ temperature: options.temperature, topP: options.topP, topK: options.topK, seed: options.seed });
export const fineArgs = (options: FineFlags): string[] => FINE_NAMES.flatMap(name => options[name] === undefined ? [] : [`--${FINE_LIMITS[name].title}`, options[name]]);

/** The flags that this other model never uses, for `/model` in a chat: without them, and what they are in words. */
export function withoutUnfit(provider: string, model: string, options: FineFlags): { readonly flags: FineFlags; readonly lost: string } {
  const lost = FINE_NAMES.filter(name => { const rule = fineRule(name, { provider, model, thinks: false }); return options[name] !== undefined && !rule.takes; });
  return { flags: Object.fromEntries(lost.map(name => [name, undefined])), lost: lost.map(name => FINE_LIMITS[name].title).join(" and ") };
}
