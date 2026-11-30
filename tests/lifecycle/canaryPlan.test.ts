import { copyFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntiRollbackError } from "../../src/keys/highWater.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { admitNativeSessionAtOpen, NativeUpdatePolicyRefused } from "../../src/lifecycle/admitNativeUpdate.js";
import { CANARY_ASSIGNMENT_AUDIT, canaryArm, changeCanary, planCanary, readCanaryState, type CanaryPlan } from "../../src/lifecycle/canaryPlan.js";
import { revokeNativeUpdateApproval } from "../../src/lifecycle/nativeUpdateApproval.js";
import { canaryDriftReport } from "../../src/lifecycle/trafficDrift.js";
import { driftReportSummaryOf, readLatestDriftReport, recordDriftReport } from "../../src/lifecycle/trafficDriftRecord.js";
import { SessionService } from "../../src/session/sessionService.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { AGENT, cleanupGovernanceFixtures, loginAs } from "../governor/governanceFixture.js";
import { acceptHeadAsPerson } from "../helpers/acceptHeadAsPerson.js";
import { audits, baseline, candidate, owner, planInput, resume, start } from "./canaryFixture.js";
import { manifest } from "./lifecycleFixture.js";
import { operatorTrustHome, workspaceKeyPem } from "../helpers/trustContext.js";

/** HP-42 canary plan, change, assignment and drift properties not covered by shadowCanaryGate.test.ts. */
afterEach(() => {
  cleanupGovernanceFixtures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const attempt = (run: () => unknown): string => { try { run(); return "ok"; } catch (error) { return (error as Error).message; } };
const change = (workspace: string, sessionTokenFile: string, kind: "hold" | "promote" | "rollback", reason: string | null = null) =>
  changeCanary({ workspace, agentId: AGENT, change: kind, automatic: false, sessionTokenFile, reason });

/** Copies the evidence database now; the returned function puts that copy back (an older ledger on the same machine). */
function snapshot(workspace: string, ledger: { close(): void }): () => void {
  const database = join(workspace, ".amc/evidence.sqlite");
  const pool = `ledger:${workspace}:${database}`;
  ledger.close();
  closeSqlitePool(pool);
  copyFileSync(database, `${database}.canary-fixture`);
  return () => { closeSqlitePool(pool); copyFileSync(`${database}.canary-fixture`, database); };
}

describe("canary plan refusals", () => {
  it("refuses a require-suite policy, unsigned evidence and AMC home inside the workspace", async () => {
    const suite = await owner("require-suite", false);
    expect(attempt(() => planCanary(planInput(suite.workspace, suite.tokenFile))))
      .toBe("Version approvals are not requested under a require-suite policy. Use a notify policy for a canary.");
    cleanupGovernanceFixtures();
    const { workspace, tokenFile } = await owner();
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(attempt(() => planCanary(planInput(workspace, tokenFile)))).toBe("A canary requires signed evidence.");
    vi.stubEnv("AMC_NO_SIGN", "0");
    const home = process.env.AMC_HOME;
    vi.stubEnv("AMC_HOME", join(workspace, "inside-home"));
    expect(attempt(() => planCanary(planInput(workspace, tokenFile)))).toBe("Set AMC_HOME outside the workspace before changing a canary.");
    vi.stubEnv("AMC_HOME", home);
    expect(readCanaryState(workspace, AGENT)).toBeNull();
  });

  it("names the option for a value out of range instead of printing a schema error", async () => {
    const { workspace, tokenFile } = await owner();
    const plan = (overrides: Record<string, unknown>) => attempt(() => planCanary(planInput(workspace, tokenFile, overrides)));
    expect(plan({ percent: 0 })).toBe("--percent must be a whole number from 1 to 100.");
    expect(plan({ percent: 101 })).toBe("--percent must be a whole number from 1 to 100.");
    expect(plan({ maxSessions: 0 })).toBe("--max-sessions must be a whole number from 1 to 1000000.");
    expect(plan({ stopConditions: [{ signal: "madeUpRate", maxIncrease: 0.1 }] })).toMatch(/^--stop names a signal AMC does not measure/);
    expect(plan({ shadow: { enabled: true, maxRuns: 100_001, maxTokens: 0 } })).toBe("--shadow-max-runs must be at most 100000 and --shadow-max-tokens at most 1000000000.");
    expect(plan({ durationMs: 91 * 86_400_000 })).toBe("The maximum duration must be more than zero and at most 90 days.");
    expect(readCanaryState(workspace, AGENT)).toBeNull();
  });

  it("refuses a second plan while one is held, and allows a new plan after a rollback", async () => {
    const { workspace, tokenFile } = await owner();
    const first = planCanary(planInput(workspace, tokenFile));
    change(workspace, tokenFile, "hold");
    expect(attempt(() => planCanary(planInput(workspace, tokenFile)))).toBe("This agent has an unfinished canary. Promote it or roll it back first.");
    expect(change(workspace, tokenFile, "rollback").change.status).toBe("rolled-back");
    const second = planCanary(planInput(workspace, tokenFile));
    expect([second.sequence, second.change.status, second.change.plan.planId === first.change.plan.planId]).toEqual([4, "active", false]);
  });
});

describe("hold, promote and roll back need a person", () => {
  it("refuses an agent, a non-owner and a missing session, and records the signed-in owner as the actor", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile));
    const { tokenFile: auditor } = loginAs(workspace, "canary-auditor", ["AUDITOR"]);
    expect(attempt(() => change(workspace, auditor, "hold"))).toBe("Sign in as an owner to manage a canary.");
    expect(attempt(() => change(workspace, join(workspace, "no-such-token"), "promote"))).not.toBe("ok");
    vi.stubEnv("CLAUDECODE", "1");
    expect(attempt(() => change(workspace, tokenFile, "rollback"))).toBe("Rolling back a canary needs a person in owner mode.");
    vi.stubEnv("CLAUDECODE", undefined);
    expect(readCanaryState(workspace, AGENT)?.change.status).toBe("active");
    const held = change(workspace, tokenFile, "hold", "\u001b[31mred");
    expect(held.change).toMatchObject({ actor: held.change.plan.createdBy, automatic: false, reason: "\\u001b[31mred" });
    expect(held.change.actor).not.toBe("amc-automatic");
    expect(readCanaryState(workspace, AGENT)).toMatchObject({ sequence: 2, change: { status: "held", actor: held.change.plan.createdBy } });
  });

  it("re-checks the candidate's version approval before a promote", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile));
    expect(revokeNativeUpdateApproval({ workspace, agentId: AGENT, sessionTokenFile: tokenFile })).toEqual({ revoked: true });
    expect(attempt(() => change(workspace, tokenFile, "promote"))).toBe("The candidate version needs a current version approval before a canary can start.");
    expect(readCanaryState(workspace, AGENT)?.change.status).toBe("active");
    expect(change(workspace, tokenFile, "rollback").change.status).toBe("rolled-back");
  });
});

