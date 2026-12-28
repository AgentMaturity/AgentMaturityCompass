/**
 * Connecting an AI company with a key, from the page. A key goes in and never comes out: no answer, error, log or record
 * holds it, and the parsed request is wiped as soon as it is read. Only a local owner or the first person on this computer
 * may see or change what is saved. Whoever may chat here may also read which AIs a saved key or a program on this computer
 * offers. The store is the one `amc credentials set` writes and every chat reads.
 */
import { sha256Hex } from "../utils/hash.js";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { ShadowedWriteError } from "../credentials/credentialsErrors.js";
import { CredentialVaultLockedError, keyStoreWords } from "../credentials/credentialsVault.js";
import { KeyProgramError, warmKey } from "../credentials/keyProgram.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { beginOpenRouterSignIn, KEY_DAYS, KEY_LIMITS_USD, openRouterSignIn } from "../identity/openRouterSignIn.js";
import { AI_COMPANIES, AI_COMPANY_IDS, aiCompany, companyKeyName, type AiCompanyId } from "../llm/aiCompanies.js";
import { companyLeft } from "../llm/companyBalance.js";
import { placedKey } from "../llm/companyRequest.js";
import { agentKeyName, agentKeys, AisRefused, hostOf, ownAddresses, ownPlace, proposedAgentKey } from "../llm/workspaceAis.js";
import { assertKeyCanBeKept, assertMayReplace, CompanyKeyRefused, keepAgentKey, keepCompanyKey, keyPlaceFor, notAllowed, testCompanyKey } from "../llm/companyKeys.js";
import { companyListFor } from "../llm/companyModels.js";
import { searchOption, webRefusal } from "../studio/nativeWeb.js";
import { searchState, testSearch, type SearchState } from "../tools/webSearchService.js";
import { studioProxyProblem } from "../studio/firmProxy.js";
import { STUDIO_LOCAL_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { A4StoreError } from "./a4Store.js";
import { modelsOf, programsHere } from "./modelChoices.js";
import { keepConnection, localChatPerson, localPerson, ownerScope } from "./trialRouter.js";

const provider = z.enum(AI_COMPANY_IDS);
const isCompany = (id: string): id is AiCompanyId => provider.safeParse(id).success;
const agent = z.string().regex(/^[a-z0-9_-]{1,128}$/);
const keyBody = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), /** The keys of this agent stand beside the usual ones then. */ agent: agent.optional() }),
  /** A key for one agent alone. Without `key`, the one that is saved under this name is tested. The page signs the line that comes back. */
  z.strictObject({ action: z.literal("agent-key"), provider, keyName: z.string().max(64), key: z.string().max(16_384).optional(), confirmed: z.literal(true).optional() }),
  z.strictObject({ action: z.literal("save"), provider, key: z.string().max(16_384), confirmed: z.literal(true).optional(),
    /** The address of this workspace that the person read on the page, for a key that goes there. */
    address: z.string().max(300).optional() }),
  z.strictObject({ action: z.literal("test"), provider }),
  /** One search with the search service of this workspace (src/tools/webSearchService.ts). */
  z.strictObject({ action: z.literal("search-test") }),
  z.strictObject({ action: z.literal("left"), provider }),
  z.strictObject({ action: z.literal("models"), provider: z.enum([...AI_COMPANY_IDS, ...STUDIO_LOCAL_PROVIDERS]) }),
  /** What runs on this computer. One question for all, because most of them do not run. */
  z.strictObject({ action: z.literal("programs") }),
  z.strictObject({ action: z.literal("remove"), provider, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal("begin"), provider: z.literal("openrouter"), confirmed: z.literal(true).optional(), limitUsd: z.literal(KEY_LIMITS_USD).default(10), days: z.literal(KEY_DAYS).default(90) })
]);

function wipeKey(input: unknown): void {
  if (input !== null && typeof input === "object" && Object.hasOwn(input, "key")) (input as { key: unknown }).key = "";
}

/** What keeps AMC from using a key or the store, in plain words with what to do. An answer of this route stays as it is. */
function inWords(error: unknown): A4StoreError {
  if (error instanceof A4StoreError) return error;
  if (error instanceof ShadowedWriteError) return a4Fail(409, "A4_KEY_FROM_ENVIRONMENT", `This key comes from the environment variable ${error.ref}, which AMC was started with. `
    + "It is used first and cannot be changed here. To change it, set or remove that variable where AMC is started, then start AMC again.");
  if (error instanceof CompanyKeyRefused) return a4Fail(error.status, error.code, error.message);
  if (error instanceof KeyProgramError) return a4Fail(409, "A4_KEY_PROGRAM", error.message);
  if (error instanceof AisRefused) return a4Fail(422, "A4_KEY_NAME", error.message);
  return error instanceof CredentialVaultLockedError ? a4Fail(423, "A4_KEY_STORE_LOCKED", error.words) : a4Fail(409, "A4_KEY_STORE_UNUSABLE", keyStoreWords(error));
}

