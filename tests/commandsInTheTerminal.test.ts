import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { loadAlertsConfig, signAlertsConfig } from "../src/drift/alerts.js";
import { lockVault, setVaultSecret, unlockVault } from "../src/vault/vault.js";
import { asPerson, cleanupMemoryFixtures } from "./helpers/reasoningMemoryFixture.js";
import { closeFixtures, listen, newWorkspace, tempRoot } from "./residency/egressFixture.js";

const LOADED_MS = 120_000, cwd = process.cwd();
const asked = vi.hoisted(() => ({ answer: async (): Promise<unknown> => ({}) }));
vi.mock("inquirer", () => ({ default: { prompt: () => asked.answer() } }));
let program: Command, workspace = "";
beforeAll(async () => {
  const fatal = await import("../src/runtime/fatalDiagnostic.js");
  vi.spyOn(fatal, "installFatalHandlers").mockImplementation(() => {});
  const parse = vi.spyOn(Command.prototype, "parseAsync").mockImplementationOnce(function (this: Command) {
    program = this;
    return Promise.resolve(this);
  });
  await import("../src/cli.js");
  parse.mockRestore();
}, LOADED_MS);
afterEach(async () => {
  vi.useRealTimers();
  process.chdir(cwd);
  vi.restoreAllMocks();
  lockVault(workspace);
  await closeFixtures();
  cleanupMemoryFixtures();
});
/** The commands as a person uses them, in a workspace of their own. Each one starts with a locked vault, as a new process does. */
function terminal() {
  workspace = newWorkspace(tempRoot(), "own");
  asPerson();
  process.chdir(workspace);
  const said = vi.spyOn(console, "log").mockImplementation(() => {});
  return {
    amc: (...args: string[]) => { lockVault(workspace); return program.parseAsync(args, { from: "user" }); },
    said: () => said.mock.calls.map((fields) => fields.join(" ")).join("\n")
  };
}

test("amc alerts opens the vault with the passphrase of the shell", async () => {
  const { amc, said } = terminal();
  await amc("alerts", "init");
  await amc("alerts", "verify");
  expect(said()).toContain("Alerts signature valid");
  const hook = await listen((_req, res) => { res.writeHead(200).end("ok"); });
  const config = loadAlertsConfig(workspace);
  config.alerts.channels = [{ type: "webhook", name: "team", url: `${hook.url}/webhook`, secretRef: "vault:alerts/team" }];
  unlockVault(workspace, process.env.AMC_VAULT_PASSPHRASE!);
  setVaultSecret(workspace, "alerts/team", "fixture");
  writeFileSync(join(workspace, ".amc", "alerts.yaml"), JSON.stringify(config));
  signAlertsConfig(workspace);
  await amc("alerts", "test");
  expect(said()).toContain("Test alert sent");
  expect(hook.requests).toHaveLength(1);
}, LOADED_MS);

test("the hints of amc compliance report name the agent and the report that it wrote", async () => {
  const { amc, said } = terminal();
  await amc("compliance", "report", "--framework", "SOC2", "--agent", "helper", "--out", "soc2.md");
  const hints = said().slice(said().indexOf("To improve coverage:"));
  expect(said()).toContain("amc adapters run --agent helper ");
  expect(hints).toMatch(/soc2\.md\s+# Each category says there what it still needs/);
  expect(hints).not.toContain("default");
}, LOADED_MS);

test("amc guide --watch asks one look at a time, and Ctrl+C at a question stops it", async () => {
  const { amc, said } = terminal(), ended = new Error("the process ended");
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw ended; });
  let questions = 0, cancel: (() => void) | undefined;
  asked.answer = () => {
    questions += 1;
    return cancel === undefined && questions <= 5 ? Promise.resolve({ level: 0 })
      : new Promise((_resolve, reject) => { cancel = () => reject(Object.assign(new Error("User force closed the prompt with SIGINT"), { name: "ExitPromptError" })); });
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearInterval"] });
  const watching = amc("guide", "--watch", "--watch-interval", "30").then(() => "went on", (error: unknown) => error);
  await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(1_000); expect(questions).toBe(6); }, { timeout: 60_000, interval: 20 });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(questions, "the open question is answered before the next look").toBe(6);
  cancel!();
  expect(await watching).toBe(ended);
  expect(exit).toHaveBeenCalledWith(0);
  expect(said()).toContain("Watch mode stopped.");
}, LOADED_MS);
