import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { aiCompany, type AiCompanyId } from "../llm/aiCompanies.js";
import { notAllowed, testCompanyKey } from "../llm/companyKeys.js";
import { BrokenKeyError, CompanyAnswerError, learnPictures, listCompanyModels, placedKey, type CompanyKey, type CompanyModels } from "../llm/companyRequest.js";
import { abilitiesOf } from "../llm/modelAbilities.js";
import { hostOf, usualBase } from "../llm/workspaceAis.js";
import { factsOf, type ModelFacts } from "../llm/modelFacts.js";
import { noWayOut } from "../net/networkFailure.js";
import { nativeTaskInputCapabilities } from "../studio/nativeTaskInput.js";
import { STUDIO_LOCAL_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { A4StoreError } from "./a4Store.js";
import { localPerson, modelName } from "./trialRouter.js";

/** Model names are advisory. No user-supplied destination or credential, and no connection until the owner asks. */
const localBody = z.strictObject({ provider: z.enum(STUDIO_LOCAL_PROVIDERS) });
export type LocalServer = typeof STUDIO_LOCAL_PROVIDERS[number];
const LOCAL_NAMES: Readonly<Record<LocalServer, string>> = { ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", llamacpp: "llama.cpp" };
const isLocal = (provider: AiCompanyId | LocalServer): provider is LocalServer => Object.hasOwn(LOCAL_NAMES, provider);

export type KnownModel = CompanyModels["models"][number] & Pick<ModelFacts, "cost">;
export interface KnownModels extends CompanyModels { readonly models: readonly KnownModel[] }

/** The models of one AI company, or of one model server on this computer (it needs no key), that a chat of AMC can use, with what AMC knows about each. */
export async function modelsOf(route: Pick<A4Route, "workspace">, provider: AiCompanyId | LocalServer, given: CompanyKey): Promise<KnownModels> {
  const listed = await listOf(route, provider, given);
  if (isLocal(provider)) await learnPictures(route.workspace, provider, listed.models);
  return withFacts(provider, listed);
}

function withFacts(provider: AiCompanyId | LocalServer, listed: CompanyModels): KnownModels {
  // What the model can do is the company's word; whether AMC can send it pictures is AMC's.
  const sendsPictures = nativeTaskInputCapabilities(provider).maxImages > 0;
  return { ...listed, models: listed.models.map((model) => ({ ...model, ...factsOf(provider, model.id, model.reads ?? (isLocal(provider) ? abilitiesOf(provider, model.id)?.reads : null)),
    pictures: sendsPictures ? model.pictures ?? abilitiesOf(provider, model.id)?.pictures ?? null : false })) };
}

interface ProgramHere extends Pick<KnownModels, "suggested"> { readonly provider: LocalServer; readonly models: KnownModels["models"] | null }

/**
 * Which model servers run on this computer, each with its models. One that does not answer, or that a rule forbids, is no
 * fault here: its models are null. A program that runs and holds no model has an empty list. AMC asks each one for its list
 * only: what an AI can do, it asks when the person uses the program.
 */
export const programsHere = (route: Pick<A4Route, "workspace">): Promise<readonly ProgramHere[]> => Promise.all(STUDIO_LOCAL_PROVIDERS.map(async (provider): Promise<ProgramHere> => {
  try {
    const { models, suggested } = withFacts(provider, await listOf(route, provider, null));
    return { provider, models, suggested };
  } catch (error) {
    if (!(error instanceof A4StoreError)) throw error;
    return { provider, models: error.code === "A4_MODELS_UNAVAILABLE" && error.cause === undefined ? [] : null, suggested: null };
  }
}));

async function listOf(route: Pick<A4Route, "workspace">, provider: AiCompanyId | LocalServer, given: CompanyKey): Promise<CompanyModels> {
  const company = isLocal(provider) ? LOCAL_NAMES[provider] : aiCompany(provider).name;
  const unavailable = (words: string) => a4Fail(409, "A4_MODELS_UNAVAILABLE", words);
  let listed: CompanyModels | null, key = given, name = company;
  try {
    if (key === null) key = placedKey(route.workspace, provider, () => null); // a program on this computer
    if (key !== null && typeof key !== "string" && key.place.own) name = hostOf(key.place);
    listed = await listCompanyModels(route.workspace, provider, key, (id) => modelName.safeParse(id).success);
  } catch (error) {
    const rule = notAllowed(error, name);
    if (rule !== null) throw a4Fail(403, rule.code, rule.words);
    // `cause` tells a program that does not run from one that runs and has no model. It never leaves this process.
    if (isLocal(provider)) throw Object.assign(unavailable(`${name} does not answer on this computer at ${typeof key === "object" && key !== null ? key.place.baseUrl : usualBase(provider)}. Start it and try again, or type the name of the model.`), { cause: error });
    // Only the key test knows what each company means with its answer: Google and xAI say 400 to a wrong key.
    const tested = (error instanceof CompanyAnswerError || error instanceof BrokenKeyError) && key !== null ? await testCompanyKey(route.workspace, provider, key) : null;
    if (tested?.test === "refused") throw a4Fail(422, "A4_KEY_REFUSED", tested.reason);
    throw unavailable(noWayOut(error) ?? `AMC could not read the list of models from ${name}. Try again in a few minutes, or type the name of the model.`);
  }
  if (listed === null) throw unavailable(`AMC has no list of models for ${name}. Type the name of the model as ${name} writes it.`);
  if (listed.models.length === 0) throw unavailable(`${name} lists no model that can chat. ${isLocal(provider) ? "Load one there" : `Check your ${name} account`}, or type the name of the model.`);
  return listed;
}

export async function localModels(route: A4Route): Promise<void> {
  assertQuery(route.params, []);
  const { body: { provider } } = await readJson(route, localBody);
  localPerson(route);
  const { models } = await listOf(route, provider, null);
  localPerson(route);
  apiSuccess(route.res, { provider, models: models.map(({ id }) => id).slice(0, 256) });
}
