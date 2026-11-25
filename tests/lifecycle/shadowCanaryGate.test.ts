import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { admitNativeSessionAtOpen } from "../../src/lifecycle/admitNativeUpdate.js";
import {
  admittedEarlier, CANARY_ASSIGNMENT_AUDIT, CANARY_SHADOW_AUDIT, canaryArm, canaryChangeOf, canaryStreamExists, candidateRefusal, changeCanary,
  describeCanaryRows, isShadowSession, planCanary, readCanaryState
} from "../../src/lifecycle/canaryPlan.js";
import { removeNativeUpdatePolicy } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { canaryDriftReport, windowDriftReport } from "../../src/lifecycle/trafficDrift.js";
import { readLatestDriftReport } from "../../src/lifecycle/trafficDriftRecord.js";
import { manifestDigest } from "../../src/lifecycle/versionManifest.js";
import { SessionService } from "../../src/session/sessionService.js";
import { AGENT, cleanupGovernanceFixtures, loginAs } from "../governor/governanceFixture.js";
import { audits, baseline, candidate, owner, planInput, start } from "./canaryFixture.js";

/**
 * HP-42 canary gate and drift around shadow runs: plan and change refusals, the candidate arm, assignment rows that
 * shadow sessions never write, the session lines `session show` prints, and the drift reports that can hold a canary.
 */

afterEach(() => {
  cleanupGovernanceFixtures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("planning and changing a canary", () => {
  it("refuses plans that are incomplete, ungranted or under the wrong policy", async () => {
    const { workspace, tokenFile } = await owner("notify", false);
    const plan = (overrides: Record<string, unknown> = {}) => { try { planCanary(planInput(workspace, tokenFile, overrides)); return "planned"; } catch (error) { return (error as Error).message; } };
    expect(plan({ percent: undefined })).toBe("Give --percent, --max-sessions or both.");
    expect(plan({ candidateVersionDigest: manifestDigest(baseline) })).toBe("The candidate and baseline versions must differ.");
    expect(plan({ durationMs: 0 })).toBe("The maximum duration must be more than zero and at most 90 days.");
    expect(plan()).toBe("The candidate version needs a current version approval before a canary can start.");
    expect(canaryStreamExists(workspace, AGENT)).toBe(false);
    vi.stubEnv("CLAUDECODE", "1");
    expect(plan()).toBe("Planning a canary needs a person in owner mode.");
  });

  it("refuses without a notify policy and for a non-owner", async () => {
    const none = await owner(null);
    expect(() => planCanary(planInput(none.workspace, none.tokenFile))).toThrow("A canary needs a signed notify update policy, so each session records its version.");
    const { tokenFile: auditor } = loginAs(none.workspace, "canary-auditor", ["AUDITOR"]);
    expect(() => planCanary(planInput(none.workspace, auditor))).toThrow("Sign in as an owner to manage a canary.");
    cleanupGovernanceFixtures();
    const block = await owner("block", false);
    expect(() => planCanary(planInput(block.workspace, block.tokenFile))).toThrow(/cannot run under a block update policy yet/);
  });

  it("holds, promotes and rolls back only from the allowed states", async () => {
    const { workspace, tokenFile } = await owner();
    expect(() => changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: null })).toThrow("This agent has no canary.");
    planCanary(planInput(workspace, tokenFile));
    expect(canaryStreamExists(workspace, AGENT)).toBe(true);
    expect(() => planCanary(planInput(workspace, tokenFile))).toThrow("This agent has an unfinished canary. Promote it or roll it back first.");
    expect(() => changeCanary({ workspace, agentId: AGENT, change: "promote", automatic: true, reason: null, evidence: { driftReportSequence: 1, reportSha256: "a".repeat(64), tripped: [] } })).toThrow("Only a hold can be automatic.");
    expect(() => changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: null, expectedSequence: 99 }))
      .toThrow("The canary changed after the drift report was read.");
    expect(changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: "look\nagain" }).change).toMatchObject({ status: "held", reason: "look\\nagain" });
    expect(() => changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: null })).toThrow("A canary that is held cannot be changed with hold.");
    const promoted = changeCanary({ workspace, agentId: AGENT, change: "promote", automatic: false, sessionTokenFile: tokenFile, reason: null });
    expect(promoted.change.status).toBe("promoted");
    expect(canaryChangeOf(promoted.change)).toEqual(promoted.change);
    expect(canaryChangeOf({ schema: "other" })).toBeNull();
    expect(() => changeCanary({ workspace, agentId: AGENT, change: "rollback", automatic: false, sessionTokenFile: tokenFile, reason: null })).toThrow(/promoted cannot be changed with rollback/);
  });
});

