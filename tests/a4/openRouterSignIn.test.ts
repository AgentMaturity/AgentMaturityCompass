/**
 * Connecting OpenRouter with one press: `{"action":"begin"}`, the person's browser, and the next `{"action":"status"}`.
 * OpenRouter is a stand-in on this computer that keeps the rules of its page (openrouter.ai/docs/use-cases/oauth-pkce.md,
 * read 2026-12-23): it gives a one-time code to the return address and swaps it only for the matching PKCE verifier. When
 * the person cancels it sends the browser back without `state`; its page does not say what else comes back.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, request as rawRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleA4Route } from "../../src/a4/a4Router.js";
import { credentialRef } from "../../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { endSignIns } from "../../src/identity/endSignIns.js";
import { AI_COMPANIES, companyKeyName } from "../../src/llm/aiCompanies.js";
import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, a4Workspace, refusal, serviceFor, type A4Workspace, type Who } from "./a4Harness.js";
import { companyStandIn, type Asked, type CompanyStandIn } from "./companyStandIn.js";

const path = "/api/v1/a4/connections/keys", KEYS = "https://openrouter.ai/api/v1/auth/keys", CHECK = "https://openrouter.ai/api/v1/key";
let companies: CompanyStandIn, key: string, codes: Map<string, string>;
/** OpenRouter: codes it gave out, by the challenge they belong to; each works once. */
function openRouter({ origin, method, path: asked, headers, body }: Asked): { status?: number; body?: unknown } {
  if (origin + asked === CHECK) return { status: headers.authorization === `Bearer ${key}` ? 200 : 401 };
  if (origin + asked !== KEYS || method !== "POST" || headers["content-type"] !== "application/json") return { status: 405 };
  const { code, code_verifier, code_challenge_method, ...more } = JSON.parse(body) as Record<string, string>;
  const challenge = codes.get(code!);
  codes.delete(code!);
  return code_challenge_method === "S256" && Object.keys(more).length === 0 && challenge === createHash("sha256").update(code_verifier!).digest("base64url")
    ? { body: { key, user_id: "someone" } } : { status: 403, body: { error: "Invalid code or code_verifier" } };
}
beforeEach(async () => {
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined);
  key = `sk-or-v1-${randomBytes(32).toString("hex")}`;
  codes = new Map();
  companies = await companyStandIn(openRouter);
});
const used: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const workspace of used.splice(0)) await endSignIns(workspace); await companies.close(); vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });

const fixture = (options: { solo?: boolean } = { solo: true }) => { const f = a4Workspace(options); used.push(f.workspace); return f; };
const ask = (f: A4Workspace, body: object, who: Who = f.owner) => a4(f.workspace, who, "POST", path, body, { local: true });
const begin = async (f: A4Workspace, choice: object = {}) => {
  const { status, body } = await ask(f, { action: "begin", provider: "openrouter", ...choice });
  expect([status, body.error]).toEqual([200, undefined]);
  return { open: new URL(body.data!.open as string), expiresAt: body.data!.expiresAt as number, says: body.data!.says as string };
};
const row = async (f: A4Workspace, who: Who = f.owner) =>
  ((await ask(f, { action: "status" }, who)).body.data!.companies as Record<string, unknown>[]).find(({ id }) => id === "openrouter")!;
/** The person presses Approve on OpenRouter's page: a code for this challenge, and the address the browser is sent to. */
function approve(open: URL, over: Record<string, string> = {}): URL {
  const back = new URL(open.searchParams.get("callback_url")!), code = randomBytes(16).toString("hex");
  codes.set(code, open.searchParams.get("code_challenge")!);
  for (const [name, value] of Object.entries({ code, state: open.searchParams.get("state")!, ...over })) back.searchParams.set(name, value);
  return back;
}
/** The person presses Cancel there: the browser comes back to the same address, without `state` and without a code. */
function cancel(open: URL, says: Record<string, string> = { error: "access_denied" }): URL {
  const back = new URL(open.searchParams.get("callback_url")!);
  for (const [name, value] of Object.entries(says)) back.searchParams.set(name, value);
  return back;
}
const visit = async (url: URL, init?: RequestInit) => { const reply = await companies.browser(url, init); return [reply.status, await reply.text()]; };
async function stored(): Promise<string | null> {
  const store = new LocalCredentialsService({ watch: false, projectDir: null, workspace: null, includeDotenv: false });
  try { return store.resolve(credentialRef("OPENROUTER_API_KEY")); } finally { await store.close(); }
}
const refused = [400, "This sign-in link is invalid or expired. Return to AMC and try again."];
const asked = () => companies.asked.map(({ origin, method, path: to }) => `${method} ${origin}${to}`);

