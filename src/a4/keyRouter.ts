/**
 * Connecting an AI company with a key, from the page. A key goes in and never comes out: no answer, error, log or record
 * holds it, and the parsed request is wiped as soon as it is read. Only the owner, signed in directly on this computer,
 * gets here. The store is the one `amc credentials set` writes and every chat reads.
 */
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { CredentialsError, ShadowedWriteError } from "../credentials/credentialsErrors.js";
import { CredentialVaultLockedError } from "../credentials/credentialsVault.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { beginOpenRouterSignIn, KEY_DAYS, KEY_LIMITS_USD, openRouterSignIn } from "../identity/openRouterSignIn.js";
import { AI_COMPANIES, AI_COMPANY_IDS, aiCompany, companyKeyName, type AiCompanyId } from "../llm/aiCompanies.js";
import { assertKeyCanBeKept, CompanyKeyRefused, keepCompanyKey, notAllowed, testCompanyKey } from "../llm/companyKeys.js";
import { companyListFor } from "../llm/companyModels.js";
import { STUDIO_LOCAL_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { modelsOf } from "./modelChoices.js";
import { localOwner, ownerScope } from "./trialRouter.js";

const provider = z.enum(AI_COMPANY_IDS);
const isCompany = (id: string): id is AiCompanyId => provider.safeParse(id).success;
const keyBody = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("save"), provider, key: z.string().max(16_384) }),
  z.strictObject({ action: z.literal("test"), provider }),
  z.strictObject({ action: z.literal("models"), provider: z.enum([...AI_COMPANY_IDS, ...STUDIO_LOCAL_PROVIDERS]) }),
  z.strictObject({ action: z.literal("remove"), provider, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal("begin"), provider: z.literal("openrouter"), limitUsd: z.literal(KEY_LIMITS_USD).default(10), days: z.literal(KEY_DAYS).default(90) })
]);

function wipeKey(input: unknown): void {
  if (input !== null && typeof input === "object" && Object.hasOwn(input, "key")) (input as { key: unknown }).key = "";
}

/** What keeps AMC from using a key or the store, in plain words with what to do. Every other error stays as it is. */
function inWords(error: unknown): unknown {
  if (error instanceof CredentialVaultLockedError) return a4Fail(423, "A4_KEY_STORE_LOCKED", error.words);
  if (error instanceof ShadowedWriteError) return a4Fail(409, "A4_KEY_FROM_ENVIRONMENT", `This key comes from the environment variable ${error.ref}, which AMC was started with. `
    + "It is used first and cannot be changed here. To change it, set or remove that variable where AMC is started, then start AMC again.");
  if (error instanceof CompanyKeyRefused) return a4Fail(error.status, error.code, error.message);
  return error instanceof CredentialsError ? a4Fail(409, "A4_KEY_STORE_UNUSABLE", error.message) : error;
}

async function withStore<T>(route: A4Route, work: (store: LocalCredentialsService) => T | Promise<T>): Promise<T> {
  const store = localOwner(route).native.service.openKeyStore();
  try { return await work(store); } finally { await store.close(); }
}

/** Every company and whether its key is saved; `saved` is null where a locked store hides the answer. It also ends a sign-in with OpenRouter. */
async function status(route: A4Route) {
  const signIn = await openRouterSignIn(ownerScope(route), (key) => save(route, "openrouter", key));
  const { closed, keys } = await localOwner(route).native.service.describeKeys();
  return { ...(closed === null ? { store: "open" } : { store: "locked", reason: closed.words }), companies: AI_COMPANIES.map((company) => {
    const { ref, configured, source } = keys.find((key) => key.id === company.id)!;
    return { ...company, saved: configured, from: source, ...(source === "env" ? { variable: ref } : {}), canList: companyListFor(company.id) !== null,
      // "connected" goes with its key: not after the person removed it.
      ...(company.id === "openrouter" && signIn !== null && (signIn.state !== "connected" || configured === true) ? { signIn } : {}) };
  }) };
}

const save = (route: A4Route, id: AiCompanyId, key: string) => withStore(route, async (store) => ({ saved: true,
  ...await keepCompanyKey(store, route.workspace, id, key, () => { localOwner(route); }) }));

const savedKey = (route: A4Route, id: AiCompanyId) => withStore(route, (store) => {
  const key = store.resolve(credentialRef(companyKeyName(id)));
  if (key === null) throw a4Fail(409, "A4_KEY_MISSING", `No key from ${aiCompany(id).name} is saved yet. Paste one first.`);
  return key;
});

const remove = (route: A4Route, id: AiCompanyId) => withStore(route, async (store) => {
  await store.unset(credentialRef(companyKeyName(id)));
  return { saved: false };
});

async function begin(route: A4Route, wish: Parameters<typeof beginOpenRouterSignIn>[1]) {
  const scope = ownerScope(route);
  await withStore(route, (store) => { assertKeyCanBeKept(store, "openrouter"); }); // said before the person goes to OpenRouter's page
  return beginOpenRouterSignIn(scope, wish).catch((error: unknown) => {
    const rule = notAllowed(error, aiCompany("openrouter").name);
    throw rule === null ? error : a4Fail(403, rule.code, rule.words);
  });
}

async function answer(route: A4Route, body: z.output<typeof keyBody>): Promise<unknown> {
  switch (body.action) {
    case "status": return status(route);
    case "save": return save(route, body.provider, body.key);
    case "test": return testCompanyKey(route.workspace, body.provider, await savedKey(route, body.provider));
    case "models": return modelsOf(route, body.provider, isCompany(body.provider) ? await savedKey(route, body.provider) : null);
    case "remove": return remove(route, body.provider);
    case "begin": return begin(route, body);
  }
}

export async function handleKeys(route: A4Route): Promise<void> {
  localOwner(route);
  assertQuery(route.params, []);
  const { body } = await readJson(route, keyBody, wipeKey);
  const result = await answer(route, body).catch((error: unknown) => { throw inWords(error); });
  localOwner(route);
  apiSuccess(route.res, result);
}
