/**
 * HL-10 on the real `agent-loop run --goal-rounds` path, with nothing mocked: the check plan, its refusals, the
 * `--no-verify-on-stop` path, the three-equal-failures stop and `--goal-hands-off`.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let dir = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "goal-round-checks-cli");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-checks-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-checks-home-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  // The shipped policy runs WRITE_HIGH (the check's bash call) as SIMULATE, which has no exit code: a check reads unavailable.
  permitAgentActions(dir, "default");
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  signChecks(null);
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  for (const root of [dir, home]) rmSync(root, { recursive: true, force: true });
});

function signChecks(command: string | null): void {
  const config = loadToolsConfig(dir);
  const { afterEdits: _drop, ...tools } = config.tools;
  void _drop;
  initToolsConfig(dir, { ...config, tools: { ...tools, allowedTools: [...tools.allowedTools.filter(tool => tool.name !== "delegate"), { name: "delegate", actionClass: "READ_ONLY" }],
    ...(command === null ? {} : { afterEdits: { checks: [{ id: "tests", title: "Workspace tests", command, timeoutMs: 20_000 }] } }) } });
}

async function run(extra: readonly string[]) {
  process.chdir(dir);
  const out: string[] = [], errors: string[] = [], failures: number[] = [], exits: number[] = [];
  const io: AgentLoopCliIo = { log: line => out.push(String(line)), error: line => errors.push(String(line)), fail: () => failures.push(1), exit: code => exits.push(code) };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  try {
    await program.parseAsync(["agent-loop", "run", "make the tests pass", "--provider", "stub", "--credentials-home", home, ...extra], { from: "user" });
  } finally { process.chdir(cwd); }
  const last = out.at(-1);
  let json: Record<string, any> | null = null;
  try { json = last === undefined ? null : JSON.parse(last) as Record<string, any>; } catch { json = null; }
  return { out, errors: errors.join("\n"), failures, exits, json };
}
const goal = (rounds: string, ...extra: string[]) => run(["--tools", "workspace", "--delegate", "--goal-rounds", rounds, "--json", ...extra]);
const goalRows = (sessionId: string) => readNativeSessionEvents(dir, sessionId).map(row => JSON.parse(row.meta_json) as Record<string, unknown>)
  .filter(meta => meta.kind === "native-goal-check");

describe("the check plan of a goal run", () => {
  it("refuses --goal-rounds with no signed checks and no --validate, before any session", async () => {
    const result = await goal("2");
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("--goal-rounds needs a check to stop on");
    expect(result.json).toBeNull();
  });

  it("with --no-verify-on-stop runs as before and says that no check decides it", async () => {
    const result = await goal("2", "--no-verify-on-stop");
    expect(result.errors).toContain("no check decides when these goal rounds are done");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 2, stoppedBy: "max-rounds" });
    expect(goalRows(result.json!.sessionId as string)).toEqual([]);
  }, 60_000);

  it("is done (exit 0) only after every signed check passed, and verify passes", async () => {
    signChecks("true");
    const result = await goal("3");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done", completionVerified: true });
    expect(result.json?.exitCode).toBe(0);
    const sessionId = result.json!.sessionId as string;
    expect(goalRows(sessionId).filter(meta => meta.phase === "round-decision")).toEqual([expect.objectContaining({ round: 1, decision: "complete" })]);
    expect((await verifyAgentRun(dir, sessionId)).integrityOk).toBe(true);
  }, 60_000);

  it("uses the --validate selection when given, and exits 0 on its passing check", async () => {
    const config = join(dir, "checks.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, checks: [{ id: "selected", title: "Selected", command: "true", timeoutMs: 20_000 }] }));
    const result = await goal("3", "--validation-config", config, "--validate", "selected");
    expect(result.errors).not.toContain("--goal-rounds needs a check");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done" });
    expect(result.json?.exitCode).toBe(0);
  }, 60_000);

  it("goes on after a failure and stops failed on the third equal failure, not the second", async () => {
    signChecks("false");
    const result = await goal("6");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 3, stoppedBy: "check-failed", reason: "the same failing check output three rounds running" });
    expect(result.json?.exitCode).toBe(1);
  }, 90_000);

  it("stops unavailable when the check cannot run", async () => {
    signChecks("true");
    // The run's approval mode asks about the shell, and nobody answers in a headless run: the check is denied.
    const result = await goal("3", "--approval-mode", "default");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "check-unavailable" });
    expect(result.json?.exitCode).toBe(1);
  }, 90_000);
});

describe("--goal-hands-off", () => {
  it("is refused without --goal-rounds", async () => {
    const result = await run(["--tools", "workspace", "--goal-hands-off", "tests/a.test.ts"]);
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("--goal-hands-off needs --goal-rounds");
  });

  it.each(["../outside.txt", "/etc/hosts", "tests/*.ts"])("refuses %s", async path => {
    signChecks("true");
    const result = await goal("2", "--goal-hands-off", path);
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("is not a plain relative path inside the workspace");
    expect(result.json).toBeNull();
  });

  it("records the listed files before round 1", async () => {
    signChecks("true");
    const result = await goal("2", "--goal-hands-off", "tests/calc.test.ts", "--goal-hands-off", "README.md");
    expect(result.json?.goalRounds).toMatchObject({ stoppedBy: "done" });
    expect(goalRows(result.json!.sessionId as string).find(meta => meta.phase === "hands-off-snapshot")).toMatchObject({
      paths: { "tests/calc.test.ts": "missing", "README.md": expect.any(String) } });
  }, 60_000);
});
