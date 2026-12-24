import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { aiCompany, type AiCompanyId } from "../llm/aiCompanies.js";
import { notAllowed, testCompanyKey } from "../llm/companyKeys.js";
import { BrokenKeyError, CompanyAnswerError, companyOrigin, listCompanyModels, type CompanyModels } from "../llm/companyRequest.js";
import { noWayOut } from "../net/networkFailure.js";
import { nativeTaskInputCapabilities } from "../studio/nativeTaskInput.js";
import { STUDIO_LOCAL_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localPerson, modelName } from "./trialRouter.js";

/** Model names are advisory. No user-supplied destination or credential, and no connection until the owner asks. */
const localBody = z.strictObject({ provider: z.enum(STUDIO_LOCAL_PROVIDERS) });
type LocalServer = typeof STUDIO_LOCAL_PROVIDERS[number];
const LOCAL_NAMES: Readonly<Record<LocalServer, string>> = { ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", llamacpp: "llama.cpp" };
const isLocal = (provider: AiCompanyId | LocalServer): provider is LocalServer => Object.hasOwn(LOCAL_NAMES, provider);

/** The models of one AI company, or of one model server on this computer (`key` null), that a chat of AMC can use. */
export async function modelsOf(route: A4Route, provider: AiCompanyId | LocalServer, key: string | null): Promise<CompanyModels> {
  const name = isLocal(provider) ? LOCAL_NAMES[provider] : aiCompany(provider).name;
  const unavailable = (words: string) => a4Fail(409, "A4_MODELS_UNAVAILABLE", words);
  let listed: CompanyModels | null;
  try { listed = await listCompanyModels(route.workspace, provider, key, (id) => modelName.safeParse(id).success); }
  catch (error) {
    const rule = notAllowed(error, name);
    if (rule !== null) throw a4Fail(403, rule.code, rule.words);
    if (isLocal(provider)) throw unavailable(`${name} does not answer on this computer at ${companyOrigin(provider)}. Start it and try again, or type the name of the model.`);
    // Only the key test knows what each company means with its answer: Google and xAI say 400 to a wrong key.
    const tested = (error instanceof CompanyAnswerError || error instanceof BrokenKeyError) && key !== null ? await testCompanyKey(route.workspace, provider, key) : null;
    if (tested?.test === "refused") throw a4Fail(422, "A4_KEY_REFUSED", tested.reason);
    throw unavailable(noWayOut(error) ?? `AMC could not read the list of models from ${name}. Try again in a few minutes, or type the name of the model.`);
  }
  if (listed === null) throw unavailable(`AMC has no list of models for ${name}. Type the name of the model as ${name} writes it.`);
  if (listed.models.length === 0) throw unavailable(`${name} lists no model that can chat. ${isLocal(provider) ? "Load one there" : `Check your ${name} account`}, or type the name of the model.`);
  // What the model can do is the company's word; whether AMC can send it pictures is AMC's.
  const sendsPictures = nativeTaskInputCapabilities(provider).maxImages > 0;
  return { ...listed, models: listed.models.map((model) => ({ ...model, pictures: sendsPictures ? model.pictures : false })) };
}

export async function localModels(route: A4Route): Promise<void> {
  assertQuery(route.params, []);
  const { body: { provider } } = await readJson(route, localBody);
  localPerson(route);
  const { models } = await modelsOf(route, provider, null);
  localPerson(route);
  apiSuccess(route.res, { provider, models: models.map(({ id }) => id).slice(0, 256) });
}
