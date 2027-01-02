/** The key route in a real Studio (compiled code, a real sign-in, its own chat processes). The AI companies are a stand-in. */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { credentialRef } from "../../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { AI_COMPANIES, companyKeyName } from "../../src/llm/aiCompanies.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "../helpers/publicTaskHttpFixture.js";
import { companyStandIn, type CompanyStandIn } from "./companyStandIn.js";

const path = "/api/v1/a4/connections/keys";
let f: PublicTaskFixture, companies: CompanyStandIn;
beforeEach(async () => {
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined);
  f = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  companies = await companyStandIn(undefined, f.base);
}, 300_000);
afterEach(async () => { vi.unstubAllGlobals(); await companies.close(); await f.close(); vi.unstubAllEnvs(); }, 120_000);

const ask = (body: object, identity = "owner") => f.request(path, { body, identity });
/** What the page's list of AIs says about a company. */
async function listed(id: string): Promise<unknown> {
  const { status, body } = await f.request("/api/v1/native-tasks/options?agentId=default");
  expect([status, body.error]).toEqual([200, undefined]);
  return (body.data.providers as { id: string; credential: unknown }[]).find((provider) => provider.id === id)!.credential;
}

test("a key saved on the page connects its company for chats, without a restart", async () => {
  const key = `sk-ant-${randomBytes(24).toString("hex")}`, ref = "ANTHROPIC_API_KEY";
  companies.answer = ({ headers }) => headers["x-api-key"] === key
    ? { body: { data: [{ id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-09-01T00:00:00Z", line: "opus" }], has_more: false } } : { status: 401 };
  expect(await listed("anthropic")).toEqual({ ref, configured: false, source: null });
  const saved = await ask({ action: "save", provider: "anthropic", key });
  expect(saved.body.data).toEqual({ saved: true, test: "accepted", reason: "Anthropic accepts this key." });
  expect(await listed("anthropic")).toEqual({ ref, configured: true, source: "file" });
  expect((await ask({ action: "models", provider: "anthropic" })).body.data).toMatchObject({ suggested: "claude-opus-5-6", complete: true });
  expect((await ask({ action: "remove", provider: "anthropic", confirmed: true })).body.data).toEqual({ saved: false });
  expect(await listed("anthropic")).toEqual({ ref, configured: false, source: null });
  // Only the owner: an operator who may chat, a reader and a stranger get nowhere.
  companies.asked.length = 0;
  for (const identity of ["other", "viewer", "nobody"]) for (const body of [{ action: "status" }, { action: "save", provider: "anthropic", key }])
    expect((await ask(body, identity)).status, identity).toBe(identity === "nobody" ? 401 : 403);
  expect(companies.asked).toEqual([]);
  // Every answer of this test (the receipt), the workspace with its ledger and logs, and AMC's home: no file holds the key.
  const files = readdirSync(f.root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  for (const name of ["http-receipt.json", "evidence.sqlite", basename(process.env.AMC_CREDENTIALS_FILE!)]) expect(files.some((file) => basename(file) === name), name).toBe(true);
  expect(files.filter((file) => readFileSync(file).includes(key))).toEqual([]);
}, 300_000);

test("where the key store cannot be opened, a chat that needs no saved key still runs", async () => {
  const passphrase = join(f.root, "first-workspace-passphrase");
  writeFileSync(passphrase, "the passphrase of another workspace\n", { mode: 0o600 });
  const first = new LocalCredentialsService({ path: process.env.AMC_CREDENTIALS_FILE!, homeDir: process.env.AMC_HOME!, projectDir: null, workspace: null, includeDotenv: false, watch: false,
    env: { AMC_CREDENTIALS_PASSPHRASE_FILE: passphrase } });
  await first.set(credentialRef("MISTRAL_API_KEY"), randomBytes(24).toString("hex"));
  await first.close();
  expect((await ask({ action: "status" })).body.data).toMatchObject({ store: "locked" });
  const chat = async (over: object) => {
    const { status, body } = await f.request("/api/v1/native-tasks", { body: { ...f.input("Say something."), ...over } });
    expect(status, JSON.stringify(body)).toBe(202);
    const { state, error } = await f.settle(body.data.taskId as string);
    const { events } = await f.poll(body.data.taskId as string);
    return { state, error, answered: events.some(({ kind, text }) => kind === "assistant" && text !== "") };
  };
  expect(await chat({ provider: "mistral", model: "mistral-large-4-0" })).toEqual({ state: "failed", answered: false,
    error: expect.stringContaining("This workspace cannot open the keys saved on this computer.") as string });
  expect(await chat({})).toEqual({ state: "idle", error: null, answered: true });
  // The way out in docs/VAULT.md: name the file with the store's own passphrase and start AMC again.
  vi.stubEnv("AMC_CREDENTIALS_PASSPHRASE_FILE", passphrase);
  await f.restart();
  const opened = (await ask({ action: "status" })).body.data as { store: string; companies: { id: string; saved: boolean }[] };
  expect([opened.store, opened.companies.find(({ id }) => id === "mistral")?.saved]).toEqual(["open", true]);
}, 300_000);

test("signing out closes the return address of a sign-in with OpenRouter", async () => {
  const begun = await ask({ action: "begin", provider: "openrouter" });
  expect(begun.status, JSON.stringify(begun.body)).toBe(200);
  const open = new URL(begun.body.data.open as string), back = new URL(open.searchParams.get("callback_url")!);
  back.search = new URLSearchParams({ state: open.searchParams.get("state")!, code: "a-code" }).toString();
  expect((await f.request("/auth/logout", { body: {} })).status).toBe(200);
  await expect(companies.browser(back, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
}, 120_000);
