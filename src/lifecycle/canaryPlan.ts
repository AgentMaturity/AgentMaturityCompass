import { randomBytes } from "node:crypto";
import { z } from "zod";
import { assertVersionApprovalPerson, nativeUpdateApprovals } from "../approvals/nativeUpdateGrant.js";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { compareHighWater, highWaterKey, highWaterPath, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { appendNativeUpdateJournal, findNativeUpdateJournalHead, readNativeUpdateJournal } from "./nativeUpdateJournal.js";
import { openUpdateSqliteLedger, readUpdateSessionStoreMarker } from "./updateEvidenceReader.js";

/**
 * HP-42 canary (lane prod-monitor part 2). AMC does not switch the version a session runs: a session's version is what
 * it composed. A canary is a tighten-only gate on the candidate version: a session that presents the candidate digest is
 * admitted only when the deterministic assignment puts it in the candidate arm and the canary is open. Baseline sessions
 * are never refused by the canary. Plans and every change are signed journal rows (SQLite ledger only).
 */
export const CANARY_CHANGE_AUDIT = "AGENT_CANARY_CHANGE";
export const CANARY_ASSIGNMENT_AUDIT = "AGENT_CANARY_ASSIGNMENT";
/** Written in place of an assignment when a shadow run opens; a session holding one is kept out of caps and drift arms. */
export const CANARY_SHADOW_AUDIT = "AGENT_CANARY_SHADOW_ADMISSION";
const CHANGE_SCHEMA = "amc.native-canary-change/v1";
const MAX_DURATION_MS = 90 * 86_400_000;
const AUTOMATIC_ACTOR = "amc-automatic";

/** Proportion signals a stop condition can name, plus `toolShare:<ACTION_CLASS>`. Defined in trafficDrift.ts. */
export const PROPORTION_SIGNALS = ["guardDenialRate", "toolFailureRate", "approvalRequestRate", "approvalRefusalRate",
  "verificationFailureRate", "budgetStopRate", "turnErrorRate", "retryRate"] as const;
const SIGNAL_PATTERN = new RegExp(`^(${PROPORTION_SIGNALS.join("|")}|toolShare:[A-Z_]{1,32})$`);

const versionDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const stopCondition = z.strictObject({ signal: z.string().regex(SIGNAL_PATTERN), maxIncrease: z.number().min(0).max(1) });
const planSchema = z.strictObject({
  planId: z.string().regex(/^canary_[a-f0-9]{24}$/),
  agentId: z.string().min(1).max(128),
  candidateVersionDigest: versionDigest,
  baselineVersionDigest: versionDigest,
  candidateApprovalId: z.string().min(1).max(200),
  percent: z.number().int().min(1).max(100),
  maxSessions: z.number().int().positive().max(1_000_000).nullable(),
  startAt: z.number().int().nonnegative(),
  endAt: z.number().int().positive(),
  seed: z.string().regex(/^[a-f0-9]{64}$/),
  stopConditions: z.array(stopCondition).max(32),
  shadow: z.strictObject({ enabled: z.boolean(), maxRuns: z.number().int().nonnegative().max(100_000),
    maxTokens: z.number().int().nonnegative().max(1_000_000_000) }),
  createdBy: z.string().min(1).max(200),
  createdAt: z.number().int().nonnegative()
});
const trippedSchema = z.strictObject({ signal: z.string().max(64), difference: z.number(), maxIncrease: z.number() });
const changeSchema = z.object({
  schema: z.literal(CHANGE_SCHEMA),
  change: z.enum(["plan", "hold", "promote", "rollback"]),
  status: z.enum(["active", "held", "promoted", "rolled-back"]),
  actor: z.string().min(1).max(200),
  automatic: z.boolean(),
  reason: z.string().max(1000).nullable(),
  evidence: z.strictObject({ driftReportSequence: z.number().int().positive(), reportSha256: z.string().regex(/^[a-f0-9]{64}$/),
    tripped: z.array(trippedSchema).max(64) }).nullable(),
  plan: planSchema
});
export type CanaryPlan = z.infer<typeof planSchema>;
export type CanaryChange = z.infer<typeof changeSchema>;
export type StopCondition = z.infer<typeof stopCondition>;
export type CanaryState = { sequence: number; ts: number; change: CanaryChange };
export type CanaryArm = "candidate" | "baseline";

function canaryStream(agentId: string) {
  return { auditType: CANARY_CHANGE_AUDIT, agentId, prefix: `native-canary-${sha256Hex(agentId)}-` };
}

// lane-monitor2: src/keys is off limits, so the canary mark reuses the native-update-grant kind under its own id.
// A dedicated "native-canary" HighWaterKind needs a one-line union change in src/keys/highWater.ts.
const markKey = (workspace: string, agentId: string) => highWaterKey("native-update-grant", `canary-${sha256Hex(agentId)}@${workspaceScope(workspace)}`);
const changeDigest = (change: CanaryChange): string => sha256Hex(canonicalize(change));

/** Whether the agent has a canary stream at all. An unreadable ledger reads as none. */
export function canaryStreamExists(workspace: string, agentId: string): boolean {
  try { return findNativeUpdateJournalHead(workspace, canaryStream(agentId)) !== null; }
  catch { return false; }
}

/**
 * Whether these session rows already hold an admitted assignment under the plan for the version the session runs now (a
 * resumed session). A session admitted on one version and resumed on another is gated again, so a baseline admission
 * never lets the candidate in off its arm.
 */
export function admittedEarlier(rows: readonly Pick<EvidenceEvent, "event_type" | "meta_json">[], planId: string, versionDigest: string | null): boolean {
  if (versionDigest === null) return false;
  return rows.some(row => {
    if (row.event_type !== "audit" || !row.meta_json.includes(CANARY_ASSIGNMENT_AUDIT)) return false;
    try {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      return meta.auditType === CANARY_ASSIGNMENT_AUDIT && meta.planId === planId && meta.decision === "admit" && meta.versionDigest === versionDigest;
    } catch { return false; }
  });
}

/**
 * Whether these session rows hold an admitted shadow admission row, matched by its parsed audit type and decision, never
 * by a substring. A row that does not parse is not a shadow. Callers also require the session to be named by a signed
 * shadow link row (canaryShadow.ts `signedShadowSessionIds`) before treating it as a shadow.
 */
export function isShadowSession(rows: readonly Pick<EvidenceEvent, "event_type" | "meta_json">[]): boolean {
  return rows.some(row => {
    if (row.event_type !== "audit") return false;
    let meta: unknown;
    try { meta = JSON.parse(row.meta_json); } catch { return false; }
    return shadowSchema.safeParse(meta).data?.decision === "admit";
  });
}

/** A signed change row's fields, or null when the row is not a canary change. The caller establishes provenance. */
export function canaryChangeOf(meta: unknown): CanaryChange | null {
  return changeSchema.safeParse(meta).data ?? null;
}

/** The verified head of the agent's canary stream, checked against this machine's anti-rollback mark. */
export function readCanaryState(workspace: string, agentId: string): CanaryState | null {
  const key = markKey(workspace, agentId);
  const mark = readHighWater(key);
  const head = readNativeUpdateJournal(workspace, canaryStream(agentId));
  if (head === null) {
    compareHighWater(key, mark, 0, "");
    return null;
  }
  const change = changeSchema.parse(head.meta);
  if (change.plan.agentId !== agentId) throw new Error("The signed canary names a different agent.");
  compareHighWater(key, mark, head.sequence, changeDigest(change));
  return { sequence: head.sequence, ts: head.row.ts, change };
}

export function assertHomeOutsideWorkspace(workspace: string): void {
  const home = highWaterPath();
  if (isWithin(workspace, home) || isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(home))) {
    throw new Error("Set AMC_HOME outside the workspace before changing a canary.");
  }
}

