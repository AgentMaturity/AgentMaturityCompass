/**
 * Connecting an AI company with a key: `POST /api/v1/a4/connections/keys` through the A4 HTTP entry, against the real
 * encrypted key store and a stand-in for the companies. Every key here is made up in the test and goes nowhere.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleKeyProgramRoute } from "../../src/api/keyProgramRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { openLedger } from "../../src/ledger/ledger.js";
import * as passwordPrograms from "../../src/credentials/keyProgram.js";
import { keepProgram } from "../../src/llm/keyFromProgram.js";
import { setMode } from "../../src/mode/mode.js";
import { taskConnections } from "../../src/studio/nativeTaskConnections.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { pageOwner, PAGE_PASSWORD } from "../helpers/mcpPage.js";
import { callRoute } from "../helpers/routeCall.js";
import { handleA4Route } from "../../src/a4/a4Router.js";
import { addUser } from "../../src/auth/authApi.js";
import { credentialRef } from "../../src/credentials/credentialRef.js";
import { CREDENTIALS_LOCK_NAME } from "../../src/credentials/credentialsVault.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { acquireControlFileLock } from "../../src/lifecycle/controlFileLock.js";
import { AI_COMPANIES, companyKeyName, guessCompany, type AiCompanyId } from "../../src/llm/aiCompanies.js";
import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, a4Workspace as fixture, refusal, serviceFor, type A4Workspace, type Reply, type Who } from "./a4Harness.js";
import { companyStandIn, type CompanyStandIn } from "./companyStandIn.js";

const path = "/api/v1/a4/connections/keys";
let companies: CompanyStandIn;
beforeEach(async () => {
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined); // the developer's own keys stay out
  companies = await companyStandIn();
});
afterEach(async () => { await companies.close(); vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });

// Keep the file on the same temporary computer even if the caller sets AMC_CREDENTIALS_FILE.
function a4Workspace(...args: Parameters<typeof fixture>) {
  const f = fixture(...args);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.AMC_HOME!, ".credentials.yaml"));
  return f;
}
const ask = (f: A4Workspace, body: object, who: Who = f.owner) => a4(f.workspace, who, "POST", path, body, { local: true });
/** Whoever starts a chat in Studio. */
const person = { principalId: "session:LOCAL_USER:x", agentId: "default", demo: false };
/** A made-up key, new in every test, so finding it anywhere means that AMC put it there. */
const madeUp = (starts = "") => `${starts}${randomBytes(24).toString("hex")}`;
const save = (f: A4Workspace, provider: AiCompanyId, key: string) => ask(f, { action: "save", provider, key });
/** What AMC itself reads from the encrypted store on disk, as a chat would. */
async function stored(provider: AiCompanyId): Promise<string | null> {
  const store = new LocalCredentialsService({ watch: false, projectDir: null, workspace: null, includeDotenv: false });
  try { return store.resolve(credentialRef(companyKeyName(provider))); } finally { await store.close(); }
}
/** The sentence for the person; every A4 error text starts with its code, which the page prints small. */
const sentence = (reply: Reply): string => {
  expect(reply.body.error).toMatch(new RegExp(`^${reply.body.code}: `, "u"));
  return reply.body.error!.slice(reply.body.code!.length + 2);
};
const row = async (f: A4Workspace, provider: AiCompanyId) =>
  ((await ask(f, { action: "status" })).body.data!.companies as { id: string }[]).find((entry) => entry.id === provider);