describe("anti-rollback mark", () => {
  it("refuses an older canary head, and a deleted stream behind the mark, at read and at session open", async () => {
    const { workspace, tokenFile, ledger } = await owner();
    const empty = snapshot(workspace, ledger);
    planCanary(planInput(workspace, tokenFile));
    const planned = snapshot(workspace, { close: () => undefined });
    change(workspace, tokenFile, "hold");
    planned();
    expect(() => readCanaryState(workspace, AGENT)).toThrow(AntiRollbackError);
    const refused = "Canary refused this session. The signed canary record could not be verified. An owner can check it with amc audit monitoring canary status.";
    expect(start(workspace, candidate).result).toBe(refused);
    expect(start(workspace, baseline).result).toBe(refused);
    expect(attempt(() => change(workspace, tokenFile, "rollback"))).not.toBe("ok");
    empty();
    // HP-56: the sessions above moved this machine's head mark, so the emptier ledger is behind it and session start
    // refuses before canary admission runs. A person accepting the older head clears that; the canary's own mark must still refuse.
    expect(() => start(workspace, candidate)).toThrow("Native session start refused: existing history failed authentication.");
    await acceptHeadAsPerson(workspace, "canary fixture: restored the ledger from before the plan on purpose");
    expect(() => readCanaryState(workspace, AGENT)).toThrow(AntiRollbackError);
    expect(start(workspace, candidate).result).toBe(refused);
  });

  it("refuses a canary head whose signed row was altered", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile));
    const db = openLedger(workspace);
    try {
      db.db.exec("DROP TRIGGER protect_evidence_immutable");
      expect(db.db.prepare("UPDATE evidence_events SET meta_json = json_set(meta_json, '$.plan.percent', 1) WHERE session_id LIKE 'native-canary-%'").run().changes).toBe(1);
    } finally { db.close(); }
    expect(() => readCanaryState(workspace, AGENT)).toThrow();
    expect(attempt(() => change(workspace, tokenFile, "promote"))).not.toBe("ok");
  });
});