/** Appends one change after the head the caller read. A concurrent change makes the caller try again. */
function appendCanaryChange(workspace: string, agentId: string, expected: number, change: CanaryChange): CanaryState {
  assertHomeOutsideWorkspace(workspace);
  return withConfigSignaturePairLock(workspace, () => {
    const current = readCanaryState(workspace, agentId);
    if ((current?.sequence ?? 0) !== expected) throw new Error("The canary changed while this command ran. Check its status and try again.");
    const key = markKey(workspace, agentId);
    const sequence = Math.max(expected, readHighWater(key)?.sequence ?? 0) + 1;
    appendNativeUpdateJournal(workspace, canaryStream(agentId), sequence, change, () => {
      if (!recordHighWater(key, sequence, changeDigest(change))) {
        throw new Error("AMC could not write the canary mark in AMC home. Make AMC home writable and try again.");
      }
    });
    return { sequence, ts: Date.now(), change };
  });
}

export function canaryOwner(workspace: string, sessionTokenFile: string, activity: string): string {
  assertVersionApprovalPerson(workspace, activity);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("A canary requires signed evidence.");
  const actor = sessionPrincipal(workspace, sessionTokenFile);
  if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to manage a canary.");
  return actor.userId;
}

/** The candidate's current version grant. A canary never bypasses approval. */
function candidateApproval(workspace: string, agentId: string, candidate: string, now: number): string {
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state !== "verified") throw new Error("A canary needs a signed notify update policy, so each session records its version.");
  if (policy.outcome === "block") {
    // lane-monitor2: seam needed. A block policy admits only the version holding the head grant, so the baseline arm
    // would be refused. Admitting a planned baseline loosens admission and needs a change in nativeUpdatePolicy/approvals.
    throw new Error("A canary cannot run under a block update policy yet: the baseline version would be refused. Use a notify policy.");
  }
  if (policy.outcome !== "notify") throw new Error("Version approvals are not requested under a require-suite policy. Use a notify policy for a canary.");
  const { current } = nativeUpdateApprovals(workspace, agentId, candidate, now, policy);
  if (current === null) throw new Error("The candidate version needs a current version approval before a canary can start.");
  return current.approvalId;
}

