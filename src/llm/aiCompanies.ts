/**
 * The AI companies a person can connect with a key: names in plain words, the page that gives out the keys, and how its
 * keys begin. The web address and the name of the stored key are the ones AMC's own routes use (`nativeRouteDefaults`),
 * so a key can only go where the chats go. Key pages were read on 2026-12-23. The usage pages answered on 2026-12-24.
 */
import { defaultCredentialRefFor, nativeRouteDefaults } from "./nativeRouteDefaults.js";

export const AI_COMPANY_IDS = ["anthropic", "openai", "gemini", "mistral", "deepseek", "xai", "groq", "openrouter", "together", "fireworks"] as const;
export type AiCompanyId = typeof AI_COMPANY_IDS[number];

export interface AiCompany {
  readonly id: AiCompanyId;
  readonly name: string;
  /** What its AIs are called, or whose AIs it runs. */
  readonly ais: string;
  readonly keyPage: string;
  /** How every key of this company begins; null where that does not tell companies apart. */
  readonly keyStarts: string | null;
  /** Where the company itself shows what was used and what is left. */
  readonly usagePage: string;
  /** Whether it also tells AMC, for the key alone (companyBalance.ts). */
  readonly tellsLeft: boolean;
}

const company = (id: AiCompanyId, name: string, ais: string, keyPage: string, usagePage: string, keyStarts: string | null = null): AiCompany =>
  Object.freeze({ id, name, ais, keyPage, keyStarts, usagePage, tellsLeft: id === "openrouter" || id === "deepseek" });

export const AI_COMPANIES: readonly AiCompany[] = Object.freeze([
  company("anthropic", "Anthropic", "Claude", "https://platform.claude.com/keys/api-keys", "https://platform.claude.com/settings/billing", "sk-ant-"),
  company("openai", "OpenAI", "GPT", "https://platform.openai.com/api-keys", "https://platform.openai.com/usage", "sk-proj-"),
  company("gemini", "Google", "Gemini", "https://aistudio.google.com/apikey", "https://aistudio.google.com/usage", "AIza"),
  company("mistral", "Mistral", "Mistral", "https://console.mistral.ai/api-keys", "https://admin.mistral.ai/organization/usage"),
  company("deepseek", "DeepSeek", "DeepSeek", "https://platform.deepseek.com/api_keys", "https://platform.deepseek.com/usage"),
  company("xai", "xAI", "Grok", "https://console.x.ai/team/default/api-keys", "https://console.x.ai/", "xai-"),
  company("groq", "Groq", "Open models such as Llama", "https://console.groq.com/keys", "https://console.groq.com/dashboard/usage", "gsk_"),
  company("openrouter", "OpenRouter", "Many AIs with one key", "https://openrouter.ai/keys", "https://openrouter.ai/settings/credits", "sk-or-"),
  company("together", "Together", "Open models from many makers", "https://api.together.ai/settings/projects/~current/api-keys", "https://api.together.ai/settings/organization/~current/billing"),
  company("fireworks", "Fireworks", "Open models from many makers", "https://app.fireworks.ai/settings/users/api-keys", "https://app.fireworks.ai/account/billing")
]);

export function aiCompany(id: AiCompanyId): AiCompany {
  return AI_COMPANIES.find((entry) => entry.id === id)!;
}

/** Whose key begins like this. It takes the first characters only, never a whole key; null: they fit no company, or several. */
export function guessCompany(prefix: string): AiCompanyId | null {
  return AI_COMPANIES.find(({ keyStarts }) => keyStarts !== null && prefix.startsWith(keyStarts))?.id ?? null;
}

/** The name under which this company's key is stored, the same one every route of AMC reads. */
export function companyKeyName(id: AiCompanyId): string {
  return nativeRouteDefaults(id)!.defaultCredentialRef!;
}

/**
 * Why a key with this name stays here, or null: it is the usual name of one company's key, and the question goes to the
 * usual address of another one. At an address of their own a person names the key that fits.
 */
export function keyOfAnotherCompany(providerId: string, baseUrl: string | undefined, name: string): string | null {
  const own = defaultCredentialRefFor(providerId, baseUrl);
  const other = own === null || own === name ? undefined : AI_COMPANIES.find(({ id }) => companyKeyName(id) === name);
  return other === undefined ? null : `${name} is the usual name of the key for ${other.name}. AMC does not send it to another company. Leave out --credential to use ${own}, or save your key under a name of its own: amc credentials set <NAME>`;
}

/** The company and the AI of "ollama/llama3.2". Only the first slash divides. */
export function splitAi(typed: string): { readonly provider: string; readonly model?: string } {
  const slash = typed.indexOf("/");
  return slash < 0 ? { provider: typed.trim() } : { provider: typed.slice(0, slash).trim(), model: typed.slice(slash + 1).trim() };
}