async function withStore<T>(route: A4Route, work: (store: LocalCredentialsService) => T | Promise<T>, person = localPerson): Promise<T> {
  const { service } = person(route).native;
  try {
    const store = service.openKeyStore();
    try { return await work(store); } finally { await store.close(); }
  } catch (error) { throw inWords(error); }
}

/** Every company and whether its key is saved; `saved` is null where a store that does not open hides the answer. It also ends a sign-in with OpenRouter. */
async function status(route: A4Route, agentId?: string) {
  const signIn = await openRouterSignIn(ownerScope(route, localPerson(route)), (key, confirmed) => save(route, "openrouter", key, confirmed));
  const { closed, keys } = await localPerson(route).native.service.describeKeys();
  let own: ReturnType<typeof ownAddresses> = [], mine: ReturnType<typeof agentKeys> = [];
  try { own = ownAddresses(route.workspace); mine = agentKeys(route.workspace).filter(one => one.agentId === agentId); } catch { /* `closed` says it */ }
  const ofAgent = mine.length === 0 ? [] : (await localPerson(route).native.service.describeKeys(agentId)).keys;
  return { ...(closed === null ? { store: "open" } : { store: "locked", reason: closed.words }), search: searchHere(route.workspace, (id) => keys.find((key) => key.id === id)?.configured !== false), companies: AI_COMPANIES.map((company) => {
    const at = own.find(({ provider: id }) => id === company.id), { ref, configured, source, asks } = keys.find((key) => key.id === company.id)!;
    const alone = mine.find(one => one.provider === company.id), now = ofAgent.find(key => key.id === company.id);
    return { ...company, saved: configured, ...(asks === undefined ? {} : { asks }), ...(alone === undefined ? {} : { agentKey: { name: alone.keyName, saved: now?.configured ?? null, ...(now?.problem === undefined ? {} : { problem: now.problem }) } }), ...(agentId === undefined ? {} : { agentKeyName: proposedAgentKey(company.id, agentId, at !== undefined) }), from: source, ...(source === "env" ? { variable: ref } : {}), canList: companyListFor(company.id) !== null,
      ...(at === undefined ? {} : { address: at.address, host: at.host, keyName: at.keyName, tellsLeft: false }),
      // "connected" goes with its key: not after the person removed it.
      ...(company.id === "openrouter" && signIn !== null && (signIn.state !== "connected" || configured === true) ? { signIn } : {}) };
  }) };
}

// One entry per company per running Studio. A later terminal write also ends this permission.
const savedHere = new WeakMap<object, Map<AiCompanyId, string>>();
function change(route: A4Route, id: AiCompanyId, current: string | null, confirmed: boolean, removing = false, what = `A key from ${aiCompany(id).name}`) {
  const { native } = localPerson(route);
  const marked = native.admissionActor?.thisComputer;
  const saved = savedHere.get(native.service) ?? new Map<AiCompanyId, string>();
  savedHere.set(native.service, saved);
  const stamp = (key: string) => sha256Hex(JSON.stringify([native.nativeCsrfToken, key]));
  if (marked && (!native.nativeCsrfToken || (current !== null && saved.get(id) !== stamp(current)) || (removing && current === null)))
    throw a4Fail(403, "ACCOUNT_NEEDED", `${what} is saved already. To replace it, make an account.`);
  if (current !== null && !confirmed) throw a4Fail(409, "A4_KEY_REPLACE", `${what} is saved. Replace it?`);
  return (value: string | null) => { if (marked && value !== null) saved.set(id, stamp(value)); else saved.delete(id); };
}

const save = (route: A4Route, id: AiCompanyId, key: string, confirmed = false, address?: string) => withStore(route, async store => {
  const { keyName: name } = keyPlaceFor(route.workspace, id, address), ref = credentialRef(name), what = address === undefined ? undefined : `The key ${name}`;
  assertKeyCanBeKept(store, id, name);
  change(route, id, store.stored(ref), confirmed, false, what);
  const tested = await keepCompanyKey(store, route.workspace, id, key, async value => {
    const remember = await store.modify(ref, async current => ({ value, result: change(route, id, current, confirmed, false, what) }));
    remember(value);
  }, address);
  return { saved: true, ...tested };
});

const agentKey = (route: A4Route, { provider: id, keyName, key, confirmed }: Extract<z.output<typeof keyBody>, { action: "agent-key" }>) => withStore(route, store => {
  // The test of the key takes seconds, so the person and the key that is saved are looked up again right before AMC writes.
  const owner = (): void => {
    if (localPerson(route).native.admissionActor?.thisComputer) throw a4Fail(403, "ACCOUNT_NEEDED", "Only an owner gives an agent a key of its own. Make an account first.");
  };
  owner();
  return keepAgentKey(store, route.workspace, id, keyName, key ?? null, confirmed === true, (value, ref) => store.modify(ref, async current => {
    owner();
    assertMayReplace(keyName, current, confirmed === true);
    return { value, result: undefined };
  }));
});