describe("the candidate gate at session open", () => {
  it("assigns sessions, refuses the candidate when held, and never refuses the baseline", async () => {
    const { workspace, tokenFile } = await owner();
    expect(start(workspace, candidate).result).toBe("admitted"); // no canary: inert
    planCanary(planInput(workspace, tokenFile, { maxSessions: 1 }));
    const first = start(workspace, candidate);
    expect(first.result).toBe("admitted");
    expect(audits(first.rows, CANARY_ASSIGNMENT_AUDIT).map(meta => [meta.assignedArm, meta.ranArm, meta.decision])).toEqual([["candidate", "candidate", "admit"]]);
    expect(admittedEarlier(first.rows, readCanaryState(workspace, AGENT)!.change.plan.planId, manifestDigest(candidate))).toBe(true);
    expect(isShadowSession(first.rows)).toBe(false);
    expect(describeCanaryRows(first.rows)).toEqual([expect.stringMatching(/^Canary canary_[a-f0-9]{24}: assigned candidate, ran candidate version sha256:[a-f0-9]{64} · admitted$/)]);
    expect(start(workspace, candidate).result).toBe("Canary refused this session. The canary reached its candidate session cap.");
    expect(start(workspace, null).result).toBe("Update policy refused this session. The current agent version could not be verified.");
    expect(start(workspace, candidate, { record: () => { throw new Error("x"); } }).result).toBe("Update policy refused this session. AMC could not record the signed update decision.");
    changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: null });
    const held = start(workspace, candidate);
    expect(held.result).toBe("Canary refused this session. The canary is on hold, so the candidate version takes no new sessions.");
    expect(describeCanaryRows(held.rows)[0]).toMatch(/assigned candidate, ran candidate .* · refused · The canary is on hold/);
    expect(start(workspace, baseline).result).toBe("admitted");
  });

  it("states each candidate refusal from the plan and its status", async () => {
    const { workspace, tokenFile } = await owner();
    const state = planCanary(planInput(workspace, tokenFile, { percent: 50 }));
    const { plan } = state.change;
    const at = (status: string, now = Date.now(), arm: "candidate" | "baseline" = "candidate") =>
      candidateRefusal(workspace, { ...state, change: { ...state.change, status } as never }, arm, "s", now);
    expect(at("rolled-back")).toBe("The canary was rolled back, so the candidate version takes no new sessions.");
    expect(at("promoted")).toBeNull();
    expect(at("active", plan.startAt - 1)).toBe("The canary has not started yet.");
    expect(at("active", plan.endAt)).toBe("The canary reached its maximum duration. An owner can promote it or roll it back.");
    expect(at("active", Date.now(), "baseline")).toBe("This session is assigned to the baseline version. Start it with the baseline version.");
    expect(at("active")).toBeNull();
    const arms = new Set(Array.from({ length: 40 }, () => canaryArm(plan, randomUUID())));
    expect([...arms].sort()).toEqual(["baseline", "candidate"]);
  });

  it("shadow admission still guards itself when the update policy is gone", async () => {
    const { workspace, tokenFile } = await owner();
    const { plan } = planCanary(planInput(workspace, tokenFile, { shadow: { enabled: true, maxRuns: 1, maxTokens: 10 } })).change;
    removeNativeUpdatePolicy({ workspace, sessionTokenFile: tokenFile });
    const shadowStart = (prepare: () => void, record?: () => never) => {
      const writer = new SessionService(workspace);
      writer.open({ agentId: AGENT, harnessVersion: candidate.harnessVersion, compositionDigest: candidate.compositionDigest, policyDigest: candidate.policyDigest });
      prepare();
      try {
        admitNativeSessionAtOpen({ workspace, agentId: AGENT, manifest: () => candidate, recordUpdate: record ?? (row => writer.recordProjectedEvidence(row)),
          harnessDigest: () => null, sessionId: writer.sessionId, priorRows: () => writer.readEvents(),
          shadow: { planId: plan.planId, candidateVersionDigest: plan.candidateVersionDigest, baselineSessionId: "b" } });
        return { result: "admitted", rows: writer.readEvents() };
      } catch (error) { return { result: (error as Error).message, rows: writer.readEvents() }; }
      finally { vi.stubEnv("AMC_NO_SIGN", "0"); writer.close({ reason: "complete" }); }
    };
    expect(shadowStart(() => vi.stubEnv("AMC_NO_SIGN", "1")).result).toBe("Canary refused this session. A shadow run needs a session that can sign its admission.");
    expect(shadowStart(() => undefined, () => { throw new Error("x"); }).result).toBe("Canary refused this session. AMC could not record the signed shadow admission.");
    const admitted = shadowStart(() => undefined);
    expect(admitted.result).toBe("admitted");
    expect(isShadowSession(admitted.rows)).toBe(true);
    expect(audits(admitted.rows, CANARY_ASSIGNMENT_AUDIT)).toEqual([]);
    expect(describeCanaryRows(admitted.rows)).toEqual([`Canary ${plan.planId} shadow run of baseline session b, ran version ${plan.candidateVersionDigest} · admitted, tools other than reads denied`]);
    expect(audits(admitted.rows, CANARY_SHADOW_AUDIT).length).toBe(1);
  });
});