test("status names every AI company, the page that gives out its keys, and that none is saved yet", async () => {
  const f = a4Workspace({ solo: true });
  const { status, body } = await ask(f, { action: "status" });
  expect([status, body.error]).toEqual([200, undefined]);
  expect(body.data).toMatchObject({ store: "open" });
  const rows = body.data!.companies as Record<string, unknown>[];
  expect(rows.map((row) => row.id)).toEqual(["anthropic", "openai", "gemini", "mistral", "deepseek", "xai", "groq", "openrouter", "together", "fireworks"]);
  expect(rows[0]).toEqual({ id: "anthropic", name: "Anthropic", ais: "Claude", keyPage: "https://platform.claude.com/keys/api-keys",
    keyStarts: "sk-ant-", usagePage: "https://platform.claude.com/settings/billing", tellsLeft: false, saved: false, from: null, canList: true });
  for (const row of rows) expect(row.keyPage).toMatch(/^https:\/\/[a-z.]+\//u);
  expect(rows.filter((row) => row.canList === false).map((row) => row.id)).toEqual(["together", "fireworks"]);
  expect(companies.asked).toEqual([]);
});

test("only the owner, signed in directly on this computer, reaches the keys, and no request names an address", async () => {
  const f = a4Workspace();
  const status = { action: "status" };
  expect(refusal(await a4(f.workspace, f.owner, "POST", path, status))).toEqual([403, "A4_LOCAL_OWNER_ONLY"]);
  for (const who of ["demo", "admin"] as const) expect((await ask(f, status, who)).status).toBe(403);
  // Someone who may chat here but is no owner is refused by the list of roles, before the route looks at anything.
  const operator = addUser({ workspace: f.workspace, username: "operator", roles: ["OPERATOR"], password: "p235-operator-password" });
  expect(refusal(await ask(f, status, operator))).toEqual([403, "A4_LOCAL_OWNER_ONLY"]);
  expect((await a4(f.workspace, f.owner, "POST", path, status, { local: true, executionAllowed: false })).status).toBe(403);
  for (const body of [{}, { action: "list" }, { ...status, provider: "anthropic" }, { action: "test", provider: "azure-openai" },
    { action: "test", provider: "anthropic", baseUrl: "https://example.org" }, { action: "remove", provider: "anthropic" }, { action: "begin", provider: "anthropic" }])
    expect((await ask(f, body)).status, JSON.stringify(body)).toBe(400);
  expect((await a4(f.workspace, f.owner, "POST", `${path}?provider=anthropic`, status, { local: true })).status).toBe(400);
  expect(companies.asked).toEqual([]);
});

test("an operator on this computer reads which AIs a saved key offers, and reaches nothing else of the keys", async () => {
  const f = a4Workspace(), key = madeUp("sk-ant-"), provider = "anthropic", models = { action: "models", provider };
  companies.answer = () => ({ body: { data: [{ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", line: "opus", created_at: "2026-10-01T00:00:00Z",
    lifecycle: "active", max_tokens: 64000, capabilities: { image_input: { supported: true } } }], has_more: false } });
  expect((await save(f, provider, key)).status).toBe(200);
  const person = (username: string, role: "OPERATOR" | "APPROVER") => addUser({ workspace: f.workspace, username, roles: [role], password: "p235-" + username + "-password" });
  const operator = person("operator", "OPERATOR"), approver = person("reviewer", "APPROVER"), listed = await ask(f, models, operator);
  expect([listed.status, listed.body.error]).toEqual([200, undefined]);
  expect(listed.body.data).toMatchObject({ models: [{ id: "claude-opus-5-6", name: "Claude Opus 5.6" }], suggested: "claude-opus-5-6" });
  expect(JSON.stringify(listed.body)).not.toContain(key);
  const asked = companies.asked.length;
  for (const body of [{ action: "status" }, { action: "test", provider }, { action: "left", provider }, { action: "save", provider, key: madeUp("sk-ant-"), confirmed: true },
    { action: "remove", provider, confirmed: true }, { action: "begin", provider: "openrouter" }])
    expect(refusal(await ask(f, body, operator)), body.action).toEqual([403, "A4_LOCAL_OWNER_ONLY"]);
  // An approver is stopped by the role rule of the address itself.
  expect(refusal(await ask(f, models, approver))).toEqual([403, "PRINCIPAL_ROLE_INSUFFICIENT"]);
  expect(refusal(await a4(f.workspace, operator, "POST", path, models))).toEqual([403, "A4_LOCAL_OWNER_ONLY"]);
  expect((await a4(f.workspace, operator, "POST", path, models, { local: true, executionAllowed: false })).status).toBe(403);
  expect([companies.asked.length, await stored(provider)]).toEqual([asked, key]);
});

test("a key its company accepts is kept, encrypted, and counts for chats at once", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp("sk-ant-");
  const connected = async () => (await serviceFor(f.workspace).configuration(person))
    .providers.find((entry) => entry.id === "anthropic")!.credential;
  expect(await connected()).toEqual({ ref: "ANTHROPIC_API_KEY", configured: false, source: null });
  companies.answer = () => ({ body: { data: [], has_more: false } });
  const reply = await save(f, "anthropic", `  ${key}\n`);
  expect([reply.status, reply.body.data]).toEqual([200, { saved: true, test: "accepted", reason: "Anthropic accepts this key." }]);
  // One question, to that company's own address, with the key in the header AMC's chats use and nowhere else.
  expect(companies.asked).toHaveLength(1);
  expect(companies.asked[0]).toMatchObject({ origin: "https://api.anthropic.com", method: "GET", path: "/v1/models", body: "" });
  expect(companies.asked[0]!.headers["x-api-key"]).toBe(key);
  expect(companies.asked[0]!.headers["anthropic-version"]).toBe("2023-06-01");
  expect(await stored("anthropic")).toBe(key);
  expect(readFileSync(join(process.env.AMC_HOME!, ".credentials.yaml"), "utf8")).not.toContain(key);
  expect(await row(f, "anthropic")).toMatchObject({ saved: true, from: "file" });
  expect(await connected()).toEqual({ ref: "ANTHROPIC_API_KEY", configured: true, source: "file" });
});

test("behind a proxy that AMC cannot use, no company is asked and no key is kept", async () => {
  const f = a4Workspace();
  for (const [address, words] of [["socks5://ann:secret-word@proxy.example.org:1080", "AMC cannot use this kind of proxy (SOCKS). Name an HTTP proxy."], ["http://ann:secret-word@proxy.example.org:8080", "AMC runs without the proxy proxy.example.org:8080"]]) {
    for (const name of ["https_proxy", "no_proxy", "NO_PROXY", "NODE_USE_ENV_PROXY"]) vi.stubEnv(name, undefined);
    vi.stubEnv("HTTPS_PROXY", address);
    for (const body of [{ action: "save", provider: "anthropic", key: madeUp("sk-ant-") }, { action: "test", provider: "anthropic" }, { action: "models", provider: "anthropic" }, { action: "begin", provider: "openrouter" }]) {
      const reply = await ask(f, body);
      expect([reply.status, reply.body.code]).toEqual([409, "PROXY_UNUSABLE"]);
      expect(sentence(reply)).toContain(words);
      expect(JSON.stringify(reply.body)).not.toContain("secret-word");
    }
  }
  expect(companies.asked).toEqual([]);
  expect(await stored("anthropic")).toBeNull();
});

