import { beforeEach, expect, test, vi } from "vitest";
import { handlePicture } from "../../src/a4/pictureRouter.js";
import { handleKeys } from "../../src/a4/keyRouter.js";
import type { A4Route } from "../../src/a4/a4Router.js";
import { AI_COMPANIES } from "../../src/llm/aiCompanies.js";

const f = vi.hoisted(() => {
  const store = { close: vi.fn(), resolve: vi.fn(), stored: vi.fn(), modify: vi.fn(), unset: vi.fn() };
  const native = { service: { openKeyStore: () => store, describeKeys: vi.fn() }, principalId: "me", admissionActor: { thisComputer: false }, nativeCsrfToken: "session" };
  return { store, native, who: () => ({ native, principal: { key: "me" } }), proxy: vi.fn(), picture: vi.fn(), answer: vi.fn(), begin: vi.fn(), stopped: vi.fn() };
});
vi.mock("../../src/api/apiHelpers.js", () => ({ apiSuccess: f.answer }));
vi.mock("../../src/a4/trialRouter.js", () => ({ localPerson: f.who, localChatPerson: f.who, ownerScope: () => ({}), keepConnection: (r: unknown) => r }));
vi.mock("../../src/a4/a4Store.js", () => ({ A4StoreError: class extends Error {} }));
vi.mock("../../src/a4/a4Router.js", async () => {
  const { A4StoreError } = await import("../../src/a4/a4Store.js");
  return { a4Fail: (status: number, code: string, message: string) => Object.assign(Object.create(A4StoreError.prototype), { status, code, message }),
    assertQuery: vi.fn(), readJson: ({ input }: { input: object }, schema: { parse: (v: unknown) => unknown }, wipe?: (v: unknown) => void) => {
      const body = schema.parse(input); wipe?.(input); return { body };
    } };
});
vi.mock("../../src/studio/firmProxy.js", () => ({ studioProxyProblem: f.proxy }));
vi.mock("../../src/credentials/credentialsVault.js", () => ({ CredentialVaultLockedError: class extends Error {}, keyStoreWords: () => "Unavailable" }));
vi.mock("../../src/llm/companyPictures.js", () => ({ pictureWish: { parse: (v: unknown) => v }, PictureRefused: class extends Error {}, assertPicturesGoTo: vi.fn(), makePicture: f.picture }));
vi.mock("../../src/llm/workspaceAis.js", () => ({ AgentKeyRefused: class extends Error {}, AisRefused: class extends Error {}, ownAddresses: () => [], ownPlace: () => null,
  agentKeyName: (_w: string, _id: string, agent: string) => agent ? "TEAM_API_KEY" : null, agentKeys: () => [{ agentId: "desk", provider: "openai", keyName: "TEAM_API_KEY" }], proposedAgentKey: () => "TEAM_API_KEY" }));
vi.mock("../../src/llm/companyRequest.js", () => ({ placedKey: (_w: string, _id: string, get: (k: string) => string) => get("OPENAI_API_KEY") }));
vi.mock("../../src/llm/companyModels.js", () => ({ companyListFor: () => null }));
vi.mock("../../src/llm/companyBalance.js", () => ({ companyLeft: () => ({ left: 5 }) }));
vi.mock("../../src/llm/companyKeys.js", () => ({
  CompanyKeyRefused: class extends Error {}, keyPlaceFor: () => ({ keyName: "OPENAI_API_KEY" }), assertKeyCanBeKept: vi.fn(), assertMayReplace: vi.fn(),
  keepCompanyKey: async (_s: unknown, _w: string, _id: string, key: string, save: (v: string) => Promise<void>) => { await save(key); return { tested: true }; },
  keepAgentKey: async (_s: unknown, _w: string, _id: string, name: string, key: string, _yes: boolean, save: (v: string, k: string) => Promise<void>) => {
    await save(key, name); return { name };
  }
}));
vi.mock("../../src/studio/nativeWeb.js", async importOriginal => ({ ...await importOriginal<typeof import("../../src/studio/nativeWeb.js")>(), throughService: () => ({ available: false, message: "Closed" }), searchOption: () => ({ available: false, message: "Closed" }), webRefusal: f.stopped }));
vi.mock("../../src/tools/webSearchService.js", () => ({ searchState: () => ({ address: "", problem: "" }) }));
vi.mock("../../src/identity/openRouterSignIn.js", () => ({ KEY_DAYS: [90], KEY_LIMITS_USD: [10], openRouterSignIn: () => null, beginOpenRouterSignIn: f.begin }));
vi.mock("../../src/a4/modelChoices.js", () => ({ modelsOf: () => ["local"] }));

const route = (input: object) => ({ workspace: "w", input }) as unknown as A4Route;
const keys = async (input: object) => { await handleKeys(route(input)); return f.answer.mock.calls.at(-1)?.[1]; };
beforeEach(() => {
  vi.clearAllMocks();
  f.native.admissionActor.thisComputer = false;
  f.proxy.mockReturnValue(null);
  f.store.resolve.mockReturnValue(null);
  f.store.stored.mockReturnValue(null);
  f.store.modify.mockImplementation(async (ref, update) => (await update(f.store.stored(ref))).result);
});

