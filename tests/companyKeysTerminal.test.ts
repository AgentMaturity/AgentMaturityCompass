/**
 * `amc credentials set` and the chat's own question for a key follow the rules of the page (`src/llm/companyKeys.ts`) and
 * use its store. The companies are a stand-in on this computer; every key is made up here and goes nowhere.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as confirmation from "../src/cli-skills-commands.js";
import { registerCredentialsCommands } from "../src/cli-credentials-commands.js";
import { registerModelsCommands } from "../src/cli-models-commands.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { AI_COMPANIES, companyKeyName } from "../src/llm/aiCompanies.js";
import { chatSetupDeps } from "../src/setup/nativeChatSetupIo.js";
import { a4, a4Workspace } from "./a4/a4Harness.js";
import { companyStandIn, type CompanyStandIn } from "./a4/companyStandIn.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";

let companies: CompanyStandIn, root: string, folder: string, home: string;
beforeEach(async () => {
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined); // the developer's own keys stay out
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-key-terminal-")));
  folder = mkdtempSync(join(root, "folder-")); home = mkdtempSync(join(root, "home-"));
  vi.stubEnv("HOME", join(root, "nobody")); vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_VAULT_PASSPHRASE", "terminal test passphrase");
  companies = await companyStandIn(() => ({ body: { data: [] } }));
});
afterEach(async () => { await companies.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); cleanupGovernanceFixtures(); rmSync(root, { recursive: true, force: true }); });

const madeUp = () => randomBytes(24).toString("hex");
/** One command, as a person types it; `key` is what they paste at the question. */
async function amc(key: string | null, ...words: string[]): Promise<{ out: string; err: string; failed: boolean }> {
  const out: string[] = [], err: string[] = [];
  let failed = false;
  const program = new Command();
  registerCredentialsCommands(program, { log: (line) => out.push(line), error: (line) => err.push(line), fail: () => { failed = true; },
    readSecret: async () => { if (key === null) throw new Error("no key was expected"); return key; } });
  const location = words[0] === "ask" ? [] : ["--home", process.env.AMC_HOME!, "--project-dir", folder];
  await program.parseAsync(["credentials", ...words, ...location], { from: "user" });
  if (key !== null) expect([...out, ...err].join("\n")).not.toContain(key);
  return { out: out.join("\n"), err: err.join("\n"), failed };
}
async function stored(ref: string): Promise<string | null> {
  const store = new LocalCredentialsService({ watch: false, projectDir: null, workspace: null, includeDotenv: false });
  try { return store.resolve(credentialRef(ref)); } finally { await store.close(); }
}

test("a company's key is tested with that company first, and the answer says so", async () => {
  const key = madeUp();
  const said = await amc(`${key}\n`, "set", "ANTHROPIC_API_KEY");
  expect([said.failed, said.err]).toEqual([false, ""]);
  expect(said.out).toContain("Anthropic accepts this key.");
  expect(said.out).toContain("Stored ANTHROPIC_API_KEY in ");
  expect(companies.asked.map(({ origin, path, headers }) => [origin + path, headers["x-api-key"]])).toEqual([["https://api.anthropic.com/v1/models", key]]);
  expect(await stored("ANTHROPIC_API_KEY")).toBe(key);
  companies.answer = () => "offline";
  expect(JSON.parse((await amc(madeUp(), "set", "GROQ_API_KEY", "--json")).out)).toEqual({ ref: "GROQ_API_KEY", configured: true, source: "file", writable: true, stored: true,
    test: "not-tested", reason: "AMC could not reach Groq, so the key is not tested yet. Check your internet connection, then test the key again." });
});

test("the question for a key keeps nothing without an answer, and says so in words", async () => {
  const err: string[] = [], fail = vi.fn(), program = new Command();
  registerCredentialsCommands(program, { log: () => {}, error: (line) => err.push(line), fail, readSecret: () => Promise.reject(unanswered()) });
  await program.parseAsync(["credentials", "set", "GROQ_API_KEY", "--home", process.env.AMC_HOME!, "--project-dir", folder], { from: "user" });
  expect([err.join(" "), fail.mock.calls.length]).toEqual([UNANSWERED, 1]);
  expect(await stored("GROQ_API_KEY")).toBeNull();
});

