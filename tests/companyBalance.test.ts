/** What is left at an AI company, with a stand-in for the companies. Every key is made up here and goes nowhere. */
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerUsageCommand } from "../src/cli-usage-commands.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { AI_COMPANIES, companyKeyName } from "../src/llm/aiCompanies.js";
import { companyLeft } from "../src/llm/companyBalance.js";
import { networkNames } from "../src/net/companyNetwork.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { a4Workspace } from "./a4/a4Harness.js";
import { companyStandIn, type CompanyStandIn } from "./a4/companyStandIn.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";

let companies: CompanyStandIn, root: string, folder: string;
beforeEach(async () => {
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined); // the developer's own keys stay out
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-left-")));
  folder = mkdtempSync(join(root, "folder-"));
  vi.stubEnv("AMC_HOME", mkdtempSync(join(root, "home-"))); vi.stubEnv("AMC_CREDENTIALS_FILE", undefined);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_VAULT_PASSPHRASE", "what is left passphrase");
  companies = await companyStandIn();
});
afterEach(async () => { await companies.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); cleanupGovernanceFixtures(); process.exitCode = undefined; rmSync(root, { recursive: true, force: true }); });

const key = () => randomBytes(24).toString("hex");
const openRouter = (data: object) => () => ({ body: { data: { label: "made up", usage_monthly: 2.5, ...data } } });
const deepSeek = (total: string, more: object = {}) => () => ({ body: { is_available: true,
  balance_infos: [{ currency: "CNY", total_balance: total, granted_balance: "10.00", topped_up_balance: "100.00" }], ...more } });

test("OpenRouter: the limit of this key, when it starts again, and a key without a limit", async () => {
  const mine = key();
  companies.answer = openRouter({ limit: 10, limit_remaining: 7.5, limit_reset: "monthly" });
  expect(await companyLeft(folder, "openrouter", mine)).toMatchObject({ known: true, page: "https://openrouter.ai/settings/credits",
    words: "The limit of this key leaves $7.50 of $10.00. It starts again each month. It used $2.50 this month. What your account still has stands on OpenRouter's page." });
  expect(companies.asked.map(({ method, origin, path, headers }) => [method, origin + path, headers.authorization])).toEqual([["GET", "https://openrouter.ai/api/v1/key", `Bearer ${mine}`]]);
  companies.answer = openRouter({ limit: 10, limit_remaining: 0, limit_reset: "a new word" });
  expect((await companyLeft(folder, "openrouter", mine)).words).toMatch(/^The limit of this key leaves \$0\.00 of \$10\.00\. /);
  companies.answer = openRouter({ limit: null, limit_remaining: null });
  expect((await companyLeft(folder, "openrouter", mine)).words).toMatch(/^This key has no limit of its own\. It used \$2\.50/);
});

test("DeepSeek: the money of the account, in its own currency", async () => {
  const mine = key();
  companies.answer = deepSeek("110.00");
  expect(await companyLeft(folder, "deepseek", mine)).toMatchObject({ known: true, words: "Your DeepSeek account has CN¥110.00 left." });
  expect(companies.asked.map(({ origin, path, headers }) => [origin + path, headers.authorization])).toEqual([["https://api.deepseek.com/user/balance", `Bearer ${mine}`]]);
  companies.answer = deepSeek("0.01", { is_available: false });
  expect((await companyLeft(folder, "deepseek", mine)).words).toContain("not enough for another question");
});

test("no number without a clear answer, and no word of the company or the key in the sentence", async () => {
  const mine = key(), secret = `echo ${mine}`;
  for (const [id, answer] of [["openrouter", openRouter({ limit: "10", limit_remaining: 7 })], ["openrouter", openRouter({ limit: 10, limit_remaining: null })],
    ["openrouter", () => ({ text: secret })], ["deepseek", deepSeek("110 yuan")], ["deepseek", deepSeek("1", { balance_infos: [] })]] as const) {
    companies.answer = answer;
    const left = await companyLeft(folder, id, mine);
    expect([left.known, /\d/.test(left.words), left.words.includes(mine)]).toEqual([false, false, false]);
    expect(left.words).toContain("in a form that AMC does not know");
  }
  for (const [answer, words] of [[{ status: 401, text: secret }, "did not accept this key"], [{ status: 503, text: secret }, "its answer was 503"], ["offline", "could not reach OpenRouter"]] as const) {
    companies.answer = () => answer;
    const left = await companyLeft(folder, "openrouter", mine);
    expect(left.known).toBe(false);
    expect(left.words).toContain(words);
    expect(JSON.stringify(left)).not.toContain(mine);
  }
});

test("nothing is asked without a key, with a broken one, where a company does not tell, and while a stop is on", async () => {
  expect((await companyLeft(folder, "openrouter", "two words")).words).toContain("This is not a whole key.");
  expect(await companyLeft(folder, "anthropic", key())).toMatchObject({ known: false, words: "Anthropic does not tell AMC what is left. Its own page shows it." });
  const f = a4Workspace();
  await activateKillSwitch({ workspace: f.workspace, issuedBy: f.owner.userId, scope: { kind: "provider", id: "openrouter" }, mode: "stop_all", reason: "test fixture", incidentId: "left-1" });
  expect((await companyLeft(f.workspace, "openrouter", key())).words).toContain("nothing was sent to OpenRouter");
  expect(companies.asked).toEqual([]);
});

test("amc usage --left asks each company whose key is saved, and refuses what does not go with it", async () => {
  // Start with the network settings of amc so the command shares the test's local company server.
  for (const [name, value] of Object.entries(networkNames(process.env))) vi.stubEnv(name, value);
  const mine = key(), store = new LocalCredentialsService({ watch: false, projectDir: null, workspace: null, includeDotenv: false });
  await store.set(credentialRef("DEEPSEEK_API_KEY"), mine);
  await store.set(credentialRef("ANTHROPIC_API_KEY"), mine);
  await store.close();
  vi.spyOn(process, "cwd").mockReturnValue(folder);
  const out: string[] = [], take = (line: string) => { out.push(line); };
  vi.spyOn(console, "log").mockImplementation(take); vi.spyOn(console, "error").mockImplementation(take);
  const amc = async (...words: string[]) => { out.length = 0; const program = new Command(); registerUsageCommand(program); await program.parseAsync(["usage", ...words], { from: "user" }); return out.join("\n"); };
  companies.answer = deepSeek("110.00");
  const said = await amc("--left");
  expect(said).toContain("Your DeepSeek account has CN¥110.00 left.");
  expect(said).toContain("https://platform.claude.com/settings/billing");
  expect(said).not.toContain("OpenRouter");
  expect(said).not.toContain(mine);
  expect(JSON.parse(await amc("--left", "--json"))).toMatchObject([{ provider: "anthropic", known: false }, { provider: "deepseek", known: true }]);
  const asked = companies.asked.length;
  expect(await amc("--left", "--since", "1d")).toContain("--since does not go with --left");
  expect([process.exitCode, companies.asked.length]).toEqual([1, asked]);
});