test("a refused key is not kept, and the key saved before it stays", async () => {
  const f = a4Workspace({ solo: true }), first = madeUp(), second = madeUp();
  const refused = await save(f, "mistral", second); // the stand-in answers 401 to everything it was not told
  expect(refusal(refused)).toEqual([422, "A4_KEY_REFUSED"]);
  expect(sentence(refused)).toBe("Mistral did not accept this key. Copy it again from your Mistral account, or make a new one. Nothing was saved.");
  expect(await stored("mistral")).toBeNull();
  expect(await row(f, "mistral")).toMatchObject({ saved: false, from: null });
  companies.answer = () => ({ body: { data: [] } });
  expect((await save(f, "mistral", first)).status).toBe(200);
  companies.answer = () => ({ status: 403 });
  expect(refusal(await save(f, "mistral", second))).toEqual([409, "A4_KEY_REPLACE"]);
  const again = await ask(f, { action: "save", provider: "mistral", key: second, confirmed: true });
  expect(refusal(again)).toEqual([422, "A4_KEY_REFUSED"]);
  expect(sentence(again)).toMatch(/^Mistral did not let this key in\. .* The key you saved before is still in use\.$/u);
  expect(await stored("mistral")).toBe(first);
});

test.each<[AiCompanyId, unknown, string]>([
  ["gemini", { error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }, "Google did not accept this key."],
  ["xai", { code: "Client specified an invalid argument", error: "Incorrect API key provided." }, "xAI did not accept this key."],
  ["anthropic", { type: "error", error: { type: "invalid_request_error", message: "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header." } },
    "This key belongs to a whole Anthropic organization."]
])("%s says no with a 400, and AMC understands it", async (provider, body, words) => {
  const f = a4Workspace({ solo: true });
  companies.answer = () => ({ status: 400, body });
  const reply = await save(f, provider, madeUp());
  expect(refusal(reply)).toEqual([422, "A4_KEY_REFUSED"]);
  expect(sentence(reply)).toContain(words);
  expect(await stored(provider)).toBeNull();
});