test("picture requests require the agent's own key and check the proxy before contacting the provider", async () => {
  const request = route({ agentId: "desk" });
  f.proxy.mockReturnValueOnce("No proxy");
  await expect(handlePicture(request)).rejects.toMatchObject({ code: "PROXY_UNUSABLE" });
  await expect(handlePicture(request)).rejects.toMatchObject({ code: "A4_KEY_MISSING", message: expect.stringContaining("TEAM_API_KEY") });
  expect(f.picture).not.toHaveBeenCalled();
  f.store.resolve.mockReturnValue("fixture");
  f.picture.mockImplementationOnce(async () => {
    await expect(handlePicture(request)).rejects.toMatchObject({ code: "PICTURE_BUSY" });
    return { made: true };
  });
  await handlePicture(request);
  expect(f.answer.mock.calls.at(-1)?.[1]).toEqual({ made: true });
  expect(f.store.close).toHaveBeenCalledTimes(2);
});

test("key status distinguishes a missing agent key from the company's key and reports a blocked search", async () => {
  f.native.service.describeKeys.mockImplementation(async (agent?: string) => ({ closed: null, keys: AI_COMPANIES.map(({ id }) => ({ id, configured: !agent, source: "store" })) }));
  const status = await keys({ action: "status", agent: "desk" });
  expect(status.companies).toContainEqual(expect.objectContaining({ id: "openai", saved: true, agentKey: { name: "TEAM_API_KEY", saved: false } }));
  expect(status.search.problem).toBe("Closed");
  f.stopped.mockReturnValue("No search");
  expect(await keys({ action: "search-test" })).toEqual({ ok: false, words: "No search" });
  f.begin.mockResolvedValue({ state: "started" });
  expect(await keys({ action: "begin", provider: "openrouter" })).toEqual({ state: "started" });
});

test("a locked store still identifies environment keys and keeps the variable name separate from the key", async () => {
  f.native.service.describeKeys.mockResolvedValueOnce({
    closed: { words: "Unlock first" },
    keys: AI_COMPANIES.map(({ id }) => id === "openai"
      ? { id, configured: true, source: "env", ref: "OPENAI_API_KEY" }
      : { id, configured: null, source: "store" })
  });
  const status = await keys({ action: "status" });
  expect(status).toMatchObject({ store: "locked", reason: "Unlock first" });
  expect(status.companies).toContainEqual(expect.objectContaining({ id: "openai", variable: "OPENAI_API_KEY", from: "env" }));
  expect(status.companies[0]).not.toHaveProperty("agentKeyName");
});

test("a computer session can replace only its own key and an owner can remove the key", async () => {
  const provider = "openai", save = { action: "save", provider, confirmed: true };
  f.native.admissionActor.thisComputer = true;
  expect(await keys({ ...save, key: "first" })).toMatchObject({ saved: true });
  f.store.stored.mockReturnValue("first");
  expect(await keys({ ...save, key: "second" })).toMatchObject({ saved: true });
  f.store.stored.mockReturnValue("changed elsewhere");
  await expect(keys({ ...save, key: "third" })).rejects.toMatchObject({ code: "ACCOUNT_NEEDED" });
  const remove = { action: "remove", provider, confirmed: true };
  await expect(keys(remove)).rejects.toMatchObject({ code: "ACCOUNT_NEEDED" });
  expect(f.store.unset).not.toHaveBeenCalled();
  f.native.admissionActor.thisComputer = false;
  expect(await keys(remove)).toEqual({ saved: false });
  expect(f.store.unset).toHaveBeenCalledOnce();
  expect(f.store.resolve).not.toHaveBeenCalled();
});

test("model and balance requests require a saved company key and close the store on refusal", async () => {
  const provider = "openai";
  await expect(keys({ action: "models", provider })).rejects.toMatchObject({ code: "A4_KEY_MISSING" });
  f.store.resolve.mockReturnValue("fixture");
  expect(await keys({ action: "models", provider })).toEqual(["local"]);
  expect(await keys({ action: "left", provider })).toEqual({ left: 5 });
  expect(f.store.close).toHaveBeenCalledTimes(3);
});

test("saving clears submitted key text, checks replacement and keeps agent changes for owners", async () => {
  const input = { action: "save", provider: "openai", key: "fixture" };
  expect(await keys(input)).toMatchObject({ saved: true });
  expect(input.key).toBe("");
  f.store.stored.mockReturnValueOnce("saved");
  await expect(keys({ ...input, key: "other" })).rejects.toMatchObject({ code: "A4_KEY_REPLACE" });
  const agent = { action: "agent-key", provider: "openai", keyName: "TEAM_API_KEY", key: "fixture" };
  expect(await keys({ ...agent })).toEqual({ name: agent.keyName });
  f.native.admissionActor.thisComputer = true;
  await expect(keys(agent)).rejects.toMatchObject({ code: "ACCOUNT_NEEDED" });
  expect(f.store.modify).toHaveBeenCalledTimes(2);
});