test("begin opens OpenRouter's own page and asks for a limit and an end date", async () => {
  const f = fixture(), before = Date.now(), { open, expiresAt, says } = await begin(f);
  expect(open.origin + open.pathname).toBe("https://openrouter.ai/auth");
  const { callback_url: back, code_challenge, state, ...rest } = Object.fromEntries(open.searchParams);
  expect(back).toMatch(/^http:\/\/localhost:\d+\/callback\/[\w-]{43}$/u); // the only local name OpenRouter's page allows
  expect(code_challenge).toMatch(/^[\w-]{43}$/u);
  expect(state).toMatch(/^[\w-]{43}$/u);
  expect(rest).toEqual({ code_challenge_method: "S256", key_label: "Agent Maturity Compass", limit: "10", expiration: "90-days" });
  expect(says).toBe("Approve a key for AMC on OpenRouter's page. AMC asks for a limit of 10 US dollars and an end after 90 days. You can change both there.");
  expect(expiresAt - before).toBeGreaterThan(4.9 * 60_000);
  expect(expiresAt - before).toBeLessThan(5.1 * 60_000);
  expect(await row(f)).toMatchObject({ saved: false, signIn: { state: "waiting", expiresAt } });
  expect(companies.asked).toEqual([]);
});

test("the person may choose the limit and the end from a short list, and nothing else", async () => {
  const f = fixture();
  let last: URL | undefined;
  for (const [limitUsd, days] of [[5, 7], [10, 30], [25, 90], [50, 7]]) {
    const { open, says } = await begin(f, { limitUsd, days });
    expect([open.searchParams.get("limit"), open.searchParams.get("expiration")]).toEqual([`${limitUsd}`, `${days}-days`]);
    expect(says).toBe(`Approve a key for AMC on OpenRouter's page. AMC asks for a limit of ${limitUsd} US dollars and an end after ${days} days. You can change both there.`);
    last = open;
  }
  for (const choice of [{ limitUsd: 1000 }, { limitUsd: 0 }, { limitUsd: "25" }, { limitUsd: null }, { days: 365 }, { days: 0 }, { days: "never" }])
    expect(refusal(await ask(f, { action: "begin", provider: "openrouter", ...choice })), JSON.stringify(choice)).toEqual([400, "INPUT_INVALID"]);
  expect((await visit(approve(last!)))[0]).toBe(200); // a refused choice leaves the sign-in before it alone
});

test("after the approval the next status keeps the key, and chats can use it at once", async () => {
  const f = fixture(), { open } = await begin(f);
  expect(await visit(approve(open))).toEqual([200, "Return to AMC to finish connecting OpenRouter. You may close this tab."]);
  expect(companies.asked).toEqual([]); // the browser's answer alone redeems nothing
  // Two tabs ask at the same moment: one swap, one answer.
  const [first, second] = await Promise.all([row(f), row(f)]);
  for (const one of [first, second, await row(f)])
    expect(one).toMatchObject({ saved: true, from: "file", signIn: { state: "connected", reason: "OpenRouter accepts this key." } });
  expect(asked()).toEqual([`POST ${KEYS}`, `GET ${CHECK}`]);
  expect(await stored()).toBe(key);
  const { providers } = await serviceFor(f.workspace).configuration({ principalId: "session:LOCAL_USER:x", agentId: "default", demo: false });
  expect(providers.find(({ id }) => id === "openrouter")!.credential).toEqual({ ref: "OPENROUTER_API_KEY", configured: true, source: "file" });
  // The key is a normal one: tested, removed and replaced like every other, and "connected" goes with it.
  expect((await ask(f, { action: "test", provider: "openrouter" })).body.data).toMatchObject({ test: "accepted" });
  await ask(f, { action: "remove", provider: "openrouter", confirmed: true });
  const gone = await row(f);
  expect(gone).toMatchObject({ saved: false });
  expect(gone).not.toHaveProperty("signIn");
});

/** The same request over a real connection, which the person closes while OpenRouter still makes the key. Node knows no address of a closed one. */
const leavingThePage: typeof handleA4Route = async (to, method, _req, _res, context) => {
  let close = (): void => undefined, handled: Promise<boolean> | undefined;
  const closed = new Promise<void>((done) => { close = done; });
  const studio = createServer((req, res) => { req.socket.once("close", close); handled = handleA4Route(to, method, req, res, context); });
  await new Promise<void>((done) => { studio.listen(0, "127.0.0.1", done); });
  const { port } = studio.address() as AddressInfo, host = `127.0.0.1:${port}`;
  const page = rawRequest({ host: "127.0.0.1", port, path: to, method, headers: { host, origin: `http://${host}`, "content-type": "application/json" } });
  page.on("error", () => undefined); // nobody is left to read the answer
  companies.answer = async (question) => {
    if (question.origin + question.path === KEYS) { page.destroy(); await closed; }
    return openRouter(question);
  };
  page.end(JSON.stringify({ action: "status" }));
  await closed;
  await handled;
  studio.close();
  return true;
};

