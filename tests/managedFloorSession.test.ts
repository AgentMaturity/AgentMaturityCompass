/**
 * HP-22: the floor at session start, folder consent, the unconfined shell, approval exceptions, foreign children, the
 * refused state, and the evidence a session records about the floor it claimed.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
const backend = vi.hoisted(() => ({ seatbelt: { ok: true } as { ok: true } | { ok: false; reason: string } }));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sandbox/seatbeltNativeShell.js")>()),
  seatbeltNativeShell: () => ({ kind: "seatbelt", available: () => backend.seatbelt, run: vi.fn() })
}));

import { agentToolset } from "../src/agent/agentToolset.js";
import { createForeignRunner } from "../src/agent/foreignSubagentRunner.js";
import { managedFloorsRecorded, renderVerifyReport, verifyAgentRun } from "../src/agent/runReport.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { approvalGateFor, type AgentLoopCliIo } from "../src/cli-agent-options.js";
import { openLedger } from "../src/ledger/ledger.js";
import { managedFloorReport, renderManagedFloorReport } from "../src/managed/managedReport.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { childShellReadiness, nativeShellReadiness } from "../src/sandbox/nativeShellGate.js";
import { folderContentVerdict, requireWorkspaceTrust, trustWorkspace, workspaceTrustVerdict } from "../src/security/workspaceTrust.js";
import { governedCallDenial } from "../src/tools/guards/governedCallDecision.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { Command } from "commander";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { installLayer, layer, removeLayer } from "./helpers/managedLayer.js";
import { asPreHp19InitForTest } from "./helpers/trustFolder.js";

const agentId = "floor-agent";
const dirs: string[] = [];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
/** A person's environment: this suite may run under a coding agent, whose markers are left out here. */
const personEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => !AGENT_ENV_MARKERS.includes(name)));
const agentEnv = (): NodeJS.ProcessEnv => ({ ...personEnv(), CLAUDECODE: "1" });
afterEach(() => { removeLayer(); Object.defineProperty(process, "platform", platform); backend.seatbelt = { ok: true }; });
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function workspace(init = true): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-session-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-session-")));
  dirs.push(dir);
  if (init) initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

