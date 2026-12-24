/**
 * Every AI that this computer can use: the models of each company whose key AMC has, and of the model servers that run
 * here. It asks when a person opens the list and keeps nothing. A company without a key is not asked.
 */
import { modelsOf, type KnownModel, type LocalServer } from "../a4/modelChoices.js";
import { credentialRef } from "../credentials/credentialRef.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { toErrorMessage } from "../utils/errors.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { AI_COMPANIES, companyKeyName, type AiCompanyId } from "./aiCompanies.js";
import { assertRulesHere } from "./companyKeys.js";
import { STUDIO_LOCAL_PROVIDERS } from "./studioProviders.js";

export interface MyAis {
  readonly provider: AiCompanyId | LocalServer;
  /** The company, or the program on this computer. */
  readonly name: string;
  readonly local: boolean;
  readonly models: readonly KnownModel[];
  /** False when there are more models than AMC read. */
  readonly complete: boolean;
  /** Why there is no list, in words for a person; null when there is one. */
  readonly problem: string | null;
  /** A program that does not run now. That is no fault: most people have one of the four, or none. */
  readonly silent: boolean;
}

export interface MyAisQuestion {
  readonly workspace: string;
  readonly credentials: Pick<CredentialsService, "resolve">;
  /** Only this company or program. Then a missing key and a program that does not run are named too. */
  readonly only?: AiCompanyId | LocalServer | undefined;
}

export async function myAis({ workspace, credentials, only }: MyAisQuestion): Promise<readonly MyAis[]> {
  assertRulesHere(workspace, "any AI company");
  const wanted = <T extends { readonly provider: string }>(one: T) => only === undefined || one.provider === only;
  const companies = AI_COMPANIES.map(({ id, name }) => ({ provider: id, name, local: false, key: null as string | null })).filter(wanted)
    .map((one) => ({ ...one, key: credentials.resolve(credentialRef(companyKeyName(one.provider))) }));
  const programs = STUDIO_LOCAL_PROVIDERS.map((id) => ({ provider: id, name: aiName(id), local: true, key: null })).filter(wanted);
  const answers = await Promise.all([...companies, ...programs].map(async ({ key, ...one }): Promise<MyAis | null> => {
    const nothing = { ...one, models: [], complete: true, silent: false };
    if (!one.local && key === null) {
      return only === undefined ? null
        : { ...nothing, problem: `AMC has no key from ${one.name} yet. Add one: amc credentials set ${companyKeyName(one.provider as AiCompanyId)}` };
    }
    try {
      const { models, complete } = await modelsOf({ workspace }, one.provider, key);
      return { ...nothing, models, complete, problem: null };
    } catch (error) {
      return { ...nothing, problem: toErrorMessage(error).replace(/^[A-Z0-9_]+: /, ""), silent: one.local && error instanceof Error && error.cause !== undefined };
    }
  }));
  return answers.filter((one) => one !== null);
}
