import { randomUUID } from "node:crypto";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { shadowRunFor } from "../../src/cli/agentShadowRun.js";
import { highWaterKey, recordHighWater, workspaceScope } from "../../src/keys/highWater.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { admitNativeSessionAtOpen, admitNativeUpdate } from "../../src/lifecycle/admitNativeUpdate.js";
import { CANARY_ASSIGNMENT_AUDIT, CANARY_SHADOW_AUDIT, candidateRefusal, changeCanary, planCanary, readCanaryState } from "../../src/lifecycle/canaryPlan.js";
import { finishShadowRun, prepareShadowRun, reserveShadowRun, shadowSpend, signedShadowSessionIds, type PreparedShadow } from "../../src/lifecycle/canaryShadow.js";
import { installNativeUpdatePolicy, requestNativeUpdateApproval } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { canaryDriftReport } from "../../src/lifecycle/trafficDrift.js";
import { manifestDigest, type AgentVersionManifest } from "../../src/lifecycle/versionManifest.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { AGENT, AUDITOR, cleanupGovernanceFixtures, decideBound, governanceFixture, loginAs, OWNER } from "../governor/governanceFixture.js";
import { manifest } from "./lifecycleFixture.js";

/**
 * HP-42 shadow runs against a real signed canary: admission of the candidate composition, the reserved budget journal,
 * the baseline input a run may resend, and drift reports leaving out only signed, admitted shadow sessions.
 */
const baseline = manifest();
const candidate = manifest({ compositionDigest: "candidate-composition" });
const notifyPolicy = Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", channel: "stable", versionPin: null, approvalRequired: true,
  windows: null, autoRollbackOn: [], enforcement: "notify" }));

afterEach(() => {
  cleanupGovernanceFixtures();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function canary(shadow = { enabled: true, maxRuns: 5, maxTokens: 1_000 }, startAt = Date.now() - 60_000) {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const { workspace } = governanceFixture();
  pinWorkspaceMonitor(workspace); // drift counts only sessions verified on a pinned, clean ledger
  const { tokenFile } = loginAs(workspace, "canary-owner", ["OWNER"]);
  await installNativeUpdatePolicy({ workspace, sessionTokenFile: tokenFile, bytes: notifyPolicy });
  decideBound(workspace, await requestNativeUpdateApproval({ workspace, sessionTokenFile: tokenFile, manifest: candidate }), [OWNER, AUDITOR]);
  planCanary({ workspace, agentId: AGENT, sessionTokenFile: tokenFile, candidateVersionDigest: manifestDigest(candidate),
    baselineVersionDigest: manifestDigest(baseline), percent: 100, startAt, durationMs: 3_600_000, stopConditions: [], shadow });
  return { workspace, tokenFile, plan: readCanaryState(workspace, AGENT)!.change.plan };
}

type Turn = (session: SessionService) => void;
const plainTurn = (text = "recorded question"): Turn => session => { session.recordUserMessage(text); };

/** A sealed session: its update decision for `version`, optional shadow admission, then the given first turn. */
function session(workspace: string, options: { version?: AgentVersionManifest; agentId?: string; turn?: Turn | null; usage?: Record<string, number> | null;
  shadow?: { planId: string; candidateVersionDigest: string }; close?: boolean; parent?: { sessionId: string; finalEventHash: string; seq: number };
  sessionId?: string; extraAudit?: Record<string, unknown> } = {}): string {
  const version = options.version ?? baseline, agentId = options.agentId ?? AGENT;
  const writer = new SessionService(workspace);
  writer.open({ ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }), agentId, harnessVersion: version.harnessVersion,
    compositionDigest: version.compositionDigest, policyDigest: version.policyDigest, ...(options.parent === undefined ? {} : { parent: options.parent }) });
  const record = (row: Parameters<SessionService["recordProjectedEvidence"]>[0]) => writer.recordProjectedEvidence(row);
  const live = { ...version, agentId };
  if (options.shadow === undefined) admitNativeUpdate({ workspace, agentId, manifest: () => live, nowTs: Date.now(), record });
  else admitNativeSessionAtOpen({ workspace, agentId, manifest: () => live, recordUpdate: record, harnessDigest: () => null, sessionId: writer.sessionId,
    priorRows: () => writer.readEvents(), shadow: { ...options.shadow, baselineSessionId: "baseline" } });
  if (options.extraAudit !== undefined) writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: options.extraAudit });
  if (options.turn !== null) {
    writer.startTurn({ trigger: "user" });
    (options.turn ?? plainTurn())(writer);
    writer.startStep();
    writer.endStep({ stopReason: "end_turn", usage: options.usage === undefined ? { inputTokens: 30, outputTokens: 12 } as never : options.usage as never });
    writer.endTurn({ reason: "complete" });
    writer.sealTurn();
  }
  if (options.close !== false) writer.close({ reason: "complete" });
  return writer.sessionId;
}