test("a refused key is not kept, the one before it stays, and the way out for another service is named", async () => {
  const first = madeUp();
  await amc(first, "set", "OPENAI_API_KEY");
  companies.answer = () => ({ status: 401 });
  const said = await amc(madeUp(), "set", "OPENAI_API_KEY");
  expect([said.failed, said.out]).toEqual([true, ""]);
  expect(said.err).toContain("OpenAI did not accept this key. Copy it again from your OpenAI account, or make a new one. The key you saved before is still in use.");
  expect(said.err).toContain("If the key is for another service, store it under a name of its own");
  expect(await stored("OPENAI_API_KEY")).toBe(first);
});

test("a key under any other name is stored as it is, and nobody is asked about it", async () => {
  const key = madeUp();
  const said = await amc(key, "set", "MY_GATEWAY_KEY", "--json");
  expect(JSON.parse(said.out)).toEqual({ ref: "MY_GATEWAY_KEY", configured: true, source: "file", writable: true, stored: true });
  expect(companies.asked).toEqual([]);
  expect(await stored("MY_GATEWAY_KEY")).toBe(key);
});

// A wrapped paste or a two-line secret file. The network code's own error repeats the whole header, and a build server keeps that line.
test.each([["xai", "XAI_API_KEY"], ["gemini", "GEMINI_API_KEY"]])("amc models list never prints a key that cannot be sent: %s", async (provider, name) => {
  const said: string[] = [], program = new Command();
  for (const way of ["log", "error"] as const) vi.spyOn(console, way).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
  registerModelsCommands(program);
  for (const inside of ["\n", "\r\n", " ", "\u4e2d"]) {
    const first = madeUp(), second = madeUp();
    vi.stubEnv(name, `${first}${inside}${second}`);
    await program.parseAsync(["models", "list", "--provider", provider], { from: "user" });
    expect([process.exitCode, said.length]).toEqual([1, 1]);
    process.exitCode = undefined;
    const line = said.pop()!;
    for (const part of [first, second]) expect(line).not.toContain(part);
    expect(line).toContain("This is not a whole key. A key is one long word without spaces or line breaks. Nothing was sent.");
  }
  expect(companies.asked).toEqual([]);
});

test("in a folder that holds AMC's own files the key is kept untested, and nothing is sent or written there", async () => {
  folder = root;
  const said = await amc(madeUp(), "set", "MISTRAL_API_KEY");
  expect(said.failed).toBe(false);
  expect(said.out).toContain("AMC cannot check its rules in a folder that holds AMC's own files, such as your home folder, so nothing was sent to Mistral.");
  expect(companies.asked).toEqual([]);
  expect(existsSync(join(root, ".amc"))).toBe(false);
  expect(await stored("MISTRAL_API_KEY")).not.toBeNull();
});

test("the terminal and the page share one store", async () => {
  const f = a4Workspace({ solo: true }); // brings its own AMC home and passphrase
  const page = (body: object) => a4(f.workspace, f.owner, "POST", "/api/v1/a4/connections/keys", body, { local: true });
  const saved = async (id: string) => ((await page({ action: "status" })).body.data!.companies as { id: string }[]).find((row) => row.id === id);
  expect(await saved("deepseek")).toMatchObject({ saved: false });
  await amc(madeUp(), "set", "DEEPSEEK_API_KEY");
  expect(await saved("deepseek")).toMatchObject({ saved: true, from: "file" });
  expect((await page({ action: "save", provider: "mistral", key: madeUp() })).status).toBe(200);
  expect(JSON.parse((await amc(null, "describe", "MISTRAL_API_KEY", "--json")).out)).toMatchObject({ configured: true, source: "file" });
  await amc(null, "unset", "MISTRAL_API_KEY");
  expect(await saved("mistral")).toMatchObject({ saved: false });
});

