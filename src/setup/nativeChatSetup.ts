/**
 * Chat's setup questions, asked before its line editor exists (a readline left on stdin would also take the keys of a
 * masked question into its line and history): a list of the AIs that can answer now, and for somebody who types names the
 * provider (the one whose API key is in the environment offered as the default), the model (with the family the workspace model taxonomy expects), and a missing credential, stored the
 * way `amc credentials set` stores it, behind a masked prompt. Nothing here prints or logs a key value.
 */
import { defaultModelTaxonomy, modelTaxonomyPath, readSignedModelTaxonomy } from "../bridge/modelTaxonomy.js";
import { pathExists } from "../utils/fs.js";
import type { newChatWay } from "../llm/providers/openaiLevels.js";
import { nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";
import { NATIVE_FIRST_USE_PROVIDER_LIST, NATIVE_FIRST_USE_PROVIDERS, type NativeFirstUseGuide, type NativeFirstUseOptions } from "./nativeFirstUseGuide.js";

export interface ChatSetupDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly log: (line: string) => void;
  /** A plain question; null when the operator cancels (Ctrl-C). */
  readonly ask: (message: string) => Promise<string | null>;
  /** The masked question `amc credentials set` asks for a reference; null when the operator cancels. */
  readonly askSecret: (ref: string) => Promise<string | null>;
  readonly inspect: (options: NativeFirstUseOptions) => Promise<NativeFirstUseGuide>;
  readonly storeCredential: (input: { ref: string; value: string; options: NativeFirstUseOptions }) => Promise<string>;
  /** Family patterns per taxonomy provider, e.g. anthropic → ["claude-*"]. */
  readonly modelFamilies: (workspace: string, provider: string) => readonly string[];
  /** The AIs that this person put in order, first one first (docs/ABOUT_YOU.md). `refused`: the rules here do not allow it. */
  readonly usual?: (workspace: string, agentId?: string) => Promise<readonly UsualAi[]>;
  /** Which of OpenAI's two ways a new chat with this model takes here (src/llm/providers/openaiLevels.ts). */
  readonly openaiWay?: (options: NativeFirstUseOptions, model: string) => Promise<ReturnType<typeof newChatWay>>;
  /** A list of what can answer now (starterAi.ts), of one company when the person named it. `type`: ask for the names instead. */
  readonly choose?: (options: NativeFirstUseOptions) => Promise<{ readonly provider: string; readonly model?: string } | "type" | null>;
}
export interface UsualAi { readonly provider: string; readonly model: string; readonly name: string; readonly refused?: boolean }

/** The first real provider whose default credential reference is set in the environment (presence only, never the value). */
export function providerWithKeyInEnv(env: NodeJS.ProcessEnv): { provider: string; ref: string } | null {
  for (const provider of NATIVE_FIRST_USE_PROVIDERS) {
    const ref = nativeRouteDefaults(provider)?.defaultCredentialRef;
    if (provider !== "stub" && ref && (env[ref] ?? "").trim().length > 0) return { provider, ref };
  }
  return null;
}

/** The provider name the workspace model taxonomy files a chat provider under (bridge providers), or null. */
function taxonomyProvider(provider: string): string | null {
  if (provider === "openai" || provider === "openai-responses") return "openai";
  if (provider === "gemini" || provider === "gemini-audio") return "gemini";
  if (["anthropic", "xai", "openrouter"].includes(provider)) return provider;
  return ["ollama", "lmstudio", "vllm", "llamacpp"].includes(provider) ? "local" : null;
}

export function workspaceModelFamilies(workspace: string, provider: string): readonly string[] {
  const filed = taxonomyProvider(provider);
  if (filed === null) return [];
  try {
    // Before a workspace exists these are examples. Never offer a family from an unverified file.
    const taxonomy = pathExists(modelTaxonomyPath(workspace)) ? readSignedModelTaxonomy(workspace) : defaultModelTaxonomy();
    return taxonomy?.taxonomy.providers.find((entry) => entry.provider === filed)?.families.map((family) => family.pattern) ?? [];
  } catch {
    return []; // an unreadable taxonomy only loses the hint
  }
}