describe("assignment", () => {
  const plan = (percent: number) => ({ seed: "0".repeat(64), percent } as CanaryPlan);
  const bucket = (id: string) => Number.parseInt(sha256Hex(`${"0".repeat(64)}:${id}`).slice(0, 8), 16) % 10_000;
  const idWithBucket = (target: number) => { for (let i = 0; ; i += 1) if (bucket(`s${i}`) === target) return `s${i}`; };

  it("is deterministic and splits at percent times 100 buckets", () => {
    expect(canaryArm(plan(50), idWithBucket(4_999))).toBe("candidate");
    expect(canaryArm(plan(50), idWithBucket(5_000))).toBe("baseline");
    expect(canaryArm(plan(1), idWithBucket(99))).toBe("candidate");
    expect(canaryArm(plan(1), idWithBucket(100))).toBe("baseline");
    expect(canaryArm(plan(100), idWithBucket(9_999))).toBe("candidate");
    const ids = Array.from({ length: 2_000 }, (_, i) => `x${i}`);
    expect(ids.map(id => canaryArm(plan(30), id))).toEqual(ids.map(id => canaryArm(plan(30), id)));
    const share = ids.filter(id => canaryArm(plan(30), id) === "candidate").length / ids.length;
    expect(Math.abs(share - 0.3)).toBeLessThan(0.05);
  });

  it("refuses the candidate in the baseline arm or before the start, admits other versions, and the refusal is an update policy refusal", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { percent: 1 }));
    const offArm = Array.from({ length: 5 }, () => start(workspace, candidate)).find(run => audits(run.rows, CANARY_ASSIGNMENT_AUDIT)[0]?.assignedArm === "baseline")!;
    expect(offArm.result).toBe("Canary refused this session. This session is assigned to the baseline version. Start it with the baseline version.");
    const other = start(workspace, manifest({ compositionDigest: "a-third-version" }));
    expect([other.result, audits(other.rows, CANARY_ASSIGNMENT_AUDIT)[0]?.ranArm]).toEqual(["admitted", "other"]);
    const writer = new SessionService(workspace);
    writer.open({ agentId: AGENT, harnessVersion: candidate.harnessVersion, compositionDigest: candidate.compositionDigest, policyDigest: candidate.policyDigest });
    let thrown: unknown = null;
    try {
      admitNativeSessionAtOpen({ workspace, agentId: AGENT, manifest: () => candidate, recordUpdate: row => writer.recordProjectedEvidence(row),
        harnessDigest: () => null, sessionId: "fixed-session", priorRows: () => [], now: readCanaryState(workspace, AGENT)!.change.plan.startAt - 1 });
    } catch (error) { thrown = error; } finally { writer.close({ reason: "complete" }); }
    expect(thrown).toBeInstanceOf(NativeUpdatePolicyRefused);
    expect((thrown as Error).message).toBe("Canary refused this session. The canary has not started yet.");
  });

  it("keeps a resumed session's admission only for the version it was admitted on", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { percent: 100 }));
    const onCandidate = start(workspace, candidate);
    const onBaseline = start(workspace, baseline);
    expect(audits(onBaseline.rows, CANARY_ASSIGNMENT_AUDIT).map(meta => [meta.assignedArm, meta.ranArm, meta.decision])).toEqual([["candidate", "baseline", "admit"]]);
    change(workspace, tokenFile, "hold");
    expect(resume(workspace, candidate, onCandidate.rows)).toBe("admitted");
    expect(resume(workspace, candidate, onBaseline.rows)).toBe("Canary refused this session. The canary is on hold, so the candidate version takes no new sessions.");
    change(workspace, tokenFile, "promote");
    const promoted = start(workspace, candidate);
    expect([promoted.result, audits(promoted.rows, CANARY_ASSIGNMENT_AUDIT)]).toEqual(["admitted", []]);
  });
});

