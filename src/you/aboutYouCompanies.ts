/**
 * The AIs AMC can ask: the name a person knows, and the company whose computers read the words. HERE is an AI on a
 * computer of the person. PASSED_ON is an AI whose reader AMC cannot name: OpenRouter hands the words on.
 */
import { AI_COMPANIES } from "../llm/aiCompanies.js";
import { nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";
import { credentialOptionalOrigin } from "../llm/providers/openaiCompatibleRoutes.js";
import type { STUDIO_TRIAL_PROVIDERS } from "../llm/studioProviders.js";

const HERE = "here", PASSED_ON = "passed on";
type AiId = typeof STUDIO_TRIAL_PROVIDERS[number] | "azure-openai";

const AIS: Readonly<Record<AiId, readonly [name: string, company: string]>> = {
  anthropic: ["Claude", "Anthropic"], openai: ["OpenAI", "OpenAI"], "openai-responses": ["OpenAI", "OpenAI"], chatgpt: ["ChatGPT", "OpenAI"],
  codex: ["Codex", "OpenAI"], gemini: ["Gemini", "Google"], "gemini-audio": ["Gemini", "Google"],
  xai: ["Grok", "xAI"], mistral: ["Mistral", "Mistral"], groq: ["Groq", "Groq"], deepseek: ["DeepSeek", "DeepSeek"], together: ["Together", "Together"],
  fireworks: ["Fireworks", "Fireworks"], "azure-openai": ["Azure OpenAI", "Microsoft"], openrouter: ["OpenRouter", PASSED_ON],
  ollama: ["Ollama", HERE], lmstudio: ["LM Studio", HERE], vllm: ["vLLM", HERE], llamacpp: ["llama.cpp", HERE],
  ondevice: ["the small AI", HERE], stub: ["the stand-in AI", HERE]
};

export const AI_IDS: readonly string[] = Object.keys(AIS);
const find = (ai: string): readonly [string, string] | undefined => Object.hasOwn(AIS, ai) ? AIS[ai as AiId] : undefined;
export const isKnownAi = (ai: string): boolean => find(ai) !== undefined;
export const aiName = (ai: string): string => find(ai)?.[0] ?? ai;
/** Who gets the words. */
export const companyName = (ai: string): string => AI_COMPANIES.find(one => one.id === ai)?.name ?? aiName(ai);
/** AMC can reach OpenAI and Gemini in two ways, each with a name of its own. For a person that is one AI: the first name. */
export const mainAi = (ai: string): string => Object.keys(AIS).find(one => aiName(one) === aiName(ai)) ?? ai;

/**
 * `gets`: whether the companies in `hiddenFrom` leave the lines to its AIs, at their usual addresses. It is the switch of
 * one company, so it stays true while everything is paused or the project says no.
 */
export interface AiCompany { readonly name: string; readonly ais: readonly string[]; readonly gets: boolean }

/** Every company with its AIs. An AI on a computer of the person, and one whose reader AMC cannot name, stand under their own name. */
export function aiCompanies(hiddenFrom: readonly string[]): readonly AiCompany[] {
  const ofCompany = (ai: AiId): string => AIS[ai][1] === HERE || AIS[ai][1] === PASSED_ON ? AIS[ai][0] : AIS[ai][1];
  const ais = Object.keys(AIS) as AiId[];
  return [...new Set(ais.map(ofCompany))].map(name => {
    const own = ais.filter(ai => ofCompany(ai) === name);
    return { name, ais: own, gets: own.every(ai => mayGetLines(ai, hiddenFrom)) };
  });
}

const originOf = (address: string): string | null => URL.canParse(address) ? new URL(address).origin : null;
/** AMC itself sets the address of these. */
const FIXED: readonly string[] = ["chatgpt", "codex", "ondevice", "stub"];
/** Each customer of Azure OpenAI has an address of their own at Microsoft, and types it in. */
const isAzure = (address: string): boolean => /^https:\/\/[^/]+\.openai\.azure\.com(?::\d+)?$/.test(originOf(address) ?? "");

/**
 * Who reads the words: the company of the AI at an address of its own, and nobody else at an address on this computer.
 * Anywhere else it can be anybody.
 */
function readerOf(ai: string, address: string | undefined): string {
  const company = find(ai)?.[1] ?? PASSED_ON, own = nativeRouteDefaults(ai)?.defaultBaseUrl ?? null;
  if (address === undefined || FIXED.includes(ai)) return company;
  if (company === HERE) return credentialOptionalOrigin(address) ? HERE : PASSED_ON;
  return (ai === "azure-openai" ? isAzure(address) : own !== null && originOf(own) === originOf(address)) ? company : PASSED_ON;
}

/**
 * Whether this AI may get the lines, at `address` or at its usual one. Switching off one AI switches off its company, so a
 * sentence kept from OpenAI does not reach it through ChatGPT. An AI whose reader AMC cannot name gets nothing as soon as
 * anything is switched off. With a name on the list that this AMC does not know, only an AI on this computer gets them.
 */
export function mayGetLines(ai: string, hiddenFrom: readonly string[], address?: string): boolean {
  if (hiddenFrom.length === 0) return true;
  const company = readerOf(ai, address);
  if (company === PASSED_ON || hiddenFrom.includes(ai)) return false;
  return company === HERE || hiddenFrom.every(hidden => isKnownAi(hidden) && find(hidden)?.[1] !== company);
}