/** Who searches in this workspace, and what keeps agents from it now. `words`: who gets the words, who says yes and what it costs. */
function searchHere(workspace: string, saved: Parameters<typeof searchOption>[2]): SearchState & { readonly words: string } {
  const { problem, ...state } = searchState(workspace), chat = problem === "" ? searchOption(workspace, "default", saved) : null;
  return { ...state, problem: chat === null || chat.available ? problem : chat.message, words: chat?.available ? chat.message : "" };
}

/** Its site gets a request from this computer, so only an owner with an account asks for it, as in the settings. */
function searchTest(route: A4Route) {
  const { native } = localPerson(route), agentId = "default";
  if (native.admissionActor?.thisComputer) throw a4Fail(403, "ACCOUNT_NEEDED", "Make an account first.");
  const stopped = webRefusal(route.workspace, agentId);
  return stopped === null ? testSearch(route.workspace, { agentId, person: native.principalId }) : { ok: false, words: stopped };
}

/** `agentId`: the agent whose work asks. Its own key counts then, and never the usual one in its place. */
export const savedKey = (route: A4Route, id: AiCompanyId, person = localPerson, agentId?: string) => withStore(route, (store) => {
  const own = agentKeyName(route.workspace, id, agentId), key = placedKey(route.workspace, id, (name) => store.resolve(credentialRef(own ?? name)));
  if (key === null && own !== null) throw a4Fail(409, "A4_KEY_MISSING", `The key ${own} of the agent ${agentId} is not saved. Save it in the terminal: amc credentials set ${own}`);
  if (key === null) throw a4Fail(409, "A4_KEY_MISSING", `No key from ${aiCompany(id).name} is saved yet. Paste one first.`);
  return key;
}, person);

const remove = (route: A4Route, id: AiCompanyId) => withStore(route, async (store) => {
  const own = ownPlace(route.workspace, id);
  if (own !== null) throw a4Fail(409, "A4_KEY_OTHER_ADDRESS", `Questions for ${aiCompany(id).name} go to ${hostOf(own)} here. Take that address away first. Nothing changed.`);
  const { native } = localPerson(route);
  if (native.admissionActor?.thisComputer) {
    if (!native.service.removeChatKey) throw a4Fail(403, "ACCOUNT_NEEDED", "Make an account first.");
    await native.service.removeChatKey(companyKeyName(id), current => change(route, id, current, true, true)(null));
  } else {
    await store.unset(credentialRef(companyKeyName(id)));
    savedHere.get(native.service)?.delete(id);
  }
  return { saved: false };
});

async function begin(route: A4Route, wish: Parameters<typeof beginOpenRouterSignIn>[1]) {
  const scope = ownerScope(route, localPerson(route));
  await withStore(route, (store) => { assertKeyCanBeKept(store, "openrouter"); change(route, "openrouter", store.stored(credentialRef(companyKeyName("openrouter"))), !!wish.confirmed); }); // said before the person goes to OpenRouter's page
  return beginOpenRouterSignIn(scope, wish).catch((error: unknown) => {
    const rule = notAllowed(error, aiCompany("openrouter").name);
    throw rule === null ? error : a4Fail(403, rule.code, rule.words);
  });
}

async function answer(route: A4Route, body: z.output<typeof keyBody>): Promise<unknown> {
  switch (body.action) {
    case "status": return status(route, body.agent);
    case "agent-key": return agentKey(route, body);
    case "save": return save(route, body.provider, body.key, body.confirmed, body.address);
    case "test": await withStore(route, async store => { const program = store.program(credentialRef(ownPlace(route.workspace, body.provider)?.keyName ?? companyKeyName(body.provider))); if (program !== null) await warmKey(program, route.workspace); }); return testCompanyKey(route.workspace, body.provider, await savedKey(route, body.provider));
    case "search-test": return searchTest(route);
    case "left": return companyLeft(route.workspace, body.provider, await savedKey(route, body.provider));
    case "models": return modelsOf(route, body.provider, isCompany(body.provider) ? await savedKey(route, body.provider, localChatPerson) : null);
    case "programs": return { programs: await programsHere(route) };
    case "remove": return remove(route, body.provider);
    case "begin": return begin(route, body);
  }
}

export async function handleKeys(asked: A4Route): Promise<void> {
  localChatPerson(asked);
  const route = keepConnection(asked); // The session, the role and the emergency stop are looked up again each time.
  assertQuery(route.params, []);
  const { body } = await readJson(route, keyBody, wipeKey);
  const person = body.action === "models" || body.action === "programs" ? localChatPerson : localPerson;
  person(route);
  const unusable = "provider" in body && body.action !== "remove" ? studioProxyProblem(route.workspace, process.env, body.provider) : null;
  if (unusable !== null) throw a4Fail(409, "PROXY_UNUSABLE", unusable);
  const result = await answer(route, body);
  person(route);
  apiSuccess(route.res, result);
}