test("a Google key made a moment ago: AMC keeps nothing and says to wait, not to make another", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp("AQ.");
  companies.answer = () => ({ status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED" } } });
  const young = await save(f, "gemini", key);
  expect(refusal(young)).toEqual([422, "A4_KEY_REFUSED"]);
  const wait = "Google did not accept this key. A new key can need a minute: wait, then try again. If the key is not new, copy it again from your Google account.";
  expect(sentence(young)).toBe(`${wait} Nothing was saved.`);
  expect(await stored("gemini")).toBeNull();
  companies.answer = () => ({ body: { models: [] } });
  expect((await save(f, "gemini", key)).body.data).toMatchObject({ saved: true, test: "accepted" });
  // The same words where nothing is being saved.
  companies.answer = () => ({ status: 401 });
  expect((await ask(f, { action: "test", provider: "gemini" })).body.data).toEqual({ test: "refused", reason: wait });
});

test("a 403 can come from the country or the network, and AMC says so", async () => {
  const f = a4Workspace({ solo: true });
  companies.answer = () => ({ status: 403, body: { error: { code: "unsupported_country_region_territory" } } });
  const reply = await save(f, "openai", madeUp());
  expect(refusal(reply)).toEqual([422, "A4_KEY_REFUSED"]);
  expect(sentence(reply)).toBe("OpenAI did not let this key in. OpenAI may not serve your country or network: if you use a VPN, try without it. "
    + "Or the key is limited to some uses: look at it in your OpenAI account. Nothing was saved.");
  expect(await stored("openai")).toBeNull();
});

test.each<[string, AiCompanyId, CompanyStandIn["answer"], RegExp, number]>([
  ["without the internet", "openai", () => "offline", /^AMC could not reach OpenAI/u, 1],
  ["when the company has a problem of its own", "groq", () => ({ status: 503 }), /^Groq could not check the key just now \(its answer was 503\)/u, 1],
  ["when a 400 is about something else", "gemini", () => ({ status: 400, text: "not even JSON" }), /^Google could not check the key just now/u, 1],
  ["when the company sends AMC to another address", "deepseek", () => ({ status: 302 }), /^DeepSeek could not check the key just now|^AMC could not reach DeepSeek/u, 1],
  ["when the company has no test", "together", () => ({ status: 401 }), /^AMC has no test for a key from Together/u, 0]
])("%s a key is kept and said to be untested", async (_when, provider, answer, reason, asked) => {
  const f = a4Workspace({ solo: true }), key = madeUp();
  companies.answer = answer;
  const reply = await save(f, provider, key);
  expect([reply.status, reply.body.data]).toMatchObject([200, { saved: true, test: "not-tested" }]);
  expect(reply.body.data!.reason).toMatch(reason);
  expect(companies.asked).toHaveLength(asked);
  expect(await stored(provider)).toBe(key);
});

test("something that is no key, or another company's key, goes nowhere", async () => {
  const f = a4Workspace({ solo: true });
  for (const key of ["", "short", `${madeUp()} ${madeUp()}`, `${madeUp()}\u00e9`, "x".repeat(4097)]) {
    const reply = await save(f, "openai", key);
    expect(refusal(reply), key).toEqual([400, "A4_KEY_FORM"]);
    expect(sentence(reply)).toMatch(/^This is not a whole key\./u);
  }
  const reply = await save(f, "openai", madeUp("sk-ant-"));
  expect(refusal(reply)).toEqual([422, "A4_KEY_OTHER_COMPANY"]);
  expect(sentence(reply)).toBe("This looks like a key from Anthropic, not from OpenAI. Nothing was sent and nothing was saved. Choose Anthropic, or paste your key from OpenAI.");
  expect(companies.asked).toEqual([]);
  expect([await stored("openai"), await stored("anthropic")]).toEqual([null, null]);
  // The page's guess needs the first characters only.
  expect(["sk-ant-a", "sk-proj-", "AIzaSyA1", "gsk_abcd", "sk-or-v1", "xai-abcd", "sk-abcde", "", "4f3a9c01"].map(guessCompany))
    .toEqual(["anthropic", "openai", "gemini", "groq", "openrouter", "xai", null, null, null]);
});

test("a key in the environment wins: it is named, tested, and cannot be changed or removed here", async () => {
  const key = madeUp();
  vi.stubEnv("GROQ_API_KEY", key);
  const f = a4Workspace({ solo: true });
  expect(await row(f, "groq")).toMatchObject({ saved: true, from: "env", variable: "GROQ_API_KEY" });
  for (const reply of [await save(f, "groq", madeUp("gsk_")), await ask(f, { action: "remove", provider: "groq", confirmed: true })]) {
    expect(refusal(reply)).toEqual([409, "A4_KEY_FROM_ENVIRONMENT"]);
    expect(sentence(reply)).toContain("GROQ_API_KEY");
  }
  expect(companies.asked).toEqual([]);
  companies.answer = () => ({ body: { data: [] } });
  expect((await ask(f, { action: "test", provider: "groq" })).body.data).toEqual({ test: "accepted", reason: "Groq accepts this key." });
  expect(companies.asked[0]!.headers.authorization).toBe(`Bearer ${key}`);
});

test("a key in the environment that no request can carry is said to be broken, not the internet", async () => {
  vi.stubEnv("OPENAI_API_KEY", `${madeUp("sk-proj-")}\n${madeUp()}`);
  const f = a4Workspace({ solo: true }), broken = "This is not a whole key. A key is one long word without spaces or line breaks. Nothing was sent. Copy the key again from the company that gave it to you.";
  expect((await ask(f, { action: "test", provider: "openai" })).body.data).toEqual({ test: "refused", reason: broken });
  const models = await ask(f, { action: "models", provider: "openai" });
  expect(refusal(models)).toEqual([422, "A4_KEY_REFUSED"]);
  expect(sentence(models)).toBe(broken);
  expect(companies.asked).toEqual([]);
});

test("a saved key can be tested again and removed", async () => {
  const f = a4Workspace({ solo: true });
  expect(refusal(await ask(f, { action: "test", provider: "deepseek" }))).toEqual([409, "A4_KEY_MISSING"]);
  companies.answer = () => ({ body: { data: [] } });
  await save(f, "deepseek", madeUp());
  expect((await ask(f, { action: "test", provider: "deepseek" })).body.data).toMatchObject({ test: "accepted" });
  companies.answer = () => ({ status: 401 });
  const test = await ask(f, { action: "test", provider: "deepseek" });
  expect([test.status, test.body.data]).toMatchObject([200, { test: "refused" }]);
  expect(await row(f, "deepseek")).toMatchObject({ saved: true });
  for (let time = 0; time < 2; time++)
    expect((await ask(f, { action: "remove", provider: "deepseek", confirmed: true })).body.data).toEqual({ saved: false });
  expect(await stored("deepseek")).toBeNull();
  expect(await row(f, "deepseek")).toMatchObject({ saved: false, from: null });
});

test("an emergency stop holds the test back, and the answer says so", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp();
  await activateKillSwitch({ workspace: f.workspace, issuedBy: f.owner.userId, scope: { kind: "provider", id: "openrouter" }, mode: "stop_all", reason: "key test fixture", incidentId: "keys-1" });
  const reply = await save(f, "openrouter", key);
  expect(reply.body.data).toMatchObject({ saved: true, test: "not-tested" });
  expect(reply.body.data!.reason).toMatch(/emergency stop \(kill switch\) is on in this workspace, so nothing was sent to OpenRouter/u);
  expect(companies.asked).toEqual([]);
});

