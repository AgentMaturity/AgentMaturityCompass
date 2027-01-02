/** `amc models address`: where this workspace sends the questions for an AI company (src/llm/workspaceAis.ts). The page Connections changes the same signed file. */
import { changeKept, keptView } from "../settings/keptSettings.js";
import { resetAis } from "../settings/kept/ais.js";
import { SettingsError } from "../settings/settingsStore.js";
import { addressLine, AIS_FILE, checkedAddress, checkedKeyName, keyOptional, ownAddresses, ownPlace } from "../llm/workspaceAis.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { VAULT_LOCKED_MESSAGE } from "../vault/vaultLockedError.js";
import { aiName, mainAi } from "../you/aboutYouCompanies.js";

export interface AddressOptions { readonly key?: string; readonly remove?: boolean; readonly reset?: boolean; readonly test?: boolean; readonly yes?: boolean }
const SETTING = "ai.addresses";
const isLocal = (provider: string): boolean => STUDIO_LOCAL_PROVIDERS.some(id => id === provider);

/** Signs one line of a setting of `.amc/ais.yaml`: the owner said yes in the command. */
export async function changeAis(workspace: string, setting: "ai.addresses" | "ai.agent-keys", key: string, line: string | null): Promise<void> {
  const { files, settings } = keptView(workspace), now = settings.find(({ id }) => id === setting)!.value as Readonly<Record<string, string>>;
  const lines = Object.fromEntries([...Object.entries(now).filter(([id]) => id !== key), ...(line === null ? [] : [[key, line]])]);
  try {
    await changeKept({ workspace, ownerId: null, checkOwner: () => undefined, values: { [setting]: lines }, seen: files.find(({ file }) => file === AIS_FILE)!.seen, confirmed: true });
  } catch (error) {
    if (error instanceof SettingsError && error.code === "VAULT_LOCKED") throw new Error(VAULT_LOCKED_MESSAGE, { cause: error });
    throw error;
  }
}

function list(workspace: string): string[] {
  const own = ownAddresses(workspace);
  return own.length === 0 ? ["Every question goes to the usual address of its AI company.", "Name an address of your firm: amc models address anthropic https://ai.example.org --key FIRM_AI_API_KEY"]
    : [...own.map(({ provider, address, keyName }) => `${aiName(provider)}  ${address}  ${keyName === null ? "without a key" : `with the key ${keyName}`}`),
      "Every other question goes to the usual address of its AI company."];
}

async function test(workspace: string, provider: string): Promise<string[]> {
  const [{ placedKey }, { testCompanyKey }, { openStoreForPerson }, { credentialRef }, { AI_COMPANIES }] = await Promise.all([import("../llm/companyRequest.js"),
    import("../llm/companyKeys.js"), import("../cli-credentials-commands.js"), import("../credentials/credentialRef.js"), import("../llm/aiCompanies.js")]);
  const company = AI_COMPANIES.find(({ id }) => id === provider), own = ownPlace(workspace, provider);
  if (company === undefined) throw new Error(`${aiName(provider)} runs on this computer and needs no test. Ask for its models: amc models list --provider ${provider}`);
  const store = await openStoreForPerson({});
  try {
    const key = placedKey(workspace, provider, name => store.resolve(credentialRef(name)));
    if (key === null) throw new Error(own === null ? `No key for ${company.name} is saved.` : `The key ${own.keyName} is not saved yet. Save it: amc credentials set ${own.keyName}`);
    return [(await testCompanyKey(workspace, company.id, key)).reason];
  } finally { await store.close(); }
}

/** FIRM_AI_API_KEY, or one with the name of the company when another address has that key already. */
const freeKeyName = (workspace: string, provider: string, address: string): string =>
  ownAddresses(workspace).some(one => one.keyName === "FIRM_AI_API_KEY" && one.address !== address) ? `FIRM_AI_${provider.toUpperCase()}_API_KEY` : "FIRM_AI_API_KEY";

/** @param written the company as a person writes it. `companyId` finds it. */
export async function addressAction(workspace: string, written: string | undefined, typed: string | undefined, options: AddressOptions, companyId: (written: string) => string): Promise<string[]> {
  if (options.reset) {
    if (written !== undefined) throw new Error("--reset starts the whole file again. Leave the company out, or use --remove for one company.");
    if (!options.yes) throw new Error("Every question then goes to the usual address of its AI company again, and no other address counts. To do it, add --yes.");
    await resetAis(workspace);
    return ["Every question goes to the usual address of its AI company again."];
  }
  if (written === undefined) {
    if (options.key !== undefined || options.remove || options.test) throw new Error("Name the company too, for example: amc models address anthropic --test");
    return list(workspace);
  }
  const provider = mainAi(companyId(written)), name = aiName(provider), own = ownPlace(workspace, provider);
  if (options.test) return test(workspace, provider);
  if (options.remove) {
    if (own === null) return [`Questions for ${name} go to the usual address already.`];
    if (!options.yes) throw new Error(`Questions for ${name} then go to the usual address again, with the usual key. To do it, add --yes.`);
    await changeAis(workspace, SETTING, provider, null);
    return [`Questions for ${name} go to the usual address again.${own.keyName === null ? "" : ` AMC keeps the key ${own.keyName} if you saved it. Take it out: amc credentials unset ${own.keyName}`}`];
  }
  if (typed === undefined) return [own === null ? `Questions for ${name} go to the usual address.` : `Questions for ${name} go to ${own.baseUrl}${own.keyName === null ? ", without a key" : `, with the key ${own.keyName}`}.`];
  const address = checkedAddress(provider, typed);
  if (options.key === undefined && !keyOptional(provider, address)) throw new Error(`Name the key for this address too: --key ${freeKeyName(workspace, provider, address)}`);
  const keyName = options.key === undefined ? null : checkedKeyName(options.key);
  if (!options.yes) throw new Error(`Questions for ${name} then go to ${address}, for everybody in this workspace. Whoever runs that address can read them. To do it, add --yes.`);
  await changeAis(workspace, SETTING, provider, addressLine(address, keyName));
  return [`Questions for ${name} go to ${address} now.`,
    ...(keyName === null ? [] : [`Save its key, if it is not saved yet: amc credentials set ${keyName}`]), isLocal(provider) ? `See its AIs: amc models list --provider ${provider}` : `Then test it: amc models address ${provider} --test`];
}
