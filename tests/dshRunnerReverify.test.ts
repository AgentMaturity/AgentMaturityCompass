// AMC-1520: the DSH runner re-hashes the approved launch files at the last
// point before spawn. A write between launch preparation and spawn must stop
// the run before any child starts. Studio liveness is the only stubbed seam;
// the workspace, signed adapter profile, ledger and child process are real.
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as childProcess from "node:child_process";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { adaptersConfigureCli } from "../src/adapters/adapterCli.js";
import { runAdapterCommand } from "../src/adapters/adapterRunner.js";
import { Ledger, openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";

const hooks = vi.hoisted(() => ({ afterPrepare: undefined as (() => void) | undefined }));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, spawn: vi.fn(real.spawn) };
});
vi.mock("../src/adapters/deepseekHarnessLaunch.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/adapters/deepseekHarnessLaunch.js")>();
  return {
    ...real,
    prepareDeepseekHarnessLaunch: (input: Parameters<typeof real.prepareDeepseekHarnessLaunch>[0]) => {
      const prepared = real.prepareDeepseekHarnessLaunch(input);
      hooks.afterPrepare?.();
      return prepared;
    }
  };
});
vi.mock("../src/studio/studioSupervisor.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/studio/studioSupervisor.js")>(),
  studioStatus: () => ({ running: true, vaultUnlocked: true,
    state: { host: "127.0.0.1", gatewayPort: 9, proxyPort: 9, dashboardPort: 9 } as never })
}));

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
let workspace = "";
let entry = "";

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "dsh-reverify-synthetic-test-passphrase");
  workspace = mkdtempSync(join(tmpdir(), "amc-dsh-reverify-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  entry = join(workspace, "runtime.mjs");
  writeFileSync(entry, "if (process.argv.includes('--version')) console.log('0.1.3-alpha.2');\n");
  const launch = join(workspace, "launch.json");
  writeFileSync(launch, JSON.stringify({ executable: { path: process.execPath, sha256: sha(process.execPath) }, entrypoint: { path: entry, sha256: sha(entry) } }));
  adaptersConfigureCli({ workspace, agentId: "default", adapterId: "deepseek-harness", route: "/openai", model: "fixture-model", mode: "SUPERVISE", launchConfig: launch });
  vi.mocked(childProcess.spawn).mockClear();
});
afterEach(() => {
  hooks.afterPrepare = undefined;
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

const runtimeSpawns = () => vi.mocked(childProcess.spawn).mock.calls.filter(([, args]) => (args as string[] | undefined)?.[0] === entry);
const run = () => runAdapterCommand({ workspace, agentId: "default", adapterId: "deepseek-harness", command: ["one task"] });

describe("AMC-1520 adapterRunner.ts — DSH launch files are re-verified at spawn", () => {
  test("an approved file changed after preparation and before spawn rejects the run and never spawns", async () => {
    hooks.afterPrepare = () => appendFileSync(entry, "// changed after approval\n");
    await expect(run()).rejects.toThrow("DSH approved launch artifact changed; review and reconfigure its signed hash before running.");
    expect(runtimeSpawns()).toHaveLength(0);
    // The refused run is recorded and sealed, so the workspace ledger still verifies.
    expect(verifyLedgerIntegrity(workspace)).toMatchObject({ ok: true, errors: [] });
    const ledger = openLedger(workspace);
    try {
      const events = ledger.getAllEvents();
      expect(events.some(row => row.event_type.startsWith("agent_process_"))).toBe(false);
      const refusal = events.filter(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "ADAPTER_LAUNCH_REFUSED");
      expect(refusal).toHaveLength(1);
      expect(JSON.parse(refusal[0]!.meta_json)).toMatchObject({ spawnObserved: false, refused: "dsh_launch_changed" });
    } finally { ledger.close(); }
  });
  test.each(["agent_process_started", "agent_stdout"])("a failed %s write stops the command and fails the run", async eventType => {
    const write = Ledger.prototype.appendEvidence;
    const writer = vi.spyOn(Ledger.prototype, "appendEvidence").mockImplementation(function (this: Ledger, input) {
      if (input.eventType === eventType) throw Error("fixture recorder unavailable");
      return write.call(this, input);
    });
    try {
      await expect(run()).rejects.toThrow("fixture recorder unavailable");
      const ledger = openLedger(workspace);
      try {
        const exit = ledger.getAllEvents().filter(row => row.event_type === "agent_process_exited");
        expect(exit).toHaveLength(1);
        expect(JSON.parse(exit[0]!.meta_json)).toMatchObject({ spawnObserved: true, recordingFailed: true });
      } finally { ledger.close(); }
      expect(verifyLedgerIntegrity(workspace).ok).toBe(true);
    } finally { writer.mockRestore(); }
  });
  test("a missing runtime after final verification seals a refusal without process output", async () => {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => actual.spawn(join(workspace, "missing-executable")));
    await expect(run()).rejects.toThrow(/launch/i);
    const ledger = openLedger(workspace);
    try {
      const processEvents = ledger.getAllEvents().filter(row => ["agent_process_started", "agent_stdout",
        "agent_stderr", "agent_process_exited"].includes(row.event_type));
      expect(processEvents).toHaveLength(0);
      const refusal = ledger.getAllEvents().filter(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "ADAPTER_LAUNCH_REFUSED");
      expect(refusal).toHaveLength(1);
      expect(JSON.parse(refusal[0]!.meta_json)).toMatchObject({
        spawnObserved: false, exitCode: null, refused: "adapter_launch_failed"
      });
    } finally { ledger.close(); }
    expect(verifyLedgerIntegrity(workspace).ok).toBe(true);
  });
  test("untouched approved files spawn the runtime once", async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(runtimeSpawns()).toHaveLength(1);
    expect(verifyLedgerIntegrity(workspace).ok).toBe(true);
  });
});