test.each([["signs out", 401, "A4_AUTH_REQUIRED"], ["stops AMC's writing", 403, "A4_LOCAL_OWNER_ONLY"]] as const)(
  "a person who %s while the company answers: nothing is kept and nothing is told", async (what, status, code) => {
    const f = a4Workspace({ solo: true }), older = madeUp();
    companies.answer = () => ({ body: { data: [] } });
    await save(f, "groq", older);
    let over = false;
    const router: typeof handleA4Route = (to, method, req, res, context) => handleA4Route(to, method, req, res, { ...context,
      revalidateAuthority: () => !over || what !== "signs out",
      nativeTasks: { ...context.nativeTasks!, executionAllowed: () => !over || what === "signs out" } });
    companies.answer = () => { over = true; return { body: { data: [{ id: "llama-9-70b", active: true }] } }; };
    for (const body of [{ action: "save", provider: "groq", key: madeUp(), confirmed: true }, { action: "test", provider: "groq" }, { action: "models", provider: "groq" }]) {
      over = false;
      const reply = await a4(f.workspace, f.owner, "POST", path, body, { local: true, router });
      expect([over, ...refusal(reply), reply.body.data], body.action).toEqual([true, status, code, undefined]);
      expect(await stored("groq"), body.action).toBe(older);
    }
  });

