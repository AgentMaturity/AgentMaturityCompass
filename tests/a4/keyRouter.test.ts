/**
 * Connecting an AI company with a key: `POST /api/v1/a4/connections/keys` through the A4 HTTP entry, against the real
 * encrypted key store and a stand-in for the companies. Every key here is made up in the test and goes nowhere.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { credentialRef } from "../../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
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
/** A made-up key, new in every test, so finding it anywhere means that AMC put it there. */
const madeUp = (starts = "") => `${starts}${randomBytes(24).toString("hex")}`;
const save = (f: A4Workspace, provider: AiCompanyId, key: string) => ask(f, { action: "save", provider, key });
/** What AMC itself reads from the encrypted store on disk, as a chat would. */
async function stored(provider: AiCompanyId): Promise<string | null> {
  const store = new LocalCredentialsService({ watch: false, projectDir: null, includeDotenv: false });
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
    keyStarts: "sk-ant-", saved: false, from: null, canList: true });
  for (const row of rows) expect(row.keyPage).toMatch(/^https:\/\/[a-z.]+\//u);
  expect(rows.filter((row) => row.canList === false).map((row) => row.id)).toEqual(["together", "fireworks"]);
  expect(companies.asked).toEqual([]);
});

test("only the owner, signed in directly on this computer, reaches the keys, and no request names an address", async () => {
  const f = a4Workspace();
  const status = { action: "status" };
  expect(refusal(await a4(f.workspace, f.owner, "POST", path, status))).toEqual([403, "A4_LOCAL_OWNER_ONLY"]);
  for (const who of ["demo", "admin"] as const) expect((await ask(f, status, who)).status).toBe(403);
  expect((await a4(f.workspace, f.owner, "POST", path, status, { local: true, executionAllowed: false })).status).toBe(403);
  for (const body of [{}, { action: "list" }, { ...status, provider: "anthropic" }, { action: "test", provider: "azure-openai" },
    { action: "test", provider: "anthropic", baseUrl: "https://example.org" }, { action: "remove", provider: "anthropic" }, { action: "begin", provider: "anthropic" }])
    expect((await ask(f, body)).status, JSON.stringify(body)).toBe(400);
  expect((await a4(f.workspace, f.owner, "POST", `${path}?provider=anthropic`, status, { local: true })).status).toBe(400);
  expect(companies.asked).toEqual([]);
});

test("a key its company accepts is kept, encrypted, and counts for chats at once", async () => {
  const f = a4Workspace({ solo: true }), key = madeUp("sk-ant-");
  const connected = async () => (await serviceFor(f.workspace).configuration({ principalId: "session:LOCAL_USER:x", agentId: "default", demo: false }))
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
  for (const [over, words] of [[{}, /^This workspace cannot open the keys saved on this computer\. .*Open AMC in that workspace\./u],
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
    const { providers } = await serviceFor(f.workspace).configuration({ principalId: "session:LOCAL_USER:x", agentId: "default", demo: false });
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
  for (const body of [{ action: "status" }, { action: "test", provider: "groq" }]) {
    const reply = await ask(f, body);
    expect(refusal(reply)).toEqual([409, "A4_KEY_STORE_UNUSABLE"]);
    expect(sentence(reply)).toContain(`chmod 600 ${file}`);
  }
  chmodSync(file, 0o600);
  expect(await row(f, "groq")).toMatchObject({ saved: true });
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