export interface CanaryPlanInput {
  workspace: string; agentId: string; sessionTokenFile: string;
  candidateVersionDigest: string; baselineVersionDigest: string;
  percent?: number; maxSessions?: number; startAt: number; durationMs: number;
  stopConditions: readonly StopCondition[]; shadow: CanaryPlan["shadow"];
}

export function planCanary(input: CanaryPlanInput): CanaryState {
  const { workspace, agentId } = input;
  const actor = canaryOwner(workspace, input.sessionTokenFile, "Planning a canary");
  if (input.percent === undefined && input.maxSessions === undefined) throw new Error("Give --percent, --max-sessions or both.");
  if (input.candidateVersionDigest === input.baselineVersionDigest) throw new Error("The candidate and baseline versions must differ.");
  if (!Number.isSafeInteger(input.durationMs) || input.durationMs <= 0 || input.durationMs > MAX_DURATION_MS) {
    throw new Error("The maximum duration must be more than zero and at most 90 days.");
  }
  const prior = readCanaryState(workspace, agentId);
  if (prior !== null && (prior.change.status === "active" || prior.change.status === "held")) {
    throw new Error("This agent has an unfinished canary. Promote it or roll it back first.");
  }
  const now = Date.now();
  const plan = parsePlan({
    planId: `canary_${randomBytes(12).toString("hex")}`, agentId,
    candidateVersionDigest: input.candidateVersionDigest, baselineVersionDigest: input.baselineVersionDigest,
    candidateApprovalId: candidateApproval(workspace, agentId, input.candidateVersionDigest, now),
    percent: input.percent ?? 100, maxSessions: input.maxSessions ?? null,
    startAt: input.startAt, endAt: input.startAt + input.durationMs, seed: randomBytes(32).toString("hex"),
    stopConditions: input.stopConditions, shadow: input.shadow, createdBy: actor, createdAt: now
  });
  return appendCanaryChange(workspace, agentId, prior?.sequence ?? 0,
    { schema: CHANGE_SCHEMA, change: "plan", status: "active", actor, automatic: false, reason: null, evidence: null, plan });
}

