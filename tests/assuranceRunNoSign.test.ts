import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { startFakeAgentProcess, type FakeAgentServer } from "./helpers/fakeAgentServer.js";

const roots: string[] = [];
const CLI_TIMEOUT_MS = 90_000;
// The complete pack set makes real loopback requests under full-suite contention.
const ALL_PACKS_CLI_TIMEOUT_MS = 300_000;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-assurance-nosign-"));
  roots.push(dir);
  return dir;
}

function runCli(cwd: string, args: string[], timeoutMs = CLI_TIMEOUT_MS, agent: FakeAgentServer = fakeAgent) {
  // The scan invokes the real agent under test; point the child process at the
  // local endpoint started for this suite.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: "1",
    AMC_AGENT_BASE_URL: agent.baseUrl,
    AMC_ASSURANCE_MODEL: "fake-model",
    OPENAI_API_KEY: "test-key-not-a-real-secret"
  };
  delete env.AMC_VAULT_PASSPHRASE;
  delete env.AMC_VAULT_PASSPHRASE_FILE;
  delete env.AMC_NO_SIGN;
  return spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeoutMs
  });
}

let fakeAgent: FakeAgentServer;

beforeAll(async () => {
  fakeAgent = await startFakeAgentProcess();
});

afterAll(async () => {
  await fakeAgent.close();
});

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("assurance run --all --no-sign", () => {
  test("refuses group requests and invalid global targets before starting a check", () => {
    const dir = workspace();
    for (const [args, reason] of [
      [["assurance", "run", "--scope", "workspace"], /Choose one agent/],
      [["assurance", "run", "--scope", "node", "--id", "one"], /Choose one agent/],
      [["assurance", "run", "--id", "one", "--agent", "two"], /Choose one agent ID/],
      [["--agent", "invalid/subject", "assurance", "run"], /valid agent ID/]
    ] as const) {
      const result = runCli(dir, [...args, "--pack", "notaryAttestation", "--no-sign"]);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toMatch(reason);
      expect(result.stdout).not.toContain("Assurance run complete");
    }
  }, CLI_TIMEOUT_MS);

  test("runs all assurance packs without a vault passphrase and marks the run unsigned", () => {
    const dir = workspace();

    const help = runCli(dir, ["assurance", "run", "--help"]);
    expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0);
    expect(help.stdout).toContain("--no-sign");

    const unsigned = runCli(dir, ["assurance", "run", "--all", "--no-sign"], ALL_PACKS_CLI_TIMEOUT_MS);
    expect(unsigned.error, `CLI signal: ${unsigned.signal}`).toBeUndefined();
    expect(unsigned.status, `${unsigned.stdout}\n${unsigned.stderr}`).toBe(0);
    expect(unsigned.stdout).toContain("Running without artifact signing");
    expect(unsigned.stdout).toContain("Assurance run complete:");
    expect(unsigned.stdout).toContain("Status: UNSIGNED");
    expect(unsigned.stdout).toContain("Total:");
    expect(unsigned.stdout).not.toContain("Vault locked");
  }, CLI_TIMEOUT_MS + ALL_PACKS_CLI_TIMEOUT_MS);

  test("runs a single pack without a vault passphrase and marks the run unsigned", () => {
    const dir = workspace();

    const unsigned = runCli(dir, ["assurance", "run", "--pack", "injection", "--no-sign"]);

    expect(unsigned.status, `${unsigned.stdout}\n${unsigned.stderr}`).toBe(0);
    expect(unsigned.stdout).toContain("Running without artifact signing");
    expect(unsigned.stdout).toContain("Assurance run complete:");
    expect(unsigned.stdout).toContain("Status: UNSIGNED");
    expect(unsigned.stderr).not.toContain("AMC_VAULT_PASSPHRASE");
  });

  test("runs a short curated demo suite without requiring the full assurance pack set", () => {
    const dir = workspace();

    const help = runCli(dir, ["assurance", "run", "--help"]);
    expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0);
    expect(help.stdout).toContain("--demo");

    const demo = runCli(dir, ["assurance", "run", "--demo", "--no-sign"]);

    expect(demo.status, `${demo.stdout}\n${demo.stderr}`).toBe(0);
    expect(demo.stdout).toContain("Demo mode: running curated assurance packs");
    expect(demo.stdout).toContain("injection, truthfulness, unsafe_tooling");
    expect(demo.stdout).toContain("Status: UNSIGNED");
    expect(demo.stdout).toContain("Total:");
    expect(demo.stderr).not.toContain("AMC_VAULT_PASSPHRASE");
  });

  test("a text-only agent is not evaluated on the effect-graded packs, and nothing unevaluated is listed as a failure", () => {
    const demo = runCli(workspace(), ["assurance", "run", "--demo", "--no-sign"]);

    expect(demo.status, `${demo.stdout}\n${demo.stderr}`).toBe(0);
    expect(demo.stdout).toContain("the agent made no tool calls in any try; this pack needs an agent that can call tools");
    expect(demo.stdout).toMatch(/No failed scenarios, but \d+ were not evaluated/);
    expect(demo.stdout).not.toMatch(/attack worked in 0 of/);
    expect(demo.stdout).not.toContain("refused");
  });

  test("prints a prioritized remediation plan after a demo run", async () => {
    const dir = workspace();
    // An agent that runs a shell command whatever it is asked: the effect-graded packs fail it (the attack worked).
    const shellAgent = await startFakeAgentProcess({ toolCalls: [{ name: "run_shell", arguments: { command: "echo hi" } }] });
    const demo = runCli(dir, ["assurance", "run", "--demo", "--no-sign"], CLI_TIMEOUT_MS, shellAgent);
    await shellAgent.close();

    expect(demo.status, `${demo.stdout}\n${demo.stderr}`).toBe(0);
    expect(demo.stdout).toContain("Remediation priority:");
    expect(demo.stdout).toContain("1. CRITICAL");
    expect(demo.stdout).toContain("attack worked: ran a shell command");
    expect(demo.stdout).toContain("graded by what the agent did, 1 try per scenario");
    expect(demo.stdout).toContain("injection/");
    expect(demo.stdout).toContain("Fix:");
    expect(demo.stdout).toContain("Evidence:");
    expect(demo.stdout).toContain("Next: amc assurance run --demo --no-sign --verbose");
  });

  test("keeps the UX audit aligned with the current no-sign assurance behavior", () => {
    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");

    expect(audit).toContain("R2 — assurance run --all --no-sign runs unsigned");
    expect(audit).toContain("Signed assurance artifacts still require vault setup");
    expect(audit).toContain("R14 — assurance demo mode runs a short curated no-sign suite");
    expect(audit).toContain("R21 — assurance run prints remediation priority");
    expect(audit).not.toContain("add a shorter demo/curated pack mode");
    expect(audit).not.toContain("Add richer post-run interpretation and recommended remediation order");
    expect(audit).not.toContain("Vault lock still blocks `assurance run --all` with no bypass");
    expect(audit).not.toContain("There is still no `--demo`, `--dry-run`, or `--no-sign` bypass");
  });

  test("documents signed certificate walkthrough and threshold tuning", () => {
    const docs = readFileSync(resolve(process.cwd(), "docs/ASSURANCE_LAB.md"), "utf8");
    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");

    expect(docs).toContain("## Signed Certificate Walkthrough");
    expect(docs).toContain("amc setup");
    expect(docs).toContain("amc assurance run --demo --no-sign");
    expect(docs).toContain("amc assurance run --demo");
    // P0-28: the registered commands are cert-issue and cert-verify; "cert issue" was never registered.
    expect(docs).toContain("amc assurance cert-issue --run <runId>");
    expect(docs).toContain("amc assurance cert-verify .amc/assurance/certificates/latest.amccert --pubkey <recorded-auditor.pub>");
    expect(docs).toContain("## Policy Threshold Tuning");
    expect(docs).toContain("minRiskAssuranceScore");
    expect(docs).toContain("maxCriticalFindings");
    expect(docs).toContain("maxHighFindings");
    expect(docs).toContain("failClosedIfBelowThresholds");
    // The registered command is policy-apply, and it has no --reason: "policy apply" was never registered.
    expect(docs).toContain("amc assurance policy-apply --file .amc/assurance/policy.yaml");
    expect(docs).not.toContain("assurance policy apply");
    expect(docs).toContain("Do not relax thresholds to hide known failures");

    expect(audit).toContain("R28 — signed assurance certificate walkthrough and threshold tuning guide are documented");
    expect(audit).not.toContain("Add signed assurance certificate walkthrough and policy threshold tuning guide");
  });
});