function prepared(workspace: string, plan: PreparedShadow["plan"], shadowSessionId = randomUUID()): PreparedShadow {
  return { workspace, agentId: AGENT, plan, actor: "owner", shadowSessionId, baselineSessionId: "baseline", baselineTurn: 1,
    inputPayloadSha256: "a".repeat(64), input: "recorded question" };
}

const shadowMarkKey = (workspace: string) => highWaterKey("native-update-grant", `canary-shadow-${sha256Hex(AGENT)}@${workspaceScope(workspace)}`);

describe("shadow admission at session open", () => {
  it("admits the planned candidate with a shadow row and no assignment row, outside the candidate cap", async () => {
    const { workspace, plan } = await canary();
    const id = session(workspace, { version: candidate, turn: null, shadow: plan });
    const audits = readRows(workspace, id).map(row => JSON.parse(row.meta_json) as Record<string, unknown>);
    expect(audits.filter(meta => meta.auditType === CANARY_SHADOW_AUDIT).map(meta => [meta.decision, meta.versionDigest]))
      .toEqual([["admit", manifestDigest(candidate)]]);
    expect(audits.some(meta => meta.auditType === CANARY_ASSIGNMENT_AUDIT)).toBe(false);
    const capped = { ...readCanaryState(workspace, AGENT)!, change: { ...readCanaryState(workspace, AGENT)!.change, plan: { ...plan, maxSessions: 1 } } };
    expect(candidateRefusal(workspace, capped, "candidate", randomUUID(), Date.now())).toBeNull();
  });

  it("refuses a composition that is not the candidate, another plan, an inactive canary, the window, AMC_NO_SIGN and a failed record", async () => {
    const { workspace, tokenFile, plan } = await canary();
    const open = (shadow: { planId: string; candidateVersionDigest: string }, version = candidate, now?: number, record?: () => never, noSign = false) => {
      const writer = new SessionService(workspace);
      writer.open({ agentId: AGENT, harnessVersion: version.harnessVersion, compositionDigest: version.compositionDigest, policyDigest: version.policyDigest });
      if (noSign) vi.stubEnv("AMC_NO_SIGN", "1");
      try {
        admitNativeSessionAtOpen({ workspace, agentId: AGENT, manifest: () => version, recordUpdate: record ?? (row => writer.recordProjectedEvidence(row)),
          harnessDigest: () => null, sessionId: writer.sessionId, priorRows: () => writer.readEvents(), ...(now === undefined ? {} : { now }),
          shadow: { ...shadow, baselineSessionId: "baseline" } });
        return "admitted";
      } catch (error) { return (error as Error).message; } finally { vi.stubEnv("AMC_NO_SIGN", "0"); writer.close({ reason: "failed" }); }
    };
    expect(open(plan, baseline)).toContain("The run options did not compose the candidate version");
    expect(open({ ...plan, planId: "canary_ffffffffffffffffffffffff" })).toBe("Canary refused this session. The canary this shadow run was planned under is no longer active.");
    expect(open({ ...plan, candidateVersionDigest: manifestDigest(baseline) })).toBe("Canary refused this session. The canary no longer allows this shadow run.");
    expect(open(plan, candidate, plan.endAt)).toBe("Canary refused this session. The canary is outside its window, so it takes no shadow runs.");
    expect(open(plan, candidate, plan.startAt - 1)).toBe("Canary refused this session. The canary is outside its window, so it takes no shadow runs.");
    expect(open(plan, candidate, undefined, () => { throw new Error("disk full"); })).toBe("Update policy refused this session. AMC could not record the signed update decision.");
    expect(open(plan)).toBe("admitted");
    changeCanary({ workspace, agentId: AGENT, change: "hold", automatic: false, sessionTokenFile: tokenFile, reason: "pause" });
    expect(open(plan)).toBe("Canary refused this session. The canary this shadow run was planned under is no longer active.");
    expect(open(plan, candidate, undefined, undefined, true)).toBe("Update policy refused this session. Start a session that can sign its update decision.");
  });
});