describe("drift reports", () => {
  it("compares the arms, records the report and holds the canary when a stop condition trips", async () => {
    const { workspace, tokenFile } = await owner();
    planCanary(planInput(workspace, tokenFile, { percent: 100, stopConditions: [{ signal: "turnErrorRate", maxIncrease: 0.1 }] }));
    expect(start(workspace, baseline, { turns: 30 }).result).toBe("admitted");
    expect(start(workspace, candidate, { turns: 30, error: true }).result).toBe("admitted");
    const { report, state } = await canaryDriftReport(workspace, AGENT, "when-tripped");
    expect(report.tripped).toEqual([{ signal: "turnErrorRate", difference: 1, maxIncrease: 0.1 }]);
    expect(report.recorded?.sequence).toBe(1);
    expect(state.change).toMatchObject({ status: "held", automatic: true, actor: "amc-automatic" });
    expect(readLatestDriftReport(workspace, AGENT)?.report).toMatchObject({ mode: "canary", tripped: report.tripped });
    const again = await canaryDriftReport(workspace, AGENT, "always");
    expect([again.report.tripped, again.state.change.status]).toEqual([[], "held"]);
  });

  it("compares a current window against an earlier reference window", async () => {
    const { workspace } = await owner();
    expect(start(workspace, baseline, { turns: 2 }).result).toBe("admitted");
    const now = Date.now();
    await expect(windowDriftReport({ workspace, agentId: AGENT, current: { since: now - 1_000, until: now }, reference: { since: now - 5_000, until: now }, versionDigest: null }))
      .rejects.toThrow("The reference window must end before the current window starts.");
    const report = await windowDriftReport({ workspace, agentId: AGENT, current: { since: now - 60_000, until: now + 1_000 },
      reference: { since: now - 120_000, until: now - 60_000 }, versionDigest: manifestDigest(baseline) });
    expect(report.body).toMatchObject({ mode: "window", versions: { subject: [manifestDigest(baseline)], reference: [] },
      describe: { subject: { sessions: 1, turns: 2 }, reference: { sessions: 0 } } });
    expect(report.recorded?.sequence).toBe(1);
    await expect(canaryDriftReport(workspace, "no-canary-agent", "always")).rejects.toThrow("This agent has no canary.");
  });
});