/** The first AI of the person's own order that can answer here, or null. It says which AIs it passed over, and why. */
async function usualSetup(options: NativeFirstUseOptions, deps: ChatSetupDeps): Promise<{ provider: string; model: string; guide: NativeFirstUseGuide } | null> {
  const passed: string[] = [];
  for (const { provider, model, name, refused } of await deps.usual?.(options.workspace, options.agentId) ?? []) {
    if (!NATIVE_FIRST_USE_PROVIDERS.includes(provider)) { passed.push(`${name} answers only in the browser.`); continue; }
    if (refused) { passed.push(`The rules here do not allow ${name}.`); continue; }
    const guide = await deps.inspect({ ...options, provider, model });
    if (guide.status === "needs-credential") { passed.push(`AMC has no key for ${name} here.`); continue; }
    if (guide.status === "blocked") { passed.push(`${name} is not ready here.`); continue; }
    deps.log([...passed, `${name} answers (${model}). ${passed.length === 0 ? "It is your usual AI." : "It is the next one in your order."}`].join(" "));
    return { provider, model, guide };
  }
  if (passed.length > 0) deps.log(passed.join(" "));
  return null;
}

/** Provider, model and credential for chat, or null when the operator cancelled a question. A flag wins over the usual AI. */
export async function resolveChatSetup(options: NativeFirstUseOptions & { readonly session?: string; readonly forkFrom?: string }, deps: ChatSetupDeps): Promise<{ provider: string; model: string | undefined; guide: NativeFirstUseGuide } | null> {
  // An old chat goes on with an AI that somebody names, never with another one by itself.
  if ([options.provider, options.model, options.baseUrl, options.credential, options.session, options.forkFrom].every(flag => flag === undefined)) {
    const usual = await usualSetup(options, deps);
    if (usual !== null) return usual;
  }
  let provider = options.provider, model = options.model;
  if (deps.choose !== undefined && provider !== "stub" && !model?.trim() && options.baseUrl === undefined) {
    const chosen = await deps.choose(options);
    if (chosen === null) return null;
    if (chosen !== "type") ({ provider, model } = { model, ...chosen });
  }
  if (provider === undefined) {
    const keyed = providerWithKeyInEnv(deps.env);
    deps.log(`Choose ${NATIVE_FIRST_USE_PROVIDER_LIST.replace(/, or stub$/, "")} for a real answer. Type stub for made-up answers. No AI runs.`);
    const answer = await deps.ask(keyed === null ? "AI company or local AI: " : `AI company or local AI [${keyed.provider}, ${keyed.ref} is set]: `);
    if (answer === null) return null;
    provider = answer.trim() || keyed?.provider || "";
  }
  if (provider !== "stub" && !model?.trim()) {
    const families = deps.modelFamilies(options.workspace, provider);
    const answer = await deps.ask(`Model name${families.length > 0 ? ` (this folder expects ${families.join(" or ")} for ${provider})` : ""}: `);
    if (answer === null) return null;
    model = answer.trim();
  }
  // Who typed --provider openai asked for that way.
  if (options.provider === undefined && provider === "openai" && model) {
    const way = await deps.openaiWay?.(options, model);
    provider = way?.provider ?? provider;
    if (way?.why !== undefined) deps.log(way.why);
  }
  const chosen = { ...options, provider, model };
  let guide = await deps.inspect(chosen);
  if (guide.status === "needs-credential" && guide.credential !== null) {
    const ref = guide.credential.ref;
    deps.log(`${ref} is not configured. Paste it to store it as \`amc credentials set ${ref}\` does (masked; never shown or put on a command line), or press Enter to stop.`);
    const value = await deps.askSecret(ref);
    if (value === null) return null;
    if (value.trim().length > 0) {
      deps.log(`Stored ${ref} in ${await deps.storeCredential({ ref, value: value.trim(), options: chosen })}.`);
      guide = await deps.inspect(chosen);
    }
  }
  return { provider, model, guide };
}