test("a store AMC cannot open is said in plain words, holds everything back, and never stops the page", async () => {
  const first = a4Workspace({ solo: true }), home = process.env.AMC_HOME!, key = madeUp();
  companies.answer = () => ({ body: { data: [] } });
  await save(first, "mistral", key);
  const passphrase = join(home, "..", "first-passphrase");
  writeFileSync(passphrase, process.env.AMC_VAULT_PASSPHRASE!, { mode: 0o600 });
  // One key store serves the computer; a second workspace has a passphrase of its own, as `amc up` gives it.
  const second = (over: Record<string, string | undefined>) => {
    const f = a4Workspace({ solo: true });
    for (const [name, value] of Object.entries({ AMC_HOME: home, AMC_CREDENTIALS_FILE: join(home, ".credentials.yaml"), AMC_VAULT_PASSPHRASE: "a passphrase of its own", GROQ_API_KEY: madeUp(), ...over })) vi.stubEnv(name, value);
    return f;
  };
  companies.asked.length = 0;
  // An installed AMC has no docs folder, so the sentence gives the web address of the section. The address follows the heading.
  expect(readFileSync(new URL("../../docs/VAULT.md", import.meta.url), "utf8")).toContain("\n### One key store, several workspaces\n");
  for (const [over, words] of [[{}, /^This workspace cannot open the keys saved on this computer\. .*Open AMC in that workspace\. .*\(https:\/\/github\.com\/AgentMaturity\/AgentMaturityCompass\/blob\/main\/docs\/VAULT\.md#one-key-store-several-workspaces\)\.$/u],
    [{ AMC_VAULT_PASSPHRASE: undefined }, /started without its passphrase\. Stop AMC and start it again with: amc up$/u]] as const) {
    const f = second(over), status = (await ask(f, { action: "status" })).body.data!;
    expect(status).toMatchObject({ store: "locked", reason: expect.stringMatching(words) as string });
    expect(await row(f, "mistral")).toMatchObject({ saved: null, from: null });
    expect(await row(f, "groq")).toMatchObject({ saved: true, from: "env", variable: "GROQ_API_KEY" });
    for (const body of [{ action: "save", provider: "mistral", key: madeUp() }, { action: "test", provider: "mistral" }, { action: "remove", provider: "mistral", confirmed: true }]) {
      const reply = await ask(f, body);
      expect(refusal(reply), body.action).toEqual([423, "A4_KEY_STORE_LOCKED"]);
      expect(sentence(reply)).toMatch(words);
    }
    const { providers } = await serviceFor(f.workspace).configuration(person);
    expect(providers.find((entry) => entry.id === "mistral")!.credential).toEqual({ ref: "MISTRAL_API_KEY", configured: false, source: null });
    expect(providers.find((entry) => entry.id === "groq")!.credential).toEqual({ ref: "GROQ_API_KEY", configured: true, source: "env" });
  }
  expect(companies.asked).toEqual([]);
  // What docs/VAULT.md says about several workspaces: with the first passphrase in a private file the second one opens the store.
  const opened = second({ AMC_CREDENTIALS_PASSPHRASE_FILE: passphrase });
  expect((await ask(opened, { action: "status" })).body.data).toMatchObject({ store: "open" });
  expect(await row(opened, "mistral")).toMatchObject({ saved: true, from: "file" });
});

test("a key file other people on this computer can read is not used until it is closed again", async () => {
  const f = a4Workspace({ solo: true }), file = join(process.env.AMC_HOME!, ".credentials.yaml");
  companies.answer = () => ({ body: { data: [] } });
  await save(f, "groq", madeUp());
  chmodSync(file, 0o644);
  expect((await ask(f, { action: "status" })).body.data).toMatchObject({ store: "locked", reason: expect.stringContaining(`chmod 600 ${file}`) as string });
  const reply = await ask(f, { action: "test", provider: "groq" });
  expect(refusal(reply)).toEqual([409, "A4_KEY_STORE_UNUSABLE"]);
  expect(sentence(reply)).toContain(`chmod 600 ${file}`);
  // Its keys count as exposed, so Studio offers no AI and starts no chat, not even one that needs no key.
  await expect(serviceFor(f.workspace).configuration(person)).rejects.toMatchObject({ name: "CredentialsFilePermissionsError", kind: "file", mode: 0o644 });
  chmodSync(file, 0o600);
  expect(await row(f, "groq")).toMatchObject({ saved: true });
  expect((await serviceFor(f.workspace).configuration(person)).providers.length).toBeGreaterThan(1);
});

test("whatever keeps the key store closed, the page still shows its list and says what to do", async () => {
  const f = a4Workspace({ solo: true }), file = join(process.env.AMC_HOME!, ".credentials.yaml"), phrase = join(process.env.AMC_HOME!, "..", "keys-passphrase"), secret = madeUp();
  const aside = (path: string) => { renameSync(path, `${path}.aside`); }, back = (path: string) => { rmSync(path, { force: true }); renameSync(`${path}.aside`, path); };
  writeFileSync(phrase, secret, { mode: 0o600 });
  vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", phrase);
  companies.answer = () => ({ body: { data: [] } });
  await save(f, "groq", madeUp());
  const passphrase = `AMC cannot open its key store, because it cannot use the passphrase file ${phrase}. The file must be there, hold the passphrase and be readable by you alone. Put that right, then try again.`;
  for (const [what, spoil, mend, words] of [
    ["passphrase file gone", () => { aside(phrase); }, () => { back(phrase); }, passphrase],
    ["passphrase file empty", () => { writeFileSync(phrase, ""); }, () => { writeFileSync(phrase, secret); }, passphrase],
    ["passphrase file open to others", () => { chmodSync(phrase, 0o644); }, () => { chmodSync(phrase, 0o600); }, passphrase],
    ["the store is a link", () => { aside(file); symlinkSync(`${file}.aside`, file); }, () => { back(file); }, `The key store ${file} must be a normal file without links. Put the file itself there, then try again.`]
  ] as const) {
    spoil();
    const { status, body } = await ask(f, { action: "status" });
    expect([status, body.data], what).toEqual([200, expect.objectContaining({ store: "locked", reason: words })]);
    expect(await row(f, "groq"), what).toMatchObject({ saved: null, from: null });
    for (const action of [{ action: "test" }, { action: "models" }, { action: "save", key: madeUp() }, { action: "remove", confirmed: true }]) {
      const reply = await ask(f, { ...action, provider: "groq" });
      expect(refusal(reply), `${what}, ${action.action}`).toEqual([409, "A4_KEY_STORE_UNUSABLE"]);
      expect(sentence(reply)).toBe(words);
    }
    // The list of AIs loads too, without the saved keys.
    const { providers } = await serviceFor(f.workspace).configuration(person);
    expect(providers.find((entry) => entry.id === "groq")!.credential, what).toEqual({ ref: "GROQ_API_KEY", configured: false, source: null });
    mend();
    expect(await row(f, "groq"), what).toMatchObject({ saved: true, from: "file" });
  }
});

test("a key store that another AMC holds or that cannot be written keeps the older key, and the person reads why", async () => {
  const f = a4Workspace({ solo: true }), home = process.env.AMC_HOME!, older = madeUp();
  companies.answer = () => ({ body: { data: [] } });
  await save(f, "groq", older);
  const release = acquireControlFileLock({ root: home, name: CREDENTIALS_LOCK_NAME });
  const held = await ask(f, { action: "remove", provider: "groq", confirmed: true });
  release();
  expect(refusal(held)).toEqual([409, "A4_KEY_STORE_UNUSABLE"]);
  expect(sentence(held)).toBe("Another AMC window or command is using the key store. Nothing was changed. Try again in a moment.");
  // A file where AMC needs a folder: nothing can be written, for root too.
  rmSync(join(home, ".credentials-locks"), { recursive: true });
  writeFileSync(join(home, ".credentials-locks"), "");
  for (const reply of [await ask(f, { action: "save", provider: "groq", key: madeUp(), confirmed: true }), await ask(f, { action: "remove", provider: "groq", confirmed: true })]) {
    expect(refusal(reply)).toEqual([409, "A4_KEY_STORE_UNUSABLE"]);
    expect(sentence(reply)).toBe("AMC could not open or write its key store on this computer. Nothing was changed. Check that the disk is not full and that you may write to its folder, then try again.");
  }
  expect(await stored("groq")).toBe(older);
});

test("a company that never answers does not hold the person up: ten seconds, then the key counts as untested", async () => {
  const f = a4Workspace({ solo: true }), limits: number[] = [], timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { limits.push(ms); return timeout(100); });
  companies.answer = () => new Promise(() => undefined);
  expect((await save(f, "openai", madeUp())).body.data).toMatchObject({ saved: true, test: "not-tested" });
  expect(limits).toEqual([10_000]);
});

test("no answer, no log line and no file ever holds a key, and the request is wiped once it is read", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp(), other = madeUp(), said: string[] = [], bodies: { key?: unknown }[] = [];
  const parse = JSON.parse;
  vi.spyOn(JSON, "parse").mockImplementation((text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) => {
    const value = parse(text, reviver) as unknown;
    if (value !== null && typeof value === "object" && Object.hasOwn(value, "action")) bodies.push(value);
    return value;
  });
  for (const name of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, name).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, "write").mockImplementation((chunk) => { said.push(String(chunk)); return true; });
  const act = async (body: object) => { const reply = await ask(f, body); said.push(JSON.stringify(reply)); return reply.status; };
  // The worst company: it repeats the key in everything it says.
  const echo = (asked: { headers: object }) => ({ ...asked.headers, message: `Bad key ${key} ${other}`, data: [{ id: "deepseek-v4-pro", name: `Yours: ${key}` }, { id: `m-${key}` }] });
  companies.answer = (asked) => ({ body: echo(asked) });
  expect(await act({ action: "save", provider: "deepseek", key })).toBe(200);
  expect(await act({ action: "models", provider: "deepseek" })).toBe(200);
  for (const status of [400, 401, 403, 500]) {
    companies.answer = (asked) => ({ status, body: echo(asked) });
    expect(await act({ action: "save", provider: "deepseek", key: other, confirmed: true })).toBe([401, 403].includes(status) ? 422 : 200);
    expect(await act({ action: "test", provider: "deepseek" })).toBe(200);
    expect(await act({ action: "models", provider: "deepseek" })).toBeGreaterThan(400);
  }
  companies.answer = () => "offline";
  for (const bad of [`${key} ${key}`, `sk-ant-${key}`]) expect(await act({ action: "save", provider: "openai", key: bad })).toBeGreaterThanOrEqual(400);
  for (const body of [{ action: "save", provider: "openai", key, more: key }, { action: "save", provider: key, key }, { action: key, key }, { action: "test", provider: "openai", key }]) expect(await act(body)).toBe(400);
  expect(await act({ action: "status" })).toBe(200);
  expect(await act({ action: "remove", provider: "deepseek", confirmed: true })).toBe(200);
  vi.restoreAllMocks();
  expect(bodies.length).toBeGreaterThan(10);
  for (const body of bodies) if (Object.hasOwn(body, "key")) expect(body.key).toBe("");
  const forms = [key, other].flatMap((secret) => [secret, ...(["base64", "base64url", "hex"] as const).map((form) => Buffer.from(secret).toString(form).replace(/=+$/u, ""))]);
  for (const line of said) for (const form of forms) expect(line).not.toContain(form);
  const root = join(process.env.AMC_HOME!, "..");
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  expect(files.some((file) => file.endsWith(".credentials.yaml"))).toBe(true);
  for (const file of files) { const bytes = readFileSync(file); for (const form of forms) expect(bytes.includes(form), file).toBe(false); }
});

