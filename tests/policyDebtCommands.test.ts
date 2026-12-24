import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "./helpers/reasoningMemoryFixture.js";

const cwd = process.cwd();
let workspace = "";
afterEach(() => {
  process.chdir(cwd);
  process.exitCode = 0;
  vi.restoreAllMocks();
  lockVault(workspace);
  cleanupMemoryFixtures();
});

/** The real command program in a workspace of its own. It returns what a command printed; a refusal is thrown. */
async function commands(): Promise<(...args: string[]) => Promise<string>> {
  workspace = memoryWorkspace();
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  vi.stubEnv("AMC_NO_AUTO_REBUILD", "1");
  vi.stubEnv("NO_COLOR", "1");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  process.chdir(workspace);
  const fatal = await import("../src/runtime/fatalDiagnostic.js");
  vi.spyOn(fatal, "installFatalHandlers").mockImplementation(() => {});
  const registration: { program?: Command } = {};
  const parse = vi.spyOn(Command.prototype, "parseAsync").mockImplementationOnce(function (this: Command) {
    registration.program = this;
    return Promise.resolve(this);
  });
  await import("../src/cli.js");
  parse.mockRestore();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  return async (...args) => {
    output.mockClear();
    await registration.program!.parseAsync(args, { from: "user" });
    return output.mock.calls.map(fields => fields.join(" ")).join("\n");
  };
}

test("the waiver commands read the end like the API does, and list what ended in this workspace", async () => {
  const run = await commands();
  const waiver = ["policy-debt-add", "--requirement", "two-person-auth", "--justification", "pilot", "--expires"];
  const entry = ["debt-add", "--type", "exception", "--reason", "pilot", "--expiry"];
  for (const command of [waiver, entry]) {
    expect(await run(...command, "2099-01-31")).toContain("Expires: 2099-01-31T00:00:00.000Z");
    const lasts = Date.parse(/Expires: (\S+)/.exec(await run(...command, "7d"))![1]!) - Date.now();
    expect(Math.round(lasts / 3_600_000)).toBe(168);
    for (const value of ["soon", "5", "0d", "2020-01-31", "2099-02-30"])
      await expect(run(...command, value), `${command[0]} ${value}`).rejects.toThrow(/such as 7d.* date in the future, such as \d{4}-\d{2}-\d{2}/);
  }
  const { registerPolicyDebt, resetPolicyCanaryState } = await import("../src/governor/policyCanary.js");
  registerPolicyDebt({ agentId: "default", waivedRequirement: "ended", justification: "over", expiresTs: Date.now() - 1_000, createdBy: "operator" }, workspace);
  resetPolicyCanaryState(); // the next command is a process of its own
  const listed = await run("policy-debt-list", "--all");
  expect(listed).toContain("Active policy debt for default: 4");
  expect(listed).toMatch(/Expired: 1\n.*: ended$/);
}, 300_000);