/** Which option a plan field comes from, so a value out of range is named in words, not as a schema dump. */
const PLAN_FIELD_HINTS: Record<string, string> = {
  percent: "--percent must be a whole number from 1 to 100.",
  maxSessions: "--max-sessions must be a whole number from 1 to 1000000.",
  startAt: "--start must be a time after 1970.",
  endAt: "--start plus --max-duration-hours must be a time after 1970.",
  stopConditions: `--stop names a signal AMC does not measure, or gives more than 32 conditions. Signals: ${PROPORTION_SIGNALS.join(", ")}, or toolShare:<ACTION_CLASS>.`,
  shadow: "--shadow-max-runs must be at most 100000 and --shadow-max-tokens at most 1000000000."
};

function parsePlan(value: unknown): CanaryPlan {
  const parsed = planSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const field = String(parsed.error.issues[0]?.path[0] ?? "");
  throw new Error(PLAN_FIELD_HINTS[field] ?? `The canary plan is not valid (${oneLineText(field, 64) || "plan"}).`);
}

/** A person's change names their session token; the only change without a person is an automatic hold with its drift evidence. */
export type CanaryChangeInput = {
  workspace: string; agentId: string; change: "hold" | "promote" | "rollback"; reason: string | null; expectedSequence?: number;
} & ({ automatic: false; sessionTokenFile: string } | { automatic: true; evidence: NonNullable<CanaryChange["evidence"]> });

const CHANGE_ACTIVITY = { hold: "Holding a canary", promote: "Promoting a canary", rollback: "Rolling back a canary" } as const;

const NEXT_STATUS = { hold: "held", promote: "promoted", rollback: "rolled-back" } as const;
const ALLOWED_FROM = { hold: ["active"], promote: ["active", "held"], rollback: ["active", "held"] } as const;

/** Hold, promote or roll back the current canary. Only an automatic hold runs without a person. */
export function changeCanary(input: CanaryChangeInput): CanaryState {
  const { workspace, agentId, change } = input;
  if (input.automatic && change !== "hold") throw new Error("Only a hold can be automatic.");
  const actor = input.automatic ? AUTOMATIC_ACTOR : canaryOwner(workspace, input.sessionTokenFile, CHANGE_ACTIVITY[change]);
  const state = readCanaryState(workspace, agentId);
  if (state === null) throw new Error("This agent has no canary.");
  if (input.expectedSequence !== undefined && state.sequence !== input.expectedSequence) throw new Error("The canary changed after the drift report was read.");
  if (!(ALLOWED_FROM[change] as readonly string[]).includes(state.change.status)) {
    throw new Error(`A canary that is ${state.change.status} cannot be changed with ${change}.`);
  }
  if (change === "promote") candidateApproval(workspace, agentId, state.change.plan.candidateVersionDigest, Date.now());
  return appendCanaryChange(workspace, agentId, state.sequence, { schema: CHANGE_SCHEMA, change, status: NEXT_STATUS[change],
    actor, automatic: input.automatic, reason: input.reason === null ? null : oneLineText(input.reason, 1000),
    evidence: input.automatic ? input.evidence : null, plan: state.change.plan });
}

/** Deterministic arm from the signed seed and the session id. */
export function canaryArm(plan: CanaryPlan, sessionId: string): CanaryArm {
  const bucket = Number.parseInt(sha256Hex(`${plan.seed}:${sessionId}`).slice(0, 8), 16) % 10_000;
  return bucket < plan.percent * 100 ? "candidate" : "baseline";
}

/**
 * Sessions admitted on the candidate under this plan, other than this one, from the evidence index. An untrusted count:
 * deleting rows can only let more candidate sessions in, which the cap then cannot see. Null when it cannot be counted.
 */
