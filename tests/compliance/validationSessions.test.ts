import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { collectValidationSessions } from "../../src/compliance/validationSessions.js";
import { buildHarnessRecord, harnessDigest, type WorkspaceHarness } from "../../src/harness/harnessRecord.js";
import { getSigningPublicKeyPem } from "../../src/keys/signingKeys.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

let workspace: string;
let directories: string[];
const subject = "reviewed-agent";
const since = 0;
const suiteSha256 = sha256Hex("synthetic suite");

function fixtureWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-validation-sessions-"));
  directories.push(root);
  initWorkspace({ workspacePath: root, agentId: subject, trustBoundaryMode: "isolated", witnessing: false });
  return root;
}

beforeEach(() => {
  for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-validation-sessions-fixture");
  directories = [];
  workspace = fixtureWorkspace();
});

afterEach(() => {
  for (const root of directories) {
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function collect(agentId = subject) {
  return collectValidationSessions({ workspace, agentId, since, now: Date.now() });
}

function nativeSession(root: string, backend: "sqlite" | "jsonl", agentId: string, sessionId: string, close = true, scope: Record<string, unknown> = {}, runId?: string) {
  const service = new SessionService(root, openSessionEventStore(root, backend));
  try {
    if (runId) service.stampEveryRow({ agentId, caseExecution: {
      casebookId: "eval-suite:fixture-suite", caseId: "fixture-task", caseSha256: suiteSha256, trialId: `${runId}:fixture-task:1`
    } });
    service.open({ sessionId, agentId, harnessVersion: "synthetic-fixture",
      compositionDigest: sha256Hex("fixture composition"), policyDigest: sha256Hex("fixture policy") });
    service.startTurn({ trigger: "user" });
    service.startStep();
    service.recordApproval({ phase: "request", approvalId: "request-1", toolCallId: "tool-1", question: "Review fixture?" });
    service.recordApproval({ phase: "answer", approvalId: "request-1", answer: "deny", answeredBy: "fixture-reviewer",
      approvalRequestId: "apprreq_fixture" });
    service.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { agentId, auditType: "TOOL_CALL_DENIED", denialStage: "guard", ...scope } });
    service.endStep({ stopReason: "end_turn", usage: null });
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    if (close) service.close({ reason: "completed" });
  } finally {
    service.disposeWithoutClosing();
  }
}

function suiteResult(
  root: string, id: string, agentId: string, providerId: string, verdict: "pass" | "fail" | "error" = "pass",
  size = { tasks: 1, criteriaPerTask: 1 }
): string {
  const results = { schema: "amc.eval-results/v1", runId: id, suiteId: "fixture-suite", suiteSha256, agentId, provider: { providerId },
    startedAt: Date.now(), endedAt: Date.now(), attemptsPerTask: 1, graderMode: "confined-or-refused", taskSelection: null,
    tasks: Array.from({ length: size.tasks }, (_, index) => ({
      taskId: index === 0 ? "fixture-task" : `fixture-task-${index}`,
      attempts: [{ attempt: 1, sessionId: "subject-session", outcome: "completed", verdict,
        graders: Array.from({ length: size.criteriaPerTask }, () => ({ type: "exact", status: verdict })) }]
    })),
    summary: { attempts: size.tasks, passes: verdict === "pass" ? size.tasks : 0, errors: verdict === "error" ? size.tasks : 0 } };
  const bytes = JSON.stringify(results, null, 2);
  const meta = { auditType: "EVAL_SUITE_RUN", agentId, runId: id, suiteId: results.suiteId, suiteSha256,
    resultsSha256: sha256Hex(bytes), ...results.summary, trustTier: "OBSERVED" };
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId: `eval-suite-${id}`, runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: suiteSha256 });
    ledger.appendEvidence({ sessionId: `eval-suite-${id}`, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), inline: true, meta });
    ledger.sealSession(`eval-suite-${id}`);
  } finally {
    ledger.close();
  }
  const directory = join(root, ".amc/validation/suite-results");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${id}.json`);
  writeFileSync(path, bytes);
  return path;
}

describe("validation session evidence", () => {
  test.each(["sqlite", "jsonl"] as const)("binds only this agent's sealed %s rows and names each range", backend => {
    nativeSession(workspace, backend, subject, "subject-session");
    nativeSession(workspace, backend, "other-agent", "other-session");
    nativeSession(workspace, backend, subject, "still-open", false);
    const result = collect();
    expect(result.verified.map(({ reference }) => reference.kind)).toEqual(expect.arrayContaining(["session-chain", "guard-denial", "approval", "run-signing"]));
    expect(result.verified.find(({ reference }) => reference.kind === "session-chain")?.reference).toMatchObject({
      id: "subject-session", digestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      facts: { sessionId: "subject-session", firstSequence: 0, lastSequence: 9 }
    });
    expect(JSON.stringify(result.verified)).not.toMatch(/other-session|still-open/);
    expect(result.unverifiable).toContainEqual(expect.objectContaining({ id: "still-open" }));
  });

  test("excludes signed foreign agent, workspace and tenant metadata from the entire matching session", () => {
    nativeSession(workspace, "sqlite", subject, "foreign-workspace", true, { workspaceId: "different-workspace", verified: true });
    nativeSession(workspace, "sqlite", subject, "foreign-tenant", true, { tenantId: "different-tenant", verified: true });
    nativeSession(workspace, "sqlite", subject, "foreign-agent", true, { agentId: "different-agent", verified: true });
    expect(collect().verified).toEqual([]);
    expect(collect().unverifiable.map(ref => ref.id)).toEqual(["foreign-workspace", "foreign-tenant", "foreign-agent"]);
  });

  test("ignores stored verification flags and removes tampered session evidence from the next build", () => {
    nativeSession(workspace, "jsonl", subject, "subject-session");
    const file = join(workspace, ".amc/jsonl/events.jsonl");
    const untouched = readFileSync(file, "utf8");
    expect(collect().verified.map(({ reference }) => reference.kind)).toContain("guard-denial");
    writeFileSync(file, untouched.replace("TOOL_CALL_DENIED", "TOOL_CALL_DENIED_TAMPERED"));
    expect(collect().verified).toEqual([]);
    expect(collect().unverifiable).toContainEqual(expect.objectContaining({ kind: "session-chain" }));
    writeFileSync(file, untouched);
    unlinkSync(file);
    expect(collect().verified).toEqual([]);
  });

  test("records exactly one synthetic tamper check tied to a real verified row without modifying evidence", () => {
    nativeSession(workspace, "jsonl", subject, "subject-session");
    nativeSession(workspace, "jsonl", subject, "second-session");
    const file = join(workspace, ".amc/jsonl/events.jsonl");
    const original = readFileSync(file);
    const tests = collect().verified.map(({ reference }) => reference).filter(ref => ref.kind === "tamper-test");
    expect(tests).toEqual([expect.objectContaining({ outcome: "support",
      digestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      facts: expect.objectContaining({ sessionId: "subject-session", synthetic: true, changedField: "timestamp", alteredRowRejected: true }) })]);
    expect(readFileSync(file)).toEqual(original);
  });

  test("does not trust another workspace's valid suite receipts or result files", () => {
    const foreign = fixtureWorkspace();
    const input = suiteResult(foreign, "d7e57363c2ef4310", subject, "stub");
    const directory = join(workspace, ".amc/validation/suite-results");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "d7e57363c2ef4310.json"), readFileSync(input));
    expect(collect().verified).toEqual([]);
  });

  test("requires an independent pin on a machine that has never committed these workspace keys", () => {
    nativeSession(workspace, "sqlite", subject, "subject-session");
    const pin = sha256Hex(getSigningPublicKeyPem(workspace, "ledger-row"));
    vi.stubEnv("AMC_HOME", join(workspace, "fresh-amc-home"));
    expect(collect().verified).toEqual([]);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", pin);
    expect(collect().verified.map(({ reference }) => reference.kind)).toContain("session-chain");
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
    expect(collect().verified).toEqual([]);
  });

  test("checks the agent in the hashed harness definition as well as the session identity", () => {
    const unreadable = { unreadable: "fixture" };
    const harnessWorkspace: WorkspaceHarness = { amcVersion: "fixture", folderTrust: unreadable, instructionFiles: [], hooks: unreadable,
      skills: [], toolsConfig: unreadable, actionPolicy: null, approvalPolicy: null, budgets: null, compiledPolicy: null,
      managedFloor: unreadable, mcpServers: [], subagents: unreadable, agentResources: unreadable, sandbox: unreadable };
    const own = buildHarnessRecord({ workspace: harnessWorkspace, agentId: subject, run: null });
    const foreign = buildHarnessRecord({ workspace: harnessWorkspace, agentId: "foreign-agent", run: null });
    const service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    try {
      service.open({ agentId: subject, harnessVersion: "fixture", compositionDigest: suiteSha256, policyDigest: suiteSha256 });
      for (const record of [own, foreign]) {
        service.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "HARNESS_RECORD", record, harnessDigest: harnessDigest(record) } });
      }
      service.close({ reason: "completed" });
    } finally { service.disposeWithoutClosing(); }
    const seen = collect();
    expect(seen.verified.filter(({ reference }) => reference.kind === "harness-history").map(({ reference }) => reference.id)).toEqual([harnessDigest(own)]);
    expect(seen.unverifiable).toContainEqual(expect.objectContaining({ kind: "harness-history" }));
  });

  test("names a suite and its grader results only when the sealed digest matches exact file bytes", () => {
    nativeSession(workspace, "jsonl", subject, "subject-session");
    const id = "d7e57363c2ef4310";
    const path = suiteResult(workspace, id, subject, "stub");
    const original = readFileSync(path);
    const results = collect().verified.map(({ reference }) => reference);
    expect(results).toContainEqual(expect.objectContaining({ kind: "suite", id, digestSha256: sha256Hex(original), outcome: "context" }));
    expect(results).toContainEqual(expect.objectContaining({ kind: "suite-criterion", digestSha256: sha256Hex(original),
      facts: expect.objectContaining({ verdict: "pass", taskId: "fixture-task", criterion: 1 }) }));
    expect(results.map(({ kind }) => kind)).not.toContain("workload-history");
    writeFileSync(path, Buffer.concat([original, Buffer.from("\n")]));
    expect(collect().verified.map(({ reference }) => reference.kind)).not.toContain("suite-criterion");
    expect(collect().unverifiable).toContainEqual(expect.objectContaining({ kind: "suite", id }));
    unlinkSync(path);
    const external = join(workspace, "external.json");
    writeFileSync(external, original);
    symlinkSync(external, path);
    expect(collect().unverifiable).toContainEqual(expect.objectContaining({ kind: "suite", id }));
  });

  test("uses the exact case stamp and names the actual failed criterion and its separately verified session", () => {
    const linkedRun = "d7e57363c2ef4310";
    nativeSession(workspace, "sqlite", subject, "subject-session", true, {}, linkedRun);
    suiteResult(workspace, linkedRun, subject, "fixture-provider", "fail");
    suiteResult(workspace, "d7e57363c2ef4311", subject, "fixture-provider");
    const references = collect().verified.map(({ reference }) => reference);
    expect(references.filter(ref => ref.kind === "workload-history")).toEqual([expect.objectContaining({ id: linkedRun, outcome: "violation" })]);
    expect(references).toContainEqual(expect.objectContaining({ kind: "suite-criterion", id: `${linkedRun}:fixture-task:1:1`,
      outcome: "support", facts: expect.objectContaining({ sessionId: "subject-session", verdict: "fail", firstSequence: 0, lastSequence: 9,
        sessionDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }) }));
  });

  test("examines at most 64 suite files and reports receipts outside that limit", () => {
    for (let index = 0; index < 65; index++) {
      suiteResult(workspace, index.toString(16).padStart(16, "0"), subject, "stub");
    }
    const result = collect();
    const reports = result.verified.filter(({ reference }) => reference.kind === "suite");
    expect(reports.length).toBe(64);
    expect(reports.map(({ reference }) => reference.id)).not.toContain("0".repeat(16));
    expect(result.unverifiable.map(ref => ref.kind)).toEqual(["suite", "suite-criterion", "workload-history"]);
    expect(result.unverifiable.every(ref => ref.reason.includes("64 suite receipts") && ref.reason.includes("1 receipt left unchecked"))).toBe(true);
  });

  test("reports a suite whose complete criteria would exceed the cumulative limit", () => {
    const older = "d7e57363c2ef4310";
    const newer = "d7e57363c2ef4311";
    const size = { tasks: 25, criteriaPerTask: 100 };
    suiteResult(workspace, older, subject, "stub", "pass", size);
    suiteResult(workspace, newer, subject, "stub", "pass", size);
    const result = collect();
    expect(result.verified.filter(({ reference }) => reference.kind === "suite").map(({ reference }) => reference.id)).toEqual([newer]);
    expect(result.verified.filter(({ reference }) => reference.kind === "suite-criterion").length).toBe(2500);
    expect(result.unverifiable.map(ref => [ref.kind, ref.id])).toEqual([["suite", older], ["suite-criterion", older], ["workload-history", older]]);
    expect(result.unverifiable.every(ref => ref.reason.includes("4096 suite criteria"))).toBe(true);
  });
});