describe("the shadow budget journal", () => {
  it("reserves the whole remaining budget at start, and an unfinished start keeps it", async () => {
    const { workspace, plan } = await canary();
    const first = reserveShadowRun(prepared(workspace, plan));
    expect(first.reservedTokens).toBe(1_000);
    expect(shadowSpend(workspace, AGENT, plan.planId)).toEqual({ runs: 1, tokens: 1_000, unfinished: true });
    expect(() => reserveShadowRun(prepared(workspace, plan)))
      .toThrow("An earlier shadow run did not finish, and its reservation used up the shadow token budget.");
  });

  it("charges measured tokens at the end and links the sealed shadow session", async () => {
    const { workspace, plan } = await canary();
    const shadowId = randomUUID();
    const run = prepared(workspace, plan, shadowId);
    const reservation = reserveShadowRun(run);
    session(workspace, { sessionId: shadowId, version: candidate, shadow: plan, usage: { inputTokens: 30, outputTokens: 12 } });
    const link = finishShadowRun(run, reservation);
    expect([link.state, link.shadowTokens, link.tokensUsed, link.runsUsed, link.reservedTokens]).toEqual(["finished", 42, 42, 1, 0]);
    expect(link.shadowSealSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(shadowSpend(workspace, AGENT, plan.planId)).toEqual({ runs: 1, tokens: 42, unfinished: false });
    expect([...signedShadowSessionIds(workspace, AGENT)]).toEqual([shadowId]);
  });

  it("keeps the reservation charged when spend is unmeasured, the session is missing or was never sealed", async () => {
    const { workspace, plan } = await canary({ enabled: true, maxRuns: 5, maxTokens: 300 });
    const charge = (write: (id: string) => void) => {
      const run = prepared(workspace, plan);
      const reservation = reserveShadowRun(run);
      write(run.shadowSessionId);
      return finishShadowRun(run, reservation);
    };
    expect(charge(id => session(workspace, { sessionId: id, version: candidate, shadow: plan, usage: null })).shadowTokens).toBe(300);
    expect(shadowSpend(workspace, AGENT, plan.planId).tokens).toBe(300);
    expect(() => reserveShadowRun(prepared(workspace, plan))).toThrow("The canary's shadow token budget (300) is used up.");
  });

  it("charges the reservation for a session that composed but never sealed", async () => {
    const { workspace, plan } = await canary();
    const run = prepared(workspace, plan);
    const reservation = reserveShadowRun(run);
    session(workspace, { sessionId: run.shadowSessionId, version: candidate, shadow: plan, usage: { inputTokens: 5, outputTokens: 5 }, close: false });
    expect(finishShadowRun(run, reservation).shadowTokens).toBe(1_000);
  });

  it("charges the reservation when no shadow session was written, and refuses once the run cap is used", async () => {
    const { workspace, plan } = await canary({ enabled: true, maxRuns: 1, maxTokens: 1_000 });
    const run = prepared(workspace, plan);
    const link = finishShadowRun(run, reserveShadowRun(run));
    expect([link.shadowTokens, link.shadowSealSha256]).toEqual([1_000, null]);
    expect(() => reserveShadowRun(prepared(workspace, plan))).toThrow("The canary's shadow run cap (1) is used up.");
  });

  it("composes one capped turn from the reservation and refuses a second", async () => {
    const { workspace, plan } = await canary();
    const shadow = shadowRunFor(prepared(workspace, plan));
    const turn = shadow.turn({ maxTotalTokens: 5_000, maxTurns: 4 } as never);
    expect([turn.runLimits.maxTurns, turn.runLimits.maxTotalTokens, turn.verifyOnStop, turn.shadow.planId]).toEqual([1, 1_000, false, plan.planId]);
    expect(shadow.reservation()?.reservedTokens).toBe(1_000);
    expect(() => shadow.turn(undefined)).toThrow("A shadow run composes one turn.");
  });
});

describe("the baseline input a shadow run resends", () => {
  it("reads one plain first-turn input of the baseline version, and refuses anything else", async () => {
    const { workspace, tokenFile } = await canary();
    const prepare = (sessionId: string) => {
      try { return prepareShadowRun({ workspace, agentId: AGENT, sessionId, sessionTokenFile: tokenFile }); }
      catch (error) { return (error as Error).message; }
    };
    const good = session(workspace);
    expect(prepare(good)).toMatchObject({ input: "recorded question", baselineTurn: 1, baselineSessionId: good });
    expect(prepare(session(workspace, { agentId: "other-agent" }))).toBe("No verified session of this agent has that id.");
    expect(prepare(randomUUID())).toBe("No verified session of this agent has that id.");
    expect(prepare(session(workspace, { version: candidate }))).toBe("The session did not run the canary's baseline version.");
    expect(prepare(session(workspace, { turn: null }))).toBe("The session has no recorded user input.");
    const notPlain = "The session's first turn is not one plain text input, so it cannot be sent again exactly.";
    expect(prepare(session(workspace, { turn: writer => { writer.recordUserMessage("one"); writer.recordUserMessage("two"); } }))).toBe(notPlain);
    expect(prepare(session(workspace, { turn: writer => { writer.recordUserMessage("steered", undefined, "steer-1"); } }))).toBe(notPlain);
    expect(prepare(session(workspace, { turn: writer => {
      writer.recordUserMessage("look"); writer.recordUserAttachment({ filename: "a.txt", content: "attached", kind: "text", mimeType: "text/plain" });
    } }))).toBe(notPlain);
    expect(prepare(session(workspace, { turn: writer => {
      writer.recordUserMessage("from image", { sourceInputEventId: "evt", sourceInputFormat: "amc-image-input@2", sourceContentIndex: 0 });
    } }))).toBe(notPlain);
    const parent = readRows(workspace, good).at(-1)!;
    expect(prepare(session(workspace, { parent: { sessionId: good, finalEventHash: parent.event_hash, seq: 1 } })))
      .toBe("The session is a fork; its first turn carries its parent's history.");
    // Last: the pruned payload leaves history a later session start refuses to build on.
    const erased = session(workspace);
    const ledger = openLedger(workspace);
    ledger.db.prepare("UPDATE evidence_events SET payload_pruned = 1 WHERE session_id = ? AND event_type = 'user/message'").run(erased);
    ledger.close();
    expect(prepare(erased)).toMatch(/^Event [0-9a-f-]+ needs a retention proof$/);
  });

  it("refuses before the window opens and when shadow runs are off", async () => {
    const early = await canary(undefined, Date.now() + 3_600_000);
    expect(() => prepareShadowRun({ workspace: early.workspace, agentId: AGENT, sessionId: "x", sessionTokenFile: early.tokenFile }))
      .toThrow("The canary has not started yet, so it takes no shadow runs.");
    cleanupGovernanceFixtures();
    const off = await canary({ enabled: false, maxRuns: 0, maxTokens: 0 });
    expect(() => prepareShadowRun({ workspace: off.workspace, agentId: AGENT, sessionId: "x", sessionTokenFile: off.tokenFile }))
      .toThrow("Shadow runs are off for this canary. Plan a canary with --shadow to allow them.");
  });
});

describe("drift reports and shadow sessions", () => {
  it("leaves out only a session with an admitted shadow row and a signed link; a damaged journal hides none", async () => {
    const { workspace, plan } = await canary();
    const subjectSessions = async () => ((await canaryDriftReport(workspace, AGENT, "when-tripped")).report.body.describe as
      { subject: { sessions: number } }).subject.sessions;
    const link = (id: string) => { const run = prepared(workspace, plan, id as ReturnType<typeof randomUUID>); finishShadowRun(run, reserveShadowRun(run)); };
    const shadowId = session(workspace, { version: candidate, shadow: plan });
    expect(await subjectSessions()).toBe(1); // admitted shadow row, no signed link yet: counted
    link(shadowId);
    expect(await subjectSessions()).toBe(0);
    const claimId = session(workspace, { version: candidate, extraAudit: { auditType: "NOTE", text: `${CANARY_SHADOW_AUDIT} decision admit` } });
    link(claimId);
    expect(await subjectSessions()).toBe(1); // a substring and a link, but no admitted shadow row: counted
    recordHighWater(shadowMarkKey(workspace), 999, "f".repeat(64));
    expect(signedShadowSessionIds(workspace, AGENT).size).toBe(0);
    expect(await subjectSessions()).toBe(2); // an unreadable journal excludes none
  });
});

function readRows(workspace: string, sessionId: string): { meta_json: string; event_hash: string }[] {
  const ledger = openLedger(workspace);
  try {
    return ledger.db.prepare("SELECT meta_json, event_hash FROM evidence_events WHERE session_id = ? ORDER BY rowid").all(sessionId) as { meta_json: string; event_hash: string }[];
  } finally { ledger.close(); }
}