describe("drift from verified sessions", () => {
  it("matches Newcombe's worked example and holds the canary with the report that tripped it", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { stopConditions: [{ signal: "turnErrorRate", maxIncrease: 0.1 }] }));
    // Newcombe (1998), example (a): 56/70 against 48/80, method 10 interval 0.0524 to 0.3339.
    expect(start(workspace, candidate, { turns: 56, error: true }).result).toBe("admitted");
    expect(start(workspace, candidate, { turns: 14 }).result).toBe("admitted");
    expect(start(workspace, baseline, { turns: 48, error: true }).result).toBe("admitted");
    expect(start(workspace, baseline, { turns: 32 }).result).toBe("admitted");
    const { report, state } = await canaryDriftReport(workspace, AGENT, "when-tripped");
    const signal = (report.body.signals as { signal: string; subject: readonly number[]; reference: readonly number[]; difference: number; lower: number; upper: number }[])
      .find(row => row.signal === "turnErrorRate")!;
    expect([signal.subject, signal.reference, signal.difference]).toEqual([[56, 70], [48, 80], 0.2]);
    expect(signal.lower).toBeCloseTo(0.0524, 4);
    expect(signal.upper).toBeCloseTo(0.3339, 4);
    expect(state.change).toMatchObject({ status: "held", automatic: true, actor: "amc-automatic",
      evidence: { driftReportSequence: report.recorded!.sequence, reportSha256: report.recorded!.reportSha256, tripped: report.tripped } });
    expect(readLatestDriftReport(workspace, AGENT)?.report.reportSha256).toBe(report.recorded!.reportSha256);
  });

  it("never trips on fewer than 30 and records nothing then, and leaves out a session that does not verify", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { stopConditions: [{ signal: "turnErrorRate", maxIncrease: 0 }] }));
    start(workspace, baseline, { turns: 29 });
    const bad = start(workspace, candidate, { turns: 29, error: true });
    const few = await canaryDriftReport(workspace, AGENT, "when-tripped");
    expect(few.report.body.signals).toContainEqual(expect.objectContaining({ signal: "turnErrorRate", status: "insufficient-data", difference: null }));
    expect([few.report.tripped, few.report.recorded, few.state.change.status, readLatestDriftReport(workspace, AGENT)]).toEqual([[], null, "active", null]);
    start(workspace, baseline, { turns: 1 });
    const tampered = start(workspace, candidate, { turns: 1, error: true });
    const db = openLedger(workspace);
    try {
      db.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable");
      expect(db.db.prepare("UPDATE evidence_events SET meta_json = json_set(meta_json, '$.reason', 'complete') WHERE session_id = ? AND event_type = 'turn/end'")
        .run(tampered.sessionId).changes).toBe(1);
    } finally { db.close(); }
    const after = await canaryDriftReport(workspace, AGENT, "always");
    // The tampered session is left out; the others still verify individually under operator trust and still count.
    expect(after.report.body).toMatchObject({ unverifiedEntries: 2, describe: { subject: { sessions: 1, turns: 29 }, reference: { sessions: 2, turns: 30 } } });
    // A ledger that is not clean never reads as "no data": the canary is held, and the signed report says why (M2-5).
    expect(after.report.body).toMatchObject({ ledgerNotClean: "failed",
      coverage: "ledger not clean: failed; figures cover only sessions that verified individually under operator trust" });
    expect([after.report.tripped, after.state.change.status, bad.result]).toEqual([[{ signal: "ledger-not-clean:failed", difference: 1, maxIncrease: 0 }], "held", "admitted"]);
  });

  it("counts sessions when the monitor key is pinned only by the operator's trust list, never by self-trust", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { stopConditions: [{ signal: "turnErrorRate", maxIncrease: 0 }] }));
    start(workspace, baseline, { turns: 30 });
    start(workspace, candidate, { turns: 30 });
    // The operator's pin moves from the environment to the AMC home trust list: readers must use that trust context.
    const home = operatorTrustHome([{ publicKeyPem: workspaceKeyPem(workspace, "monitor"), purposes: ["ledger-row"] }]);
    cpSync(join(home, "trust"), join(process.env.AMC_HOME!, "trust"), { recursive: true });
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    const report = await canaryDriftReport(workspace, AGENT, "when-tripped");
    expect(report.report.body).toMatchObject({ describe: { subject: { sessions: 1, turns: 30 }, reference: { sessions: 1, turns: 30 } } });
    expect((report.report.body as { ledgerNotClean?: string }).ledgerNotClean).toBeUndefined();
    expect(report.state.change.status).toBe("active");
  });

  it("produces no drift figure under a monitor key the operator did not pin (a swapped key)", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { stopConditions: [{ signal: "turnErrorRate", maxIncrease: 0 }] }));
    start(workspace, baseline, { turns: 30 });
    start(workspace, candidate, { turns: 30 });
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64)); // the operator pinned another key than the one these rows carry
    // Nothing is read under a key the operator did not pin: the canary state itself refuses, so no drift figure is produced.
    await expect(canaryDriftReport(workspace, AGENT, "when-tripped")).rejects.toThrow("re-signed with a substituted key");
    expect(readLatestDriftReport(workspace, AGENT)).toBeNull();
  });
});

