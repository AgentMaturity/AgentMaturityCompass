/** `amc models list`, the list for people: every company with a key and every program that runs here, against a stand-in. */
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerModelsCommands } from "../src/cli-models-commands.js";
import { AI_COMPANIES, companyKeyName } from "../src/llm/aiCompanies.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { companyStandIn, type Asked, type CompanyStandIn } from "./a4/companyStandIn.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { a4Workspace, type A4Workspace } from "./a4/a4Harness.js";

let companies: CompanyStandIn, f: A4Workspace, key: string, home: string;
const claude = { id: "claude-opus-5-5", display_name: "Claude Opus 5.5", line: "opus", lifecycle: "active", capabilities: { image_input: { supported: true } } };
const answer = ({ origin }: Asked) => origin === "https://api.anthropic.com" ? { body: { data: [claude, { ...claude, id: "claude-old", display_name: "Claude Old", lifecycle: "deprecated" }] } }
  : origin === "http://127.0.0.1:11434" ? { body: { models: [{ name: "qwen3:4b", details: { format: "gguf" } }] } } : "offline" as const;

beforeEach(async () => {
  key = randomBytes(24).toString("hex");
  home = mkdtempSync(join(realpathSync(tmpdir()), "amc-my-ais-"));
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined);
  f = a4Workspace({ solo: true });
  companies = await companyStandIn(answer);
});
afterEach(async () => { await companies.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); process.exitCode = undefined; cleanupGovernanceFixtures(); });

async function list(...args: string[]): Promise<string> {
  const program = new Command(), said: string[] = [];
  registerModelsCommands(program);
  for (const way of ["log", "error"] as const) vi.spyOn(console, way).mockImplementation((...parts: unknown[]) => { said.push(parts.join(" ")); });
  vi.spyOn(process, "cwd").mockReturnValue(f.workspace);
  await program.parseAsync(["models", "list", "--credentials-home", home, ...args], { from: "user" });
  return said.join("\n");
}
const origins = () => [...new Set(companies.asked.map(({ origin }) => origin))].sort();
const LOCAL = ["http://127.0.0.1:11434", "http://127.0.0.1:1234", "http://127.0.0.1:8000", "http://127.0.0.1:9931"];

test("every company with a key and every program here, with price, size, pictures and end; nobody else is asked", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", key); vi.stubEnv("TOGETHER_API_KEY", key); vi.stubEnv("MISTRAL_API_KEY", key);
  const said = await list();
  expect(said).toContain("claude-opus-5-5  $4 in, $20 out \u00b7 reads 1,000,000 tokens at once \u00b7 looks at pictures");
  expect(said).toMatch(/claude-old .*its end is announced/);
  expect(said).toContain("Ollama, on this computer\n  qwen3:4b");
  expect(said).toContain("Where no price stands, AMC does not know it.");
  expect(said).toContain("AMC has no list of models for Together. Type the name of the model as Together writes it.");
  expect(said).toContain("AMC could not read the list of models from Mistral.");
  expect(said).toContain("Not running on this computer: LM Studio, vLLM, llama.cpp.");
  expect(said).not.toContain(key);
  expect(origins()).toEqual([...LOCAL, "https://api.anthropic.com", "https://api.mistral.ai"].sort());
  expect(process.exitCode).toBeUndefined();
});

test("words narrow the list, --provider narrows whom AMC asks, and --json gives all of it to a program", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", key);
  const opus = await list("OPUS", "anthropic");
  expect([opus.includes("claude-opus-5-5"), opus.includes("claude-old"), opus.includes("qwen3")]).toEqual([true, false, false]);
  expect(await list("nothing-like-it")).toContain('No AI here fits "nothing-like-it".');
  companies.asked.length = 0;
  expect(await list("--provider", "Ollama")).toContain("qwen3:4b");
  expect(origins()).toEqual(["http://127.0.0.1:11434"]);
  const all = JSON.parse(await list("--json")) as { provider: string; models: { id: string }[]; silent: boolean }[];
  expect(all.map(({ provider, models, silent }) => [provider, models.length, silent])).toEqual([["anthropic", 2, false], ["ollama", 1, false], ["lmstudio", 0, true], ["vllm", 0, true], ["llamacpp", 0, true]]);
});

test("a named company without a key, and a named program that does not run, say what to do", async () => {
  expect(await list("--provider", "openai")).toContain("AMC has no key from OpenAI yet. Add one: amc credentials set OPENAI_API_KEY");
  expect(process.exitCode).toBe(1);
  expect(await list("--provider", "azure-openai")).toContain("AMC has no list of models for Azure OpenAI.");
  expect(await list("--provider", "lmstudio")).toContain("LM Studio does not answer on this computer at http://127.0.0.1:1234.");
  companies.answer = () => "offline";
  expect(await list()).toContain("No AI can answer yet.");
});

test("the emergency stop holds: no company is asked, and the list says why", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", key);
  await activateKillSwitch({ workspace: f.workspace, issuedBy: f.owner.userId, scope: { kind: "provider", id: "anthropic" }, mode: "stop_all", reason: "list test fixture", incidentId: "ais-1" });
  expect(await list()).toContain("An emergency stop (kill switch) is on in this workspace, so nothing was sent to Anthropic.");
  expect(origins()).not.toContain("https://api.anthropic.com");
});