describe("session start", () => {
  it("refuses AMC_NO_SIGN=1 under signing.required, and allows it with no floor", () => {
    const dir = workspace();
    const env = { ...personEnv(), AMC_NO_SIGN: "1" };
    expect(requireWorkspaceTrust(dir, null, { env }).ok).toBe(true);
    installLayer({ signing: { required: true } });
    const check = requireWorkspaceTrust(dir, null, { env });
    expect(check).toEqual({ ok: false, reason: expect.stringMatching(/managed-floor: signing\.required is true \(acme-eng #7\)/) });
  });

  it("a refused floor blocks session start, governed calls and models, while reading still works", async () => {
    // MUTATION (#13): return null from managedSessionRefusal for a refused floor and the session starts.
    const dir = workspace();
    const ledger = openLedger(dir);
    ledger.startSession({ sessionId: "read-only-session", runtime: "amc", binaryPath: "test", binarySha256: "test" });
    ledger.close();
    installLayer({});
    rmSync(join(layer.dir!, "managed-roots.json"));
    expect(requireWorkspaceTrust(dir, null, { env: personEnv() })).toEqual({ ok: false, reason: expect.stringMatching(/^managed-floor: the organisation floor installed on this machine cannot be used/) });
    expect(governedCallDenial(dir, { name: "fs.read", agentId, actionClass: "READ_ONLY", arguments: {}, requestedMode: "SIMULATE" })?.label).toBe("managed-floor");
    const report = managedFloorReport(dir);
    expect(report.state).toBe("refused");
    expect(renderManagedFloorReport(report)).toMatch(/Reading still works/);
    const verified = await verifyAgentRun(dir, "read-only-session");
    expect(renderVerifyReport(verified)).toMatch(/managed floor {7}no managed floor recorded/);
  });
});

describe("folder consent under folderTrust.requirePersonConsent", () => {
  it("keys made here no longer trust a folder; a person's consent does, an agent's or the environment's does not", () => {
    // MUTATION (#14): ignore requirePersonConsent in workspaceTrustVerdict and the committed-keys folder is trusted.
    const dir = workspace();
    expect(workspaceTrustVerdict(dir)).toMatchObject({ state: "trusted", reason: "committed-keys" });
    installLayer({ folderTrust: { requirePersonConsent: true } });
    expect(workspaceTrustVerdict(dir).state).toBe("first-use");
    expect(requireWorkspaceTrust(dir, null, { env: personEnv() }).ok).toBe(false);
    expect(requireWorkspaceTrust(dir, "env", { env: personEnv() })).toEqual({ ok: false, reason: expect.stringMatching(/managed-floor: folderTrust\.requirePersonConsent is set, so AMC_TRUST_WORKSPACE=1 does not count/) });
    expect(requireWorkspaceTrust(dir, "cli-flag", { env: agentEnv() })).toEqual({ ok: false, reason: expect.stringMatching(/managed-floor: folderTrust\.requirePersonConsent is set, and this process is an agent's/) });
    // `amc trust workspace` records through trustWorkspace: an agent cannot use it under this floor.
    expect(() => trustWorkspace(dir, "command", { env: agentEnv() })).toThrow(/this process is an agent's/);
    const person = requireWorkspaceTrust(dir, "cli-flag", { env: personEnv() });
    expect(person.ok && person.recorded?.by).toBe("cli-flag");
    expect(workspaceTrustVerdict(dir)).toMatchObject({ state: "trusted", reason: "consented" });
  });

  it("a folder with no signer needs a person's consent for the run, and nothing is recorded", () => {
    const dir = workspace(false);
    expect(workspaceTrustVerdict(dir)).toMatchObject({ state: "trusted", reason: "no-signer" });
    installLayer({ folderTrust: { requirePersonConsent: true } });
    expect(requireWorkspaceTrust(dir, null, { env: personEnv() })).toEqual({ ok: false, reason: expect.stringMatching(/a person agrees to run in this folder with --trust-workspace/) });
    expect(requireWorkspaceTrust(dir, "cli-flag", { env: agentEnv() }).ok).toBe(false);
    expect(requireWorkspaceTrust(dir, "cli-flag", { env: personEnv() })).toMatchObject({ ok: true, verdict: { state: "trusted", reason: "no-signer" }, recorded: null });
  });

  it("an initialised folder's own files load only with a consent record", () => {
    const dir = workspace();
    asPreHp19InitForTest(dir);
    expect(folderContentVerdict(dir)).toEqual({ loaded: true, reason: "initialised" });
    installLayer({ folderTrust: { requirePersonConsent: true } });
    expect(folderContentVerdict(dir)).toEqual({ loaded: false, reason: "not-trusted" });
  });
});

describe("the unconfined shell", () => {
  it("is refused at composition when the floor forbids it, for the session and its children", () => {
    // MUTATION (#15): drop the floor check from readinessFor and the opt-in is offered.
    const dir = workspace();
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    backend.seatbelt = { ok: false, reason: "Seatbelt is unavailable here" };
    expect(nativeShellReadiness(dir, "cli-flag")).toMatchObject({ offered: true, decision: "unconfined-opt-in" });
    installLayer({ shell: { allowUnconfined: false } });
    const readiness = nativeShellReadiness(dir, "cli-flag");
    expect(readiness).toMatchObject({ offered: false, decision: "refused", reason: expect.stringMatching(/managed-floor: shell\.allowUnconfined is false \(acme-eng #7\)/) });
    expect(childShellReadiness(dir, readiness).offered).toBe(false);
  });
});

describe("approval exceptions and foreign children", () => {
  it("refuses --approval-exception while the floor lists approval classes", () => {
    const dir = workspace();
    const errors: string[] = [];
    let failed = false;
    const io = { log: () => undefined, error: (line: string) => errors.push(line), fail: () => { failed = true; } } as AgentLoopCliIo;
    writeFileSync(join(dir, "exception.json"), "{}");
    installLayer({ approvals: { requiredClasses: ["WRITE_HIGH"] } });
    expect(approvalGateFor(io, { approveTools: "READ_ONLY", approvalException: join(dir, "exception.json") } as never, { workspace: dir, agentId })).toBeNull();
    expect(failed).toBe(true);
    expect(errors.join("\n")).toMatch(/managed-floor: approvals\.requiredClasses names WRITE_HIGH \(acme-eng #7\).*--approval-exception cannot be used/);
  });

  it("does not start a foreign child while a floor is installed", async () => {
    // MUTATION (#16): drop the floor check from createForeignRunner and the governed env is asked for (the spawn path runs).
    const dir = workspace();
    installLayer({ signing: { required: true } });
    const governedEnv = vi.fn(() => ({ env: {}, lease: "" }));
    const run = createForeignRunner({ workspace: dir, spawn: () => ({ command: "true", args: [] }), governedEnv } as never);
    const result = await run({ continuable: false, goal: "g" } as never);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/managed-floor: an organisation floor is installed \(acme-eng #7\)/) });
    expect(governedEnv).not.toHaveBeenCalled();
  });
});

describe("evidence", () => {
  function actingWorkspace(): string {
    const dir = workspace();
    initApprovalPolicy(dir);
    initBudgets(dir, "default");
    permitAgentActions(dir, agentId);
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
    mkdirSync(join(dir, "workspace"), { recursive: true });
    writeFileSync(join(dir, "workspace", "public.txt"), "fixture");
    const ledger = openLedger(dir);
    ledger.startSession({ sessionId: "evidence-session", runtime: "amc", binaryPath: "test", binarySha256: "test" });
    ledger.close();
    return dir;
  }
  const receipts = (dir: string): EvidenceEvent[] => {
    const ledger = openLedger(dir, { readonly: true });
    try { return ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === "EFFECTIVE_POLICY"); } finally { ledger.close(); }
  };

  it("the receipt names the floor; a floor changed mid-session writes a new receipt; old receipts read as none", async () => {
    // MUTATION (#17): drop the floor digest from the receipt key and the mid-session change writes no second receipt.
    const dir = actingWorkspace();
    const first = installLayer({ signing: { required: true } });
    const toolset = agentToolset({ workspace: dir, agentId, sessionId: "evidence-session" });
    try {
      expect(toolset.registry.guardLabelsFor({ agentId } as never).slice(0, 2)).toEqual(["compiled-policy", "managed-floor"]);
      const call = () => toolset.pipeline.execute({ name: "fs.read", agentId, arguments: { path: "./workspace/public.txt" }, requestedMode: "EXECUTE" });
      expect((await call()).denied).toBeNull();
      installLayer({ signing: { required: true }, shell: { allowUnconfined: false } });
      expect((await call()).denied).toBeNull();
    } finally {
      toolset.close();
    }
    const rows = receipts(dir);
    const floors = rows.map(row => (JSON.parse(row.meta_json) as { managedFloor: { policyId: string; sequence: number; sha256: string; signerKeyIds: string[] } }).managedFloor);
    expect(floors).toHaveLength(2);
    expect(floors[0]).toMatchObject({ policyId: "acme-eng", sequence: 7, signerKeyIds: [first.signatures[0]!.keyId] });
    expect(floors[0]!.sha256).not.toBe(floors[1]!.sha256);
    expect(managedFloorsRecorded(rows)).toHaveLength(2);
    const old = { ...rows[0]!, meta_json: JSON.stringify({ auditType: "EFFECTIVE_POLICY", guardLabels: ["compiled-policy"] }) };
    expect(managedFloorsRecorded([old])).toEqual([]);
  });

  it("an in-process delegated child meets the floor: its write is refused while the same delegation writes with no floor", async () => {
    // Behavioural (review L7): the parent delegates through the stub provider and the child tries fs.write.
    const root = workspace(false);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-child-home-"))); dirs.push(home);
    initWorkspaceWithoutActionPolicy({ workspacePath: root, trustBoundaryMode: "isolated" });
    trustFolderForTest(root);
    initBudgets(root, "default"); writeRuntimeFirewallPolicy({ workspace: root, mode: "observe" });
    const tools = loadToolsConfig(root);
    initToolsConfig(root, { ...tools, tools: { ...tools.tools, allowedTools: [...tools.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
    const childWrite = JSON.stringify({ tool: "fs.write", arguments: { path: "workspace/output/child.txt", content: "written by child" } });
    const delegateCall = JSON.stringify({ tool: "delegate", arguments: { runAs: "writer", goal: childWrite } });
    const target = join(root, "workspace", "output", "child.txt");
    const cwd = process.cwd(); process.chdir(root);
    try {
      const invoke = async () => {
        const out: string[] = [], errors: string[] = [], failures: number[] = [];
        const program = new Command(); program.exitOverride();
        registerAgentCommands(program, { log: line => out.push(line), error: line => errors.push(line), fail: () => failures.push(1) });
        await program.parseAsync(["node", "amc", "agent-loop", "run", delegateCall, "--tools", "workspace", "--delegate", "--credentials-home", home, "--json"]);
        expect(failures, errors.join("\n")).toEqual([]);
      };
      await invoke();
      expect(existsSync(target)).toBe(true);
      rmSync(target);
      installLayer({ tools: { deny: ["fs.write"] } });
      await invoke();
      expect(existsSync(target)).toBe(false);
      const ledger = openLedger(root, { readonly: true });
      try {
        const denials = ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as { auditType?: string; toolName?: string; denialReason?: string })
          .filter(meta => meta.auditType === "TOOL_CALL_DENIED" && meta.toolName === "fs.write");
        expect(denials.map(meta => meta.denialReason)).toContainEqual(expect.stringMatching(/managed-floor: tools\.deny names fs\.write/));
      } finally { ledger.close(); }
    } finally { process.chdir(cwd); }
  }, 120_000);
});