describe("tool signals", () => {
  it("compares guard denials and tool shares per action class, and a tool-share stop condition holds the canary", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { stopConditions: [{ signal: "toolShare:WRITE", maxIncrease: 0.5 }] }));
    const tools = (auditType: string, actionClass: string, n: number) => Array.from({ length: n }, () => ({ auditType, actionClass }));
    start(workspace, candidate, { turns: 30, tools: [...tools("TOOL_CALL_DENIED", "WRITE", 20), ...tools("TOOL_CALL_FAILED", "WRITE", 10)] });
    start(workspace, baseline, { turns: 30, tools: tools("TOOL_CALL_ALLOWED", "READ_ONLY", 30) });
    const { report, state } = await canaryDriftReport(workspace, AGENT, "when-tripped");
    const signals = report.body.signals as { signal: string; subject: readonly number[]; reference: readonly number[]; difference: number | null }[];
    const pick = (name: string) => signals.find(row => row.signal === name);
    expect(pick("guardDenialRate")).toMatchObject({ subject: [20, 30], reference: [0, 30] });
    expect(pick("toolFailureRate")).toMatchObject({ subject: [10, 30], reference: [0, 30] });
    expect(pick("toolShare:WRITE")).toMatchObject({ subject: [30, 30], reference: [0, 30], difference: 1 });
    expect(pick("toolShare:READ_ONLY")).toMatchObject({ subject: [0, 30], reference: [30, 30], difference: -1 });
    expect(report.tripped).toEqual([{ signal: "toolShare:WRITE", difference: 1, maxIncrease: 0.5 }]);
    expect(state.change.status).toBe("held");
  });
});

describe("drift report rows", () => {
  it("increments the sequence, refuses unsigned and oversized reports, and parses the summary", async () => {
    const { workspace } = await owner(null);
    const body = { mode: "window", planId: null, tripped: [{ signal: "retryRate" }, { signal: "toolShare:WRITE" }] };
    const first = recordDriftReport(workspace, AGENT, body);
    expect(recordDriftReport(workspace, AGENT, body).sequence).toBe(first.sequence + 1);
    const latest = readLatestDriftReport(workspace, AGENT)!;
    expect(driftReportSummaryOf(latest.report)).toEqual({ mode: "window", planId: null, reportSha256: first.reportSha256, tripped: "retryRate, toolShare:WRITE" });
    expect(driftReportSummaryOf({ ...latest.report, mode: "other" })).toBeNull();
    expect(() => recordDriftReport(workspace, AGENT, { mode: "window", padding: "x".repeat(16 * 1024) }))
      .toThrow("The drift report is too large to sign as one row. Narrow it with --version.");
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(() => recordDriftReport(workspace, AGENT, body)).toThrow("A drift report requires signed evidence.");
    expect(readLatestDriftReport(workspace, AGENT)?.sequence).toBe(2);
    expect(readLatestDriftReport(workspace, "another-agent")).toBeNull();
  });
});