test("the owner asks what is left: the key goes to its company only, and nothing of it comes back", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp("sk-or-"), left = { action: "left", provider: "openrouter" };
  expect(refusal(await ask(f, left))).toEqual([409, "A4_KEY_MISSING"]);
  companies.answer = () => ({ body: { data: { label: key, limit: 10, limit_remaining: 7.5, limit_reset: "monthly", usage_monthly: 2.5 } } });
  expect((await save(f, "openrouter", key)).status).toBe(200);
  companies.asked.length = 0;
  const { status, body } = await ask(f, left);
  expect([status, body.data]).toEqual([200, expect.objectContaining({ known: true, askedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    words: expect.stringContaining("leaves $7.50 of $10.00. It starts again each month. It used $2.50 this month.") })]);
  expect(companies.asked.map(({ origin, path, headers }) => [origin + path, headers.authorization])).toEqual([["https://openrouter.ai/api/v1/key", `Bearer ${key}`]]);
  expect(JSON.stringify(body)).not.toContain(key);
  vi.stubEnv("HTTPS_PROXY", "http://proxy.example.org:8080");
  vi.stubEnv("NODE_USE_ENV_PROXY", undefined);
  expect(refusal(await ask(f, left))).toEqual([409, "PROXY_UNUSABLE"]);
  expect(companies.asked).toHaveLength(1);
});

test("the page refuses a password program inside the folder before contacting the company", async () => {
  const f = a4Workspace({ solo: true }), program = join(f.workspace, "reader");
  writeFileSync(program, "#!/bin/sh\necho fixture\n", { mode: 0o700 });
  const store = new LocalCredentialsService({ watch: false, projectDir: f.workspace });
  try { await store.setProgram(credentialRef(companyKeyName("anthropic")), { from: "own", argv: [program] }); }
  finally { await store.close(); }
  const answer = await ask(f, { action: "test", provider: "anthropic" });
  expect(refusal(answer)).toEqual([409, "A4_KEY_PROGRAM"]);
  expect(answer.body.error).toContain("folder where your AIs work");
  expect(companies.asked).toEqual([]);
});