test("the key is kept when the person leaves the page while OpenRouter still makes it", async () => {
  const f = fixture(), { open } = await begin(f);
  await visit(approve(open));
  await a4(f.workspace, f.owner, "POST", path, undefined, { local: true, router: leavingThePage });
  expect(asked()).toEqual([`POST ${KEYS}`, `GET ${CHECK}`]);
  expect(await row(f)).toMatchObject({ saved: true, signIn: { state: "connected", reason: "OpenRouter accepts this key." } });
  expect(await stored()).toBe(key);
});

test("a stranger's answer is refused, and the right one still works afterwards, once", async () => {
  const f = fixture({}), { open } = await begin(f), right = approve(open);
  const noState = new URL(right); noState.searchParams.delete("state");
  const twice = new URL(right); twice.searchParams.append("state", open.searchParams.get("state")!);
  const elsewhere = new URL(right); elsewhere.pathname = "/auth/callback";
  // Without the word in the address nobody can cancel either.
  const [stranger, guess] = ["/callback", `/callback/${randomBytes(32).toString("base64url")}`].map((path) => { const url = cancel(open); url.pathname = path; return url; });
  for (const url of [approve(open, { state: randomBytes(32).toString("base64url") }), approve(open, { state: "" }), noState, twice, elsewhere, stranger!, guess!]) expect(await visit(url), url.pathname).toEqual(refused);
  expect(await visit(right, { method: "POST" })).toEqual(refused);
  // Another name or another port in the request is not the address AMC gave out.
  const { port } = right;
  for (const host of [`127.0.0.1:${port}`, `localhost:${Number(port) - 1}`, "example.org"])
    expect(await new Promise((done, failed) => {
      rawRequest({ host: "127.0.0.1", port, path: right.pathname + right.search, headers: { host } }, (res) => { res.resume(); done(res.statusCode); }).on("error", failed).end();
    }), host).toBe(400);
  expect(await row(f)).toMatchObject({ saved: false, signIn: { state: "waiting" } });
  // Another person's session sees no sign-in and redeems nothing.
  await visit(right);
  expect(await row(f, f.alice)).not.toHaveProperty("signIn");
  expect(companies.asked).toEqual([]);
  expect((await row(f)).signIn).toMatchObject({ state: "connected" });
  await expect(companies.browser(right)).rejects.toThrow(); // used once, then the address is gone
  expect(asked()).toEqual([`POST ${KEYS}`, `GET ${CHECK}`]);
});

test("a code for another sign-in does not connect", async () => {
  const f = fixture(), { open } = await begin(f), right = approve(open);
  codes.set(right.searchParams.get("code")!, "somebody-elses-challenge");
  await visit(right);
  expect((await row(f)).signIn).toEqual({ state: "failed", reason: "OpenRouter did not give AMC a key (its answer was 403). Nothing was saved. Start the sign-in again." });
  expect(await stored()).toBeNull();
});

test("no approval, no key: a cancelled, a late and a replaced sign-in end with a sentence", async () => {
  const f = fixture();
  for (const back of [(open: URL) => cancel(open), (open: URL) => cancel(open, {}), (open: URL) => approve(open, { error: "access_denied" })]) {
    expect(await visit(back((await begin(f)).open))).toEqual([200, "Sign-in was cancelled. Return to AMC to choose another connection."]);
    expect((await row(f)).signIn).toEqual({ state: "denied", reason: "The sign-in was cancelled on OpenRouter's page. Nothing was saved." });
  }
  expect(await visit(approve((await begin(f)).open, { code: "" }))).toEqual(refused);
  expect((await row(f)).signIn).toEqual({ state: "failed", reason: "The answer from OpenRouter's page was not complete. Nothing was saved. Start the sign-in again." });
  const first = await begin(f), second = await begin(f);
  await expect(companies.browser(approve(first.open))).rejects.toThrow();
  expect((await row(f)).signIn).toEqual({ state: "waiting", expiresAt: second.expiresAt });
  // The browser came back in time, AMC's page asked too late: the code is not used any more.
  await visit(approve(second.open));
  vi.useFakeTimers({ toFake: ["Date"], now: second.expiresAt });
  const late = { state: "expired", reason: "The sign-in took longer than five minutes, so it ended. Nothing was saved. Start it again." };
  expect((await row(f)).signIn).toEqual(late);
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const third = await begin(f);
  vi.advanceTimersByTime(5 * 60_000);
  vi.useRealTimers();
  await expect(companies.browser(approve(third.open))).rejects.toThrow(); // nothing listens any more
  expect((await row(f)).signIn).toEqual(late);
  expect(companies.asked).toEqual([]);
  expect(await stored()).toBeNull();
});

