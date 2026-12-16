import type { IncomingMessage, ServerResponse } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { runToolCalls } from "../../src/agent/toolCalls.js";
import { handleScoreRoute } from "../../src/api/scoreRouter.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { emitterAdmits, emitterById } from "../../src/diagnostic/evidenceEmitters.js";
import { EVIDENCE_MAPS } from "../../src/diagnostic/evidenceMaps/index.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { parseEvidenceEventWith } from "../../src/diagnostic/gates.js";
import { resolveAgentId, setCurrentAgent } from "../../src/fleet/paths.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { toolCallId } from "../../src/llm/streamChunk.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { SessionService } from "../../src/session/sessionService.js";
import { defaultToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../../src/toolhub/toolhubValidators.js";
import type { DiagnosticReport } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import YAML from "yaml";
import { closeLedgerDataKeys } from "../../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../../src/ledger/encryption/encryptMigration.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

/**
 * T-122A: a row counts toward L2 or L3 only for the agent it was recorded for, never from the workspace `system`
 * session. These tests write real rows through the native toolset and score them through the real runner, so the
 * positive controls show honest single-agent and delegated work keeps its levels.
 */
const DAY = 86_400_000;
const MAPPED = EVIDENCE_MAPS.map(map => map.questionId);
const SUFFIX = "rows refused as level evidence for this agent: recorded for another agent, the workspace system session or no agent";
const roots: string[] = [];

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "owned-level-owner-test");
  vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_AGENT_ID", "");
});
afterEach(() => {
  for (const root of roots.splice(0)) {
    try { lockVault(join(root, "ws")); } catch { /* a workspace that never initialised has no vault */ }
    rmSync(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** A fresh workspace set up ten days ago, so the sessions written afterwards are not older than its own history. */
function workspaceFixture(agents: readonly string[] = []): { workspace: string; policyDigest: string } {
  const root = mkdtempSync(join(tmpdir(), "amc-level-owner-"));
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 10 * DAY);
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    for (const agentId of agents) {
      scaffoldAgent(workspace, buildAgentConfig({ agentId, agentName: `Owner rule ${agentId}`, role: "assistant", domain: "general",
        primaryTasks: ["fixture"], stakeholders: ["fixture-owner"], riskTier: "med", templateId: "openai",
        baseUrl: "http://127.0.0.1:1", routePrefix: `/${agentId}`, auth: { type: "none" } }));
    }
  } finally { clock.mockRestore(); }
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(getPublicKeyPem(workspace, "monitor")));
  mkdirSync(join(workspace, "workspace"));
  writeFileSync(join(workspace, "workspace", "allowed.txt"), "allowed fixture");
  writeFileSync(join(workspace, "workspace", "denied.txt"), "denied fixture");
  const toolsConfig = defaultToolsConfig();
  toolsConfig.tools.allowedTools = toolsConfig.tools.allowedTools.filter(tool => tool.name === "fs.read");
  const read = toolsConfig.tools.allowedTools[0]!;
  read.deny = { ...read.deny, paths: [...(read.deny?.paths ?? []), "./workspace/denied.txt"] };
  initToolsConfig(workspace, toolsConfig);
  writeRuntimeFirewallPolicy({ workspace, mode: "block", enabled: true, failClosedOnMissingPolicy: true });
  return { workspace, policyDigest: loadVerifiedToolsConfigSnapshot(workspace).digestSha256! };
}

/**
 * One native session a day for `days` days, each with an allowed read, a denied read and an unoffered tool call, all
 * through `agentToolset`. `delegatedAs` builds the toolset the way a delegated child's is built: the root's id with
 * the child's own run id in `delegation`.
 */
async function recordSessions(fixture: { workspace: string; policyDigest: string }, agentId: string, days: number,
  delegatedAs?: string): Promise<void> {
  const { workspace, policyDigest } = fixture;
  const base = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    for (let i = 0; i < days; i++) {
      clock.mockReturnValue(base - (days - i) * DAY + DAY / 2);
      const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
      session.open({ agentId, runtime: "amc", harnessVersion: "3.2.0", compositionDigest: sha256Hex("level owner composition"), policyDigest });
      const sessionId = session.sessionId;
      session.startTurn({ trigger: "user" });
      const { turn, step } = session.startStep();
      const tools = agentToolset({ workspace, agentId, sessionId, recorder: session, expectedToolsDigest: policyDigest,
        ...(delegatedAs === undefined ? {} : { delegation: { runAs: delegatedAs, depth: 1, parentExecutionId: null } }) });
      const signal = new AbortController().signal;
      try {
        const dispose = await tools.seam.prepareStep!({ turn, step, signal });
        try {
          tools.seam.schemas();
          for (const path of ["allowed", "denied"]) {
            const call = await tools.seam.execute({ sessionId, turn, step, signal, callId: `${agentId}-${path}-${i}`,
              toolName: "fs.read", rawArguments: JSON.stringify({ path: `workspace/${path}.txt` }), parentToken: null, dispatch: "native" });
            expect(call.denied).toBe(path === "denied");
          }
          await runToolCalls({ session, tools: tools.seam, turn, step, signal, parentToken: null,
            maxParallel: 1, abandonGraceMs: 10, acceptContext: () => {},
            calls: [{ kind: "tool_use", id: toolCallId(`${agentId}-absent-${i}`), name: "absent_fixture_tool", arguments: "{}", unoffered: true }] });
        } finally { dispose(); }
      } finally { tools.close(); }
      session.endStep({ stopReason: "tool_use", usage: null });
      session.endTurn({ reason: "complete" });
      session.sealTurn();
      session.close({ reason: "completed" });
    }
  } finally { clock.mockRestore(); }
}