test("the key a chat asks for in the terminal follows the same rules", async () => {
  const said: string[] = [], deps = chatSetupDeps({ log: (line) => said.push(line) }), key = madeUp();
  const input = (value: string) => ({ ref: "XAI_API_KEY", value, options: { workspace: folder, credentialsHome: home } });
  expect(await deps.storeCredential(input(key))).toBe(join(home, ".credentials.yaml"));
  expect(said).toEqual(["xAI accepts this key."]);
  companies.answer = () => ({ status: 400 });
  await expect(deps.storeCredential(input(madeUp()))).rejects.toThrow("xAI did not accept this key.");
  expect(await stored("XAI_API_KEY")).toBe(key);
});

test("an agent key is checked before storage and changing it needs confirmation", async () => {
  const { keepAgentKey, testCompanyKey } = await import("../src/llm/companyKeys.js");
  const store = new LocalCredentialsService({ watch: false, projectDir: null, workspace: folder, includeDotenv: false });
  const name = "AGENT_SHOP_OPENAI_API_KEY";
  const keep = (value: string | null, confirmed = false) => keepAgentKey(store, folder, "openai", name, value, confirmed);
  try {
    await expect(keep(null)).rejects.toMatchObject({ code: "A4_KEY_MISSING" });
    await expect(keep("bad")).rejects.toMatchObject({ code: "A4_KEY_FORM" });
    await expect(keep("sk-ant-" + madeUp())).rejects.toMatchObject({ code: "A4_KEY_OTHER_COMPANY" });
    expect(companies.asked).toHaveLength(0);
    const first = madeUp();
    expect(await keep(first)).toMatchObject({ test: "accepted", line: name + " https://api.openai.com" });
    await expect(keep(madeUp())).rejects.toMatchObject({ code: "A4_KEY_REPLACE" });
    companies.answer = () => ({ status: 403 });
    await expect(keep(madeUp(), true)).rejects.toMatchObject({ code: "A4_KEY_REFUSED" });
    expect(store.resolve(credentialRef(name))).toBe(first);
    const place = { baseUrl: "https://firm.example.org", keyName: "FIRM_AI_API_KEY", own: true };
    for (const [status, result] of [[401, "refused"], [200, "accepted"], [404, "not-tested"], [503, "not-tested"]] as const) {
      companies.answer = () => ({ status });
      expect(await testCompanyKey(folder, "openai", { place, value: madeUp() })).toMatchObject({ test: result });
    }
    companies.answer = () => ({ status: 401 });
    expect((await testCompanyKey(folder, "gemini", madeUp())).reason).toContain("minute");
    companies.answer = () => ({ status: 400, text: "anthropic-workspace-id" });
    expect((await testCompanyKey(folder, "anthropic", madeUp())).reason).toContain("organization");
    companies.answer = () => "offline";
    expect((await testCompanyKey(folder, "openai", madeUp())).test).toBe("not-tested");
  } finally { await store.close(); }
});

test.each(["set", "ask"])("credentials %s explains which name a tool can use for its own key", async command => {
  const { workspace } = a4Workspace({ solo: true }), original = process.cwd();
  const yes = vi.spyOn(confirmation, "personConfirms").mockResolvedValue(null);
  try {
    process.chdir(workspace);
    const result = command === "ask" ? await amc(null, command, "BW_SESSION", "--from", "own", "/bin/echo", "stand-in")
      : await amc(madeUp(), command, "BW_SESSION");
    expect(result.failed).toBe(true);
    expect(result.err).toContain("this name opens a password store");
    expect(result.err).toContain("--env-ref BW_SESSION=MY_BW_SESSION");
    expect(await stored("BW_SESSION")).toBeNull();
    expect(companies.asked).toEqual([]);
  } finally { process.chdir(original); yes.mockRestore(); }
});
