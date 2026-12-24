/** The AIs that this computer can use now: each company whose key AMC has, and the programs that run here. Asked only when a person opens the list. */
import { modelsOf } from "../../a4/modelChoices.js";
import { openStore } from "../../cli-credentials-commands.js";
import { credentialRef } from "../../credentials/credentialRef.js";
import { AI_COMPANIES, companyKeyName } from "../../llm/aiCompanies.js";
import { STUDIO_LOCAL_PROVIDERS } from "../../llm/studioProviders.js";
import { toErrorMessage } from "../../utils/errors.js";

export interface AiChoice { readonly provider: string; readonly model: string }

/** `problems`: why a company with a key gave no list. A program that does not run here is no problem. */
export async function aiList(workspace: string, credentialsHome?: string): Promise<{ readonly ais: readonly AiChoice[]; readonly problems: readonly string[] }> {
  const store = openStore(credentialsHome === undefined ? {} : { home: credentialsHome });
  try {
    const companies = AI_COMPANIES.map(({ id }) => ({ id, key: store.resolve(credentialRef(companyKeyName(id))) })).filter(one => one.key !== null);
    const lists = await Promise.all([...companies, ...STUDIO_LOCAL_PROVIDERS.map(id => ({ id, key: null }))].map(async ({ id, key }) => {
      try { return { ais: (await modelsOf({ workspace } as Parameters<typeof modelsOf>[0], id, key)).models.map(model => ({ provider: id, model: model.id })), problems: [] }; }
      catch (error) { return { ais: [], problems: key === null ? [] : [toErrorMessage(error)] }; }
    }));
    return { ais: lists.flatMap(one => one.ais), problems: lists.flatMap(one => one.problems) };
  } finally { await store.close(); }
}
