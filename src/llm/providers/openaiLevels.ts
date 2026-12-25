/**
 * How hard a GPT can think, and which of OpenAI's two ways a new chat takes, both by the name of the model: OpenAI's
 * list of models says neither. The newer way is the Responses API ("openai-responses"), the older one Chat Completions
 * ("openai"). Source: OpenAI, "Reasoning" (developers.openai.com/api/docs/guides/reasoning, read 2026-12-25).
 * Not verified with a key.
 */
import { LlmCapabilityError } from "../adapter/providerCapabilities.js";
import { EFFORT_LEVELS, type Effort } from "../reasoningParams.js";

export const isOpenai = (provider: string): boolean => provider === "openai" || provider === "openai-responses";

/** The number in a name like gpt-6.1-sol: 6.01. A second part of ten stays above one of nine. Null without a number. */
function release(model: string): number | null {
  const [, major, minor] = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model) ?? [];
  return major === undefined ? null : Number(major) + Number(minor ?? 0) / 100;
}
/** The page names GPT up to 6.3. */
const READ_UP_TO = 6.03, NEWER_WAY_FROM = 5.04;

/** Exactly this name, or this name with a date behind it. */
const named = (ids: readonly string[], model: string): boolean => ids.some(id => model === id || (model.startsWith(`${id}-`) && /^\d{4}-\d{2}-\d{2}$/.test(model.slice(id.length + 1))));
const CANNOT_STOP = ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"] as const;
/** "Chat Completions does not support function calling" with these. */
const NO_FOLDER_THE_OLDER_WAY = ["gpt-6-astra", "gpt-6.1-sol"] as const;

export interface GptLevels { readonly offered: readonly Effort[]; readonly known: readonly Effort[]; readonly usual: Effort | null }
/** The page names their usual level: medium. */
const USUALLY_MEDIUM = /^gpt-(?:5\.5|5\.6|6-sol|6-luna|6\.1-sol|6\.3-astra)(?:-|$)/;

export function gptLevels(provider: string, model: string): GptLevels {
  if (/^(?:chat)?gpt-[1-4](?!\d)/.test(model)) return { offered: [], known: [], usual: null }; // GPT 4 and before do not think.
  const version = release(model), usual = ["low", "medium", "high"] as const;
  if (version === null || version > READ_UP_TO) return { offered: usual, known: [], usual: null };
  const stops = version > 5 && !named(CANNOT_STOP, model), newest = version >= NEWER_WAY_FROM;
  const offered = EFFORT_LEVELS.filter(level => level === "off" ? stops : level === "xhigh" ? newest : level === "max" ? newest && provider === "openai-responses" : true);
  // The page names every level for one model. For the others it says that the levels differ.
  return { offered, known: named(["gpt-6.3-astra"], model) ? offered : usual, usual: USUALLY_MEDIUM.test(model) ? "medium" : null };
}

class OpenaiRefused extends LlmCapabilityError {
  constructor(words: string) { super("thinking-output", "unsupported"); this.message = words; this.name = "OpenaiRefused"; }
}

/** Refuses, before anything is sent, what OpenAI documents as a refusal for this model. */
export function assertOpenaiRequest(provider: string, model: string, params: Readonly<Record<string, unknown>>, tools: boolean): void {
  if (tools && provider === "openai" && named(NO_FOLDER_THE_OLDER_WAY, model)) {
    throw new OpenaiRefused(`This chat uses OpenAI's older way, and ${model} cannot use a folder there. Start a new chat with the provider openai-responses. No request was sent.`);
  }
  const asked = params.reasoning_effort ?? (params.reasoning as { effort?: unknown } | undefined)?.effort;
  const level = asked === "none" ? "off" : asked, version = release(model), { offered } = gptLevels(provider, model);
  const read = offered.length === 0 || (version !== null && version <= READ_UP_TO);
  if (!read || !EFFORT_LEVELS.some(one => one === level) || offered.some(one => one === level)) return;
  throw new OpenaiRefused(level === "off" ? `${model} cannot turn thinking off. No request was sent.`
    : `${model} does not take the level ${String(level)}${provider === "openai" && level === "max" ? " in OpenAI's older way" : ""}. ${
      offered.length ? `It takes ${offered.join(", ")}.` : "It takes no level."} No request was sent.`);
}

const FOLDER = "Some of the newest GPT models cannot use a folder there.";

/**
 * The way of a new chat with a key for OpenAI: GPT from 5.4 on takes the newer one, unless the rules or the signed price
 * of this folder have only the older one. A chat that is open keeps its way. The page has the same rule in chat/ais.js.
 */
export function newChatWay(model: string, here: { readonly refused: boolean; readonly priced: boolean }): { readonly provider: "openai" | "openai-responses"; readonly why?: string } {
  if ((release(model) ?? 0) < NEWER_WAY_FROM) return { provider: "openai" };
  if (here.refused) return { provider: "openai", why: `The rules here allow only OpenAI's older way. ${FOLDER}` };
  if (here.priced) return { provider: "openai", why: `The spending limit here names only OpenAI's older way. ${FOLDER}` };
  return { provider: "openai-responses" };
}