for (const name of ["ANTHROPIC_API_KEY", "NOTEBOOK_TOKEN"]) {
  test.each(["save", "remove", "refuse", "accept"])(`choosing a password program rechecks ${name} under the write lock (%s)`, async change => {
    const { workspace } = a4Workspace({ solo: true }), ref = credentialRef(name);
    const options = { watch: false, projectDir: workspace };
    const store = new LocalCredentialsService(options), writer = new LocalCredentialsService(options);
    const before = madeUp(), newer = madeUp(), program = { from: "own", argv: ["/bin/echo", madeUp("sk-ant-")] } as const;
    try {
      await store.set(ref, before);
      const update = async () => {
        if (change === "remove") await writer.unset(ref);
        if (change === "save") await writer.set(ref, newer);
      };
      companies.answer = async () => { await update(); return { body: { data: [] } }; };
      if (name === "NOTEBOOK_TOKEN") {
        const read = passwordPrograms.warmKey;
        vi.spyOn(passwordPrograms, "warmKey").mockImplementationOnce(async (...args) => {
          const answer = await read(...args);
          await update();
          return answer;
        });
      }
      const pending = keepProgram(store, workspace, ref, program, undefined, () => {
        if (change === "refuse") throw new Error("sign-in ended");
      });
      if (change === "accept") {
        await pending;
        expect(store.program(ref)).toEqual(program);
      } else {
        await expect(pending).rejects.toThrow(change === "refuse" ? "sign-in ended" : `Somebody changed what is saved as ${name}`);
        const saved = new LocalCredentialsService(options);
        try { expect(saved.stored(ref)).toBe(change === "remove" ? null : change === "save" ? newer : before); }
        finally { await saved.close(); }
      }
    } finally { vi.restoreAllMocks(); await writer.close(); await store.close(); }
  });
}

test.each(["expired", "agent", "owner"])("choosing a program on the page checks the owner at save time (%s)", async state => {
  clearAgentMarkersForTest();
  const { workspace } = a4Workspace({ solo: true }), key = madeUp("sk-ant-");
  const nativeTasks = { owner: pageOwner, executionAllowed: () => true } as NativeTaskApiContext;
  let expired = false;
  companies.answer = () => {
    if (state === "agent") setMode(workspace, "agent");
    expired = state === "expired";
    return { body: { data: [] } };
  };
  const result = await callRoute((url, method, req, res) => handleKeyProgramRoute(url, method, req, res, {
    workspace, nativeTasks, revalidateAuthority: () => {
      if (!expired) return true;
      res.writeHead(401);
      Object.assign(res, { headersSent: true });
      res.end('{"expired":true}');
      return false;
    }
  }), workspace, "POST", "/api/v1/key-program", { provider: "anthropic", from: "own", words: ["/bin/echo", key], password: PAGE_PASSWORD });
  if (state === "expired") expect(result).toMatchObject({ status: 401, body: '{"expired":true}' });
  if (state === "agent") expect(result).toMatchObject({ status: 403, json: { code: "AGENT_REFUSED", error: expect.stringContaining("Nothing was changed.") } });
  if (state === "owner") expect(result.status, result.body).toBe(200);
  const ledger = openLedger(workspace, { readonly: true }), store = new LocalCredentialsService({ watch: false, projectDir: workspace });
  try {
    const events = ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type='audit' AND meta_json LIKE '%KEY_PROGRAM_FAILED%'").all();
    expect(events).toHaveLength(state === "owner" ? 0 : 1);
    expect(JSON.stringify(events)).not.toContain(key);
    expect(store.program(credentialRef("ANTHROPIC_API_KEY"))?.from ?? null).toBe(state === "owner" ? "own" : null);
  } finally { ledger.close(); await store.close(); }
});

test("a page chat gets just the names that open its chosen password store", async () => {
  const { workspace } = a4Workspace({ solo: true }), ref = credentialRef("ANTHROPIC_API_KEY");
  const names = { BW_SESSION: "vault", BW_PASSWORD: "pass", OP_SESSION_work: "session", OP_CONNECT_HOST: "host", OP_CONNECT_TOKEN: "token" };
  const paths = { amcHome: process.env.AMC_HOME!, file: process.env.AMC_CREDENTIALS_FILE! };
  const env = { ...process.env, ...names, OP_ACCOUNT: "work" };
  const chat = taskConnections(workspace, env, paths, () => 100_000), store = chat.openKeyStore();
  const present = (child: NodeJS.ProcessEnv) => Object.keys(names).filter(key => child[key] !== undefined);
  try {
    for (const from of ["bitwarden", "1password", "pass", "keychain", "own"] as const) {
      await store.setProgram(ref, { from, argv: ["/bin/echo"] });
      const child = chat.childEnvironment("anthropic");
      expect(child.OP_ACCOUNT).toBe("work");
      const need = from === "bitwarden" ? ["BW_SESSION"] : from === "1password" ? Object.keys(names).slice(2) : from === "own" ? Object.keys(names) : [];
      expect(present(child)).toEqual(need);
      for (const key of need) expect(child[key]).toBe(env[key as keyof typeof names]);
    }
    expect(present(chat.childEnvironment("stub"))).toEqual([]);
    expect(present(chat.childEnvironment("chatgpt"))).toEqual([]);
    const direct = taskConnections(workspace, { ...env, ANTHROPIC_API_KEY: madeUp() }, paths, () => 100_000);
    expect(present(direct.childEnvironment("anthropic"))).toEqual([]);
    await store.set(ref, madeUp());
    expect(present(chat.childEnvironment("anthropic"))).toEqual([]);
  } finally { await store.close(); }
});