test("an older key stays when the new one cannot be kept", async () => {
  const f = fixture(), older = `sk-or-v1-${randomBytes(32).toString("hex")}`;
  companies.answer = () => ({ body: {} });
  await ask(f, { action: "save", provider: "openrouter", key: older });
  expect(refusal(await ask(f, { action: "begin", provider: "openrouter" }))).toEqual([409, "A4_KEY_REPLACE"]);
  const lost = "OpenRouter answered, but AMC could not keep the key. Delete the key for AMC at https://openrouter.ai/keys, then start the sign-in again.";
  for (const [answer, reason] of [
    [() => "offline", "AMC could not reach OpenRouter to finish the sign-in. Nothing was saved. Check your internet connection and start the sign-in again."],
    [() => ({ status: 400, body: { error: key } }), "OpenRouter did not give AMC a key (its answer was 400). Nothing was saved. Start the sign-in again."],
    [() => ({ body: { other: key } }), lost],
    [() => ({ body: { key: "two words" } }), lost],
    [(question: Asked) => question.origin + question.path === KEYS ? openRouter(question) : { status: 401 }, lost]
  ] as [CompanyStandIn["answer"], string][]) {
    companies.answer = answer;
    await visit(approve((await begin(f, { confirmed: true })).open));
    expect((await row(f)).signIn).toEqual({ state: "failed", reason });
    expect(await stored()).toBe(older);
  }
});

test("begin says at once when the key could not be kept or nothing may be sent", async () => {
  const go = (f: A4Workspace) => ask(f, { action: "begin", provider: "openrouter" });
  expect(refusal(await a4((await fixture({})).workspace, "demo", "POST", path, { action: "begin", provider: "openrouter" }, { local: true }))[0]).toBe(403);
  const f = fixture();
  expect((await ask(f, { action: "begin", provider: "anthropic" })).status).toBe(400);
  await activateKillSwitch({ workspace: f.workspace, issuedBy: f.owner.userId, scope: { kind: "provider", id: "openrouter" }, mode: "stop_all", reason: "sign-in fixture", incidentId: "or-1" });
  const stopped = await go(f);
  expect([stopped.status, stopped.body.error]).toEqual([403, "KILL_SWITCH_ACTIVE: An emergency stop (kill switch) is on in this workspace, so nothing was sent to OpenRouter."]);
  const locked = fixture();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  expect(refusal(await go(locked))).toEqual([423, "A4_KEY_STORE_LOCKED"]);
  const outside = fixture();
  vi.stubEnv("OPENROUTER_API_KEY", key);
  expect(refusal(await go(outside))).toEqual([409, "A4_KEY_FROM_ENVIRONMENT"]);
  for (const one of [f, locked, outside]) expect(await row(one)).not.toHaveProperty("signIn");
  expect(companies.asked).toEqual([]);
});

test("signing out, or stopping AMC, closes the return address and forgets the sign-in", async () => {
  const f = fixture({}), owner = { principalId: `session:LOCAL_USER:${f.owner.userId}`, session: "p235-native-csrf" };
  const { open } = await begin(f);
  await endSignIns(f.workspace, { ...owner, session: "another browser" });
  expect((await row(f)).signIn).toMatchObject({ state: "waiting" });
  await endSignIns(f.workspace, owner);
  await expect(companies.browser(approve(open))).rejects.toThrow();
  expect(await row(f)).not.toHaveProperty("signIn");
  const again = await begin(f);
  await endSignIns(f.workspace);
  await expect(companies.browser(approve(again.open))).rejects.toThrow();
  expect(await row(f)).not.toHaveProperty("signIn");
});

test("the code, the verifier and the key appear in no answer and in no file", async () => {
  const f = fixture(), said: string[] = [];
  for (const name of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, name).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, "write").mockImplementation((chunk) => { said.push(String(chunk)); return true; });
  const secrets = [key];
  for (const answer of [openRouter, (question: Asked) => ({ status: 403, body: question })]) {
    companies.answer = answer;
    const started = await ask(f, { action: "begin", provider: "openrouter", confirmed: true }), back = approve(new URL(started.body.data!.open as string));
    said.push(JSON.stringify([started, await visit(back), await ask(f, { action: "status" }), await ask(f, { action: "status" })]));
    secrets.push(back.searchParams.get("code")!, (JSON.parse(companies.asked.filter(({ method }) => method === "POST").at(-1)!.body) as { code_verifier: string }).code_verifier);
  }
  vi.restoreAllMocks();
  expect(secrets).toHaveLength(5);
  for (const secret of secrets) for (const line of said) expect(line).not.toContain(secret);
  const files = readdirSync(join(process.env.AMC_HOME!, ".."), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  for (const file of files) for (const secret of secrets) expect(readFileSync(file).includes(secret), file).toBe(false);
});