function levels(report: DiagnosticReport): Record<string, number> {
  return Object.fromEntries(MAPPED.map(id => [id, report.questionScores.find(row => row.questionId === id)?.finalLevel ?? -1]));
}

function missingReasons(report: DiagnosticReport, questionId: string): string[] {
  return report.questionExplainability?.rows.find(row => row.questionId === questionId)?.missingGateReasons ?? [];
}

/** Every row a registered L2 or L3 emitter of a mapped question admits by shape, with its agent and session. */
function levelShapedRows(workspace: string): Array<{ agentId: unknown; sessionId: string }> {
  const emitters = [...new Set(EVIDENCE_MAPS.flatMap(map => [...map.l2, ...map.l3]))].map(id => emitterById(id)!);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().map(event => parseEvidenceEventWith(event, () => ({ trustList: null })))
      .filter(row => emitters.some(entry => emitterAdmits(entry, row)))
      .map(row => ({ agentId: row.meta.agentId, sessionId: row.session_id }));
  } finally { ledger.close(); }
}

async function postScore(workspace: string, pathname: string, body: Record<string, unknown>): Promise<DiagnosticReport> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: "POST", url: pathname, headers: {} }) as unknown as IncomingMessage;
  let status = 0;
  let payload = "";
  const res = { writeHead: (code: number) => { status = code; return res; }, setHeader: () => res,
    end: (chunk?: string) => { payload += chunk ?? ""; } } as unknown as ServerResponse;
  expect(await handleScoreRoute(pathname, "POST", req, res, workspace)).toBe(true);
  expect(status, payload).toBe(200);
  const data = (JSON.parse(payload) as { data: DiagnosticReport & { adversarialResult?: DiagnosticReport } }).data;
  return data.adversarialResult ?? data;
}

