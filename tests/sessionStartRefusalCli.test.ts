/**
 * `amc agent-loop run` (and native chat, which runs it as a child and prints its stderr) on history that fails
 * authentication: the start refusal shows the code, the fixed next step and the first finding, in words and under
 * --json, and never a host path.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { openLedger } from "../src/ledger/ledger.js";
import { nativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import { sha256Hex } from "../src/utils/hash.js";

describe("agent-loop run on damaged history", () => {
  const originalCwd = process.cwd();
  let root: string, workspace: string, home: string, damaged: string;
  let priorExitListeners: ReturnType<typeof process.listeners>;
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "amc-start-refusal-cli-")));
    workspace = join(root, "workspace"); home = join(root, "home"); mkdirSync(home, { mode: 0o700 });
    vi.stubEnv("AMC_HOME", join(root, "amc-home")); vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    initBudgets(workspace, "default");
    writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
    priorExitListeners = process.listeners("exit");
    process.chdir(workspace);
    expect((await run(["first turn"])).failed).toBe(false);
    const ledger = openLedger(workspace);
    try {
      ledger.startSession({ sessionId: "cli-control", runtime: "unknown", binaryPath: "cli", binarySha256: sha256Hex("cli") });
      damaged = ledger.appendEvidence({ sessionId: "cli-control", runtime: "unknown", eventType: "audit", payload: "control", payloadExt: "txt", inline: true, meta: { auditType: "CLI_CONTROL" } });
      ledger.sealSession("cli-control");
      const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").pluck().get() as string;
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      try { ledger.db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(damaged); } finally { ledger.db.exec(trigger); }
    } finally { ledger.close(); }
  }, 60_000); // setup runs a whole native turn
  afterEach(() => {
    process.chdir(originalCwd);
    for (const listener of process.listeners("exit")) if (!priorExitListeners.includes(listener)) { process.removeListener("exit", listener); listener(0); }
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  async function run(args: string[]) {
    const output: string[] = [], errors: string[] = []; let failed = false;
    const program = new Command().exitOverride();
    registerAgentCommands(program, { log: line => output.push(line), error: line => errors.push(line), fail: () => { failed = true; } });
    await program.parseAsync(["agent-loop", "run", ...args, "--provider", "stub", "--credentials-home", home, "--tools", "none"], { from: "user" });
    return { output, errors, failed };
  }
  const guidance = nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY");

  test("human output names the code, the next step and the first failing row, and no path", async () => {
    const result = await run(["second turn"]);
    expect(result.failed).toBe(true);
    const text = result.errors.join("\n");
    expect(text).toContain(`AMC_EVIDENCE_INTEGRITY: ${guidance.summary}`);
    expect(text).toContain(`Next: ${guidance.nextAction}`);
    expect(text).toContain(`First failure: Event ${damaged} writer signature invalid`);
    expect(text).not.toContain(root);
    expect(text).not.toMatch(/BEGIN [A-Z ]*KEY/);
  });

  test("--json prints one refusal object with the code, the next step and the first failing row, and no path", async () => {
    const result = await run(["second turn", "--json"]);
    expect(result.failed).toBe(true);
    expect(JSON.parse(result.output.at(-1)!)).toEqual({ ok: false, refused: { code: "AMC_EVIDENCE_INTEGRITY", summary: guidance.summary,
      nextAction: guidance.nextAction, firstFailure: `Event ${damaged} writer signature invalid` } });
    // Native chat runs agent-loop run with --json and shows its stderr: the words are there too.
    expect(result.errors.join("\n")).toContain(`First failure: Event ${damaged} writer signature invalid`);
    expect([...result.output, ...result.errors].join("\n")).not.toContain(root);
  });
});