function admittedCandidates(workspace: string, agentId: string, planId: string, sessionId: string): number | null {
  try {
    if ((readUpdateSessionStoreMarker(workspace) ?? "sqlite") !== "sqlite") return null;
    const ledger = openUpdateSqliteLedger(workspace);
    if (ledger === null) return 0;
    try {
      return ledger.db.prepare(`SELECT COUNT(DISTINCT session_id) FROM evidence_events INDEXED BY idx_evidence_lifecycle_audit
        WHERE event_type = 'audit' AND json_valid(meta_json) AND json_extract(meta_json, '$.auditType') = ?
          AND json_extract(meta_json, '$.agentId') = ? AND json_extract(meta_json, '$.planId') = ?
          AND json_extract(meta_json, '$.ranArm') = 'candidate' AND json_extract(meta_json, '$.decision') = 'admit'
          AND session_id <> ?`).pluck().get(CANARY_ASSIGNMENT_AUDIT, agentId, planId, sessionId) as number;
    } finally { ledger.close(); }
  } catch { return null; }
}

/** Why a session on the candidate version is refused now, or null when it may run. */
export function candidateRefusal(workspace: string, state: CanaryState, arm: CanaryArm, sessionId: string, now: number): string | null {
  const { plan, status } = state.change;
  if (status === "held") return "The canary is on hold, so the candidate version takes no new sessions.";
  if (status === "rolled-back") return "The canary was rolled back, so the candidate version takes no new sessions.";
  if (status === "promoted") return null;
  if (now < plan.startAt) return "The canary has not started yet.";
  if (now >= plan.endAt) return "The canary reached its maximum duration. An owner can promote it or roll it back.";
  if (arm !== "candidate") return "This session is assigned to the baseline version. Start it with the baseline version.";
  if (plan.maxSessions === null) return null;
  const count = admittedCandidates(workspace, plan.agentId, plan.planId, sessionId);
  if (count === null) return "AMC could not count the canary's candidate sessions, so the session cap cannot be applied.";
  return count >= plan.maxSessions ? "The canary reached its candidate session cap." : null;
}

const assignmentSchema = z.object({
  auditType: z.literal(CANARY_ASSIGNMENT_AUDIT), planId: z.string().max(64), assignedArm: z.enum(["candidate", "baseline"]),
  ranArm: z.enum(["candidate", "baseline", "other", "unknown"]), versionDigest: versionDigest.nullable(),
  decision: z.enum(["admit", "refuse"]), reason: z.string().max(1000).nullable()
});

const shadowSchema = z.object({
  auditType: z.literal(CANARY_SHADOW_AUDIT), planId: z.string().max(64), baselineSessionId: z.string().max(128),
  versionDigest: versionDigest.nullable(), decision: z.enum(["admit", "refuse"]), reason: z.string().max(1000).nullable()
});

/** `session show` lines for canary assignments in a session's rows. */
export function describeCanaryRows(rows: readonly Pick<EvidenceEvent, "event_type" | "meta_json">[]): string[] {
  return rows.flatMap(row => {
    if (row.event_type !== "audit" || (!row.meta_json.includes(CANARY_ASSIGNMENT_AUDIT) && !row.meta_json.includes(CANARY_SHADOW_AUDIT))) return [];
    let meta: unknown;
    try { meta = JSON.parse(row.meta_json); } catch { return []; }
    const shadow = shadowSchema.safeParse(meta);
    if (shadow.success) {
      const { planId, baselineSessionId, versionDigest: ran, decision, reason } = shadow.data;
      return [`Canary ${oneLineText(planId, 64)} shadow run of baseline session ${oneLineText(baselineSessionId, 128)}, ran version ${ran ?? "unknown"} · `
        + (decision === "admit" ? "admitted, tools other than reads denied" : `refused · ${oneLineText(reason ?? "", 1000)}`)];
    }
    const parsed = assignmentSchema.safeParse(meta);
    if (!parsed.success) return [];
    const { planId, assignedArm, ranArm, versionDigest: version, decision, reason } = parsed.data;
    return [`Canary ${oneLineText(planId, 64)}: assigned ${assignedArm}, ran ${ranArm} version ${version ?? "unknown"} · `
      + (decision === "admit" ? "admitted" : `refused · ${oneLineText(reason ?? "", 1000)}`)];
  });
}