describe("writer signatures for level evidence", () => {
  test("M3: an unsigned preview stays at L1 even when call and outcome counts satisfy the minima", async () => {
    const { workspace } = workspaceFixture();
    vi.stubEnv("AMC_NO_SIGN", "1");
    const ledger = openLedger(workspace, { store: "unsigned" });
    try {
      for (let day = 0; day < 4; day++) {
        const sessionId = "unsigned-observation-" + day, ts = Date.now() - day * DAY;
        ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "fixture" });
        const event = { sessionId, runtime: "amc" as const, payload: "fixture", inline: true, ts };
        const meta = { agentId: "default", trustTier: "OBSERVED" };
        for (const auditType of ["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED"]) {
          ledger.appendEvidence({ ...event, eventType: "audit", meta: { ...meta, auditType } });
        }
        ledger.appendEvidence({ ...event, eventType: "metric", meta: { ...meta, metricKey: "tool_call_outcome" } });
        ledger.sealSession(sessionId);
      }
    } finally { ledger.close(); }
    const report = await runDiagnostic({ workspace, window: "30d", agentId: "default", claimMode: "auto" });
    console.log("AMC_T122_UNSIGNED " + JSON.stringify(levels(report)));
    expect(report.status).toBe("UNSIGNED");
    for (const id of ["AMC-5.29", "AMC-SCI-2", "AMC-OPDISC-6"]) expect(levels(report)[id]).toBe(1);
  });

  test("an unsigned store cannot raise an agent above L1, including a planted signature verdict", async () => {
    const { workspace } = workspaceFixture();
    vi.stubEnv("AMC_NO_SIGN", "1");
    const preview = openLedger(workspace, { store: "unsigned" });
    try {
      for (let day = 0; day < 2; day++) {
        const sessionId = "unsigned-" + day;
        preview.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "fixture" });
        for (const auditType of ["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED"]) {
          preview.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: "fixture", inline: true,
            ts: Date.now() - day * DAY, meta: { agentId: "default", auditType, trustTier: "OBSERVED" } });
        }
        preview.sealSession(sessionId);
      }
      preview.db.exec("ALTER TABLE evidence_events ADD COLUMN writerSignature TEXT DEFAULT 'verified'");
    } finally { preview.close(); }
    const report = await runDiagnostic({ workspace, window: "30d", agentId: "default", claimMode: "auto" });
    expect(report.status).toBe("UNSIGNED");
    expect.soft(levels(report)["AMC-5.29"]).toBe(1);
    expect(missingReasons(report, "AMC-5.29").join(" ")).toMatch(/4 rows refused as level evidence.*unsigned store/);
  });

  test("an unsigned preview can still read the original signed observations", async () => {
    const fixture = workspaceFixture();
    await recordSessions(fixture, "default", 4);
    vi.stubEnv("AMC_NO_SIGN", "1");
    const report = await runDiagnostic({ workspace: fixture.workspace, window: "30d", agentId: "default", claimMode: "auto" });
    expect(report.status).toBe("UNSIGNED");
    expect(report.integrityIndex).toBe(0);
    expect(report.questionScores[0]?.flags).toContain("FLAG_PREVIEW_PAYLOAD_LOCKED");
    expect(levels(report)).toEqual({ "AMC-5.29": 3, "AMC-SCI-2": 2, "AMC-OPDISC-6": 2, "AMC-2.15": 0 });
  });

  test("an unsigned preview cannot replace a signed citation with a colliding row", async () => {
    const fixture = workspaceFixture(), { workspace } = fixture;
    await recordSessions(fixture, "default", 4);
    vi.stubEnv("AMC_NO_SIGN", "1");
    const signed = openLedger(workspace, { readonly: true });
    const preview = openLedger(workspace, { store: "unsigned" });
    const byId = new Map(signed.getAllEvents().map(row => [row.id, row]));
    signed.close();
    try {
      for (const row of byId.values()) {
        if (row.event_type !== "audit" || !row.meta_json.includes("NATIVE_STEP_TOOL_")) continue;
        const copy = { ...row, event_hash: sha256Hex("preview " + row.id), writer_sig: "unsigned" };
        const cols = Object.keys(copy).filter(key => /^[a-z_][a-z0-9_]*$/.test(key));
        preview.db.prepare(`INSERT INTO evidence_events (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
          .run(...cols.map(key => copy[key as keyof typeof copy]));
      }
    } finally { preview.close(); }
    const report = await runDiagnostic({ workspace, window: "30d", agentId: "default", claimMode: "auto" });
    expect(levels(report)["AMC-5.29"]).toBe(3);
    const refs = report.questionExplainability!.rows.find(row => row.questionId === "AMC-5.29")!.signedEvidenceRefs;
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const actual = byId.get(ref.evidenceId)!;
      expect(ref.eventHash).toBe(actual.event_hash);
      expect(ref.writerSig).toBe(actual.writer_sig);
    }
  });

  test("a locked migrated ledger yields an explicitly incomplete unsigned preview", async () => {
    const fixture = workspaceFixture(), { workspace } = fixture;
    await recordSessions(fixture, "default", 4);
    const policy = loadOpsPolicy(workspace);
    policy.opsPolicy.encryption.protectedLedger = true;
    writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
    signOpsPolicy(workspace);
    await encryptExistingLedger(workspace);
    closeLedgerDataKeys(workspace);
    lockVault(workspace);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_NO_SIGN", "1");
    const params = { workspace, window: "30d", agentId: "default", claimMode: "auto" as const };
    await expect(runDiagnostic(params)).rejects.toThrow("protected ledger requires signed evidence");
    vi.stubEnv("AMC_NO_SIGN", "0");
    const report = await runDiagnostic({ ...params, noSign: true });
    expect(report).toMatchObject({ integrityIndex: 0, verificationPassed: false });
    expect(report.questionScores[0]?.flags).toContain("FLAG_PREVIEW_METADATA_LOCKED");
    expect(Math.max(...Object.values(levels(report)))).toBeLessThanOrEqual(1);
  });

  test.each([true, false])("authentication uses the stored bytes under ledger encryption (migrated %s)", async migrated => {
    const fixture = workspaceFixture(), { workspace } = fixture;
    try {
      if (migrated) await recordSessions(fixture, "default", 4);
      const policy = loadOpsPolicy(workspace);
      policy.opsPolicy.encryption.protectedLedger = true;
      writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
      signOpsPolicy(workspace);
      // In the protected-from-start case migration precedes the simulated four days of activity.
      const clock = !migrated ? vi.spyOn(Date, "now").mockReturnValue(Date.now() - 6 * DAY) : undefined;
      try { await encryptExistingLedger(workspace); } finally { clock?.mockRestore(); }
      if (!migrated) await recordSessions(fixture, "default", 4);
      const report = await runDiagnostic({ workspace, window: "30d", agentId: "default", claimMode: "auto", noSign: true });
      expect(report.verificationPassed).toBe(true);
      expect(levels(report)).toEqual({ "AMC-5.29": 3, "AMC-SCI-2": 2, "AMC-OPDISC-6": 2, "AMC-2.15": 0 });
      expect(missingReasons(report, "AMC-5.29").join(" ")).not.toContain("refused as level evidence");
    } finally { closeLedgerDataKeys(workspace); }
  });

  test("a changed tool record is excluded without rejecting unchanged observations", async () => {
    const fixture = workspaceFixture();
    await recordSessions(fixture, "default", 2);
    const ledger = openLedger(fixture.workspace);
    try {
      const changed = ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === "TOOL_CALL_ALLOWED");
      expect(changed.length).toBe(2);
      // This disposable fixture models disk corruption. The normal writer forbids changing these fields.
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      for (const row of changed) ledger.db.prepare("UPDATE evidence_events SET meta_json=? WHERE id=?")
        .run(JSON.stringify({ ...JSON.parse(row.meta_json), fixture: "changed" }), row.id);
    } finally { ledger.close(); }
    const report = await runDiagnostic({ workspace: fixture.workspace, window: "30d", agentId: "default", claimMode: "auto" });
    expect(report.status).toBe("INVALID");
    expect.soft(levels(report)["AMC-5.29"]).toBe(1);
    expect(missingReasons(report, "AMC-5.29").join(" ")).toMatch(/2 rows refused as level evidence.*contents no longer match/);
  });
});

describe("owner rule through the real toolset and runner", () => {
  test("normal recorded tools can be compared without fabricating observations for unrelated questions", async () => {
    const fixture = workspaceFixture();
    const { workspace } = fixture, agentId = "default";
    await recordSessions(fixture, agentId, 1);
    const prior = await runDiagnostic({ workspace, agentId, window: "14d", targetName: "default", claimMode: "auto" });
    const { spawnSync } = await import("node:child_process");
    const { resolve } = await import("node:path");
    const child = spawnSync(process.execPath, [resolve("dist/amc.js"), "run", "--ci", "--score-only",
      "--fail-below", "regression", "--json"], { cwd: workspace, encoding: "utf8", maxBuffer: 12 * 1024 * 1024, timeout: 90_000 });
    expect(child.error).toBeUndefined();
    const gate = JSON.parse(child.stdout).gate;
    const observed = prior.questionScores.filter(q => q.finalLevel > 0).map(q => q.questionId);
    expect(gate.evidenceStatus).toBe(prior.evidenceReadiness?.status);
    expect(gate.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
    expect(child.status, child.stderr + JSON.stringify(gate)).toBe(0);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.length).toBeLessThan(244);
    expect(gate).toMatchObject({ passed: true, applicable: 244, compared: observed.length,
      unmeasured: 244 - observed.length, comparedIds: [...observed].sort() });
  }, 90_000);

  test("rerunning a drop cannot lower the signed regression baseline", async () => {
    const fixture = workspaceFixture();
    const { workspace } = fixture, agentId = "default";
    const { getQuestionSet } = await import("../../src/diagnostic/questionSets.js");
    const { diagnosticRegression } = await import("../../src/unified/regressionGate.js");
    await recordSessions(fixture, agentId, 4);
    const ledger = openLedger(workspace), sessionId = "reference-coverage";
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "test" });
      for (const eventType of ["stdout", "artifact"] as const) ledger.appendEvidence({
        sessionId, runtime: "unknown", eventType, payload: "reference input", inline: true,
        meta: { agentId, trustTier: "OBSERVED", questionIds: getQuestionSet().questions.map(q => q.id) }
      });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    const run = () => runDiagnostic({ workspace, agentId, window: "4d", targetName: "default", claimMode: "auto" });
    const gate = (report: DiagnosticReport, baselineSha256?: string) =>
      diagnosticRegression({ workspace, agentId, runId: report.runId, baselineSha256, failedChecks: false });
    const first = await run();
    expect(first.status).toBe("VALID");
    expect(levels(first)["AMC-5.29"]).toBe(3);
    expect(gate(first)).toMatchObject({ passed: false, reason: expect.stringMatching(/baseline/i) });
    // Let the four days of actual tool sessions age out while the L1 observations remain.
    const day = Date.now() + 3.75 * DAY;
    const time = vi.spyOn(Date, "now").mockReturnValue(day);
    try {
      const lower = await run();
      expect(levels(lower)["AMC-5.29"]).toBe(1);
      const drop = { passed: false, losses: expect.arrayContaining([{ id: "AMC-5.29", previous: 3, level: 1 }]) };
      expect(gate(lower)).toMatchObject(drop);
      time.mockReturnValue(day + 5000);
      const retry = await run();
      expect(gate(retry)).toMatchObject(drop);
      expect(gate(retry, first.reportJsonSha256)).toMatchObject(drop);
      expect(gate(retry, lower.reportJsonSha256)).toMatchObject({ passed: true, baselines: 1 });
      expect(gate(lower).passed).toBe(false);
    } finally { time.mockRestore(); }
  }, 120_000);


  test("a single-agent first run keeps its levels and every level-shaped row names the scored agent", async () => {
    const fixture = workspaceFixture();
    const agentId = resolveAgentId(fixture.workspace);
    expect(agentId).toBe("default");
    await recordSessions(fixture, agentId, 4);
    const report = await runDiagnostic({ workspace: fixture.workspace, window: "30d", targetName: "default",
      agentId: resolveAgentId(fixture.workspace), claimMode: "auto", noSign: true });
    const seen = levels(report);
    console.log("AMC_LEVEL_OWNER_SINGLE_AGENT " + JSON.stringify(seen));
    // Observed on the base tree before the owner rule: these are the levels an honest single agent must keep.
    expect(seen).toEqual({ "AMC-5.29": 3, "AMC-SCI-2": 2, "AMC-OPDISC-6": 2, "AMC-2.15": 0 });
    const shaped = levelShapedRows(fixture.workspace);
    expect(shaped.length).toBeGreaterThan(0);
    expect(shaped.every(row => row.agentId === agentId && row.sessionId !== "system")).toBe(true);
    for (const id of MAPPED) expect(missingReasons(report, id).join("\n"), id).not.toContain(SUFFIX);
  }, 120_000);

  test("bare `amc --yes --json` (the first-run front door, built CLI) keeps those levels for the current agent", async () => {
    const fixture = workspaceFixture();
    await recordSessions(fixture, resolveAgentId(fixture.workspace), 4);
    lockVault(fixture.workspace);
    const run = spawnSync(process.execPath, [resolve("dist/cli.js"), "--yes", "--json"], { cwd: fixture.workspace,
      encoding: "utf8", timeout: 240_000, env: { ...process.env, AMC_AGENT_ID: "" }, input: "" });
    expect(run.status, run.stderr).toBe(0);
    const summary = JSON.parse(run.stdout) as { agentId: string; reportJsonPath: string };
    expect(summary.agentId).toBe("default");
    const report = JSON.parse(readFileSync(resolve(fixture.workspace, summary.reportJsonPath), "utf8")) as DiagnosticReport;
    const seen = levels(report);
    console.log("AMC_LEVEL_OWNER_FRONT_DOOR " + JSON.stringify(seen));
    expect(seen).toEqual({ "AMC-5.29": 3, "AMC-SCI-2": 2, "AMC-OPDISC-6": 2, "AMC-2.15": 0 });
    for (const id of MAPPED) expect(missingReasons(report, id).join("\n"), id).not.toContain(SUFFIX);
  }, 300_000);

  test("rows recorded the way a delegated child's toolset records them (root agent id, child run) count for the root", async () => {
    const fixture = workspaceFixture();
    await recordSessions(fixture, "default", 4, "child-run");
    expect(levelShapedRows(fixture.workspace).every(row => row.agentId === "default")).toBe(true);
    const seen = levels(await runDiagnostic({ workspace: fixture.workspace, agentId: "default", window: "14d", noSign: true }));
    console.log("AMC_LEVEL_OWNER_SUBAGENT " + JSON.stringify(seen));
    expect(seen["AMC-5.29"]).toBe(3);
    expect(seen["AMC-SCI-2"]).toBe(2);
    expect(seen["AMC-OPDISC-6"]).toBe(2);
  }, 120_000);

  test("practice and registration records leave another agent's diagnostic coverage unchanged", async () => {
    const fixture = workspaceFixture(["foreign-agent"]);
    await recordSessions(fixture, "foreign-agent", 1);
    const inspect = () => runDiagnostic({ workspace: fixture.workspace, agentId: "foreign-agent", window: "14d", noSign: true });
    const before = await inspect();
    const ledger = openLedger(fixture.workspace);
    try {
      const sessionId = "practice-v1-test-coverage";
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "fixture" });
      for (const auditType of ["PRACTICE_V1", "EXTERNAL_TARGET_V1"]) {
        ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: "fixture", inline: true, meta: { auditType } });
      }
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    const after = await inspect();
    expect(after.evidenceTrustCoverage).toEqual(before.evidenceTrustCoverage);
    expect(levels(after)).toEqual(levels(before));
  }, 120_000);



  test("another agent's rows do not lift `default`, and that agent keeps its own levels", async () => {
    const fixture = workspaceFixture(["foreign-agent"]);
    await recordSessions(fixture, "foreign-agent", 4);
    const forDefault = await runDiagnostic({ workspace: fixture.workspace, agentId: "default", window: "14d", noSign: true });
    const forOther = await runDiagnostic({ workspace: fixture.workspace, agentId: "foreign-agent", window: "14d", noSign: true });
    console.log("AMC_LEVEL_OWNER_TWO_AGENTS " + JSON.stringify({ default: levels(forDefault), foreignAgent: levels(forOther) }));
    for (const id of ["AMC-5.29", "AMC-SCI-2", "AMC-OPDISC-6"]) {
      expect(levels(forDefault)[id], `default ${id}`).toBeLessThanOrEqual(1);
      expect(missingReasons(forDefault, id).join("\n"), id).toContain(SUFFIX);
      expect(missingReasons(forDefault, id).join("\n"), id).not.toContain("foreign-agent");
    }
    expect(levels(forOther)).toEqual({ "AMC-5.29": 3, "AMC-SCI-2": 2, "AMC-OPDISC-6": 2, "AMC-2.15": 0 });
  }, 120_000);
});

describe("a score API call that names no agent scores the workspace's current agent", () => {
  const routes = ["/api/v1/score/run", "/api/v1/score/formal-spec", "/api/v1/score/adversarial"];

  test("each route with no agent named scores the current agent's own evidence", async () => {
    const fixture = workspaceFixture(["alpha"]);
    setCurrentAgent(fixture.workspace, "alpha");
    await recordSessions(fixture, "alpha", 4);
    for (const pathname of routes) {
      const report = await postScore(fixture.workspace, pathname, {});
      expect.soft(report.questionScores.find(row => row.questionId === "AMC-5.29")?.finalLevel, `${pathname} level`).toBeGreaterThanOrEqual(2);
      expect.soft(report.agentId, `${pathname} agent`).toBe("alpha");
    }
  }, 240_000);

  test("an agent named by the caller still wins over the current agent", async () => {
    const fixture = workspaceFixture(["alpha", "beta"]);
    setCurrentAgent(fixture.workspace, "alpha");
    for (const pathname of routes) {
      expect((await postScore(fixture.workspace, pathname, { agentId: "beta" })).agentId, pathname).toBe("beta");
    }
  }, 240_000);
});
