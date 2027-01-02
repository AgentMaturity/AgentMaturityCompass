import { randomUUID } from "node:crypto";
import { z } from "zod";
import { priorTokensOf } from "../agent/runLimits.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { compareHighWater, highWaterKey, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { sessionTokenCounts } from "../session/sessionTokenCounts.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { assertHomeOutsideWorkspace, canaryOwner, readCanaryState, type CanaryPlan } from "./canaryPlan.js";
import { monitoringMeta } from "./monitoringEvidence.js";
import { appendNativeUpdateJournal, readNativeUpdateJournal } from "./nativeUpdateJournal.js";
import { openUpdateEvidence, openUpdateSqliteLedger, readUpdateAuditInSession } from "./updateEvidenceReader.js";
import { updatePolicyRowsOf } from "./updatePolicyEvidence.js";

/**
 * HP-42 shadow runs. A shadow sends the input a person gave a baseline session to the candidate version a second time,
 * so it is off by default, owner-run, and limited to the baseline session's first turn (a later turn would lack its
 * history). Each run is one row pair in a signed journal: a start row that reserves the whole remaining token budget
 * before any model call, and an end row with the real spend and digests that link the shadow session to its baseline.
 * An unfinished start row keeps its reservation, so a crash can only use the budget up, never reset it.
 */
const SHADOW_AUDIT = "AGENT_CANARY_SHADOW_RUN";
const SHADOW_SCHEMA = "amc.native-canary-shadow/v1";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const rowSchema = z.object({
  schema: z.literal(SHADOW_SCHEMA),
  state: z.enum(["started", "finished"]),
  planId: z.string().max(64), actor: z.string().min(1).max(200),
  /** Cumulative for the plan, this run included; a started row counts its whole reservation. */
  runsUsed: count, tokensUsed: count, reservedTokens: count,
  shadowSessionId: z.string().uuid(), baselineSessionId: z.string().min(1).max(128), baselineTurn: count, inputPayloadSha256: sha,
  shadowTokens: count.nullable(), shadowFinalEventHash: z.string().max(256).nullable(), shadowSealSha256: sha.nullable()
});
type ShadowRow = z.infer<typeof rowSchema>;

const stream = (agentId: string) => ({ auditType: SHADOW_AUDIT, agentId, prefix: `native-shadow-${sha256Hex(agentId)}-` });
// Seam 3 (src/keys is off limits): the mark reuses the native-update-grant kind under its own id, as the canary does.
const markKey = (workspace: string, agentId: string) => highWaterKey("native-update-grant", `canary-shadow-${sha256Hex(agentId)}@${workspaceScope(workspace)}`);
const rowDigest = (row: ShadowRow): string => sha256Hex(canonicalize(row));

/** The verified head of the agent's shadow journal, checked against this machine's anti-rollback mark. */
function readShadowHead(workspace: string, agentId: string): { sequence: number; row: ShadowRow } | null {
  const key = markKey(workspace, agentId);
  const mark = readHighWater(key);
  const head = readNativeUpdateJournal(workspace, stream(agentId));
  if (head === null) { compareHighWater(key, mark, 0, ""); return null; }
  const row = rowSchema.parse(head.meta);
  compareHighWater(key, mark, head.sequence, rowDigest(row));
  return { sequence: head.sequence, row };
}

function appendShadowRow(workspace: string, agentId: string, expected: number, row: ShadowRow): number {
  const key = markKey(workspace, agentId);
  const sequence = Math.max(expected, readHighWater(key)?.sequence ?? 0) + 1;
  appendNativeUpdateJournal(workspace, stream(agentId), sequence, row, () => {
    if (!recordHighWater(key, sequence, rowDigest(row))) throw new Error("AMC could not write the shadow mark in AMC home. Make AMC home writable and try again.");
  });
  return sequence;
}

/** Shadow spend under this plan; a head from an earlier plan starts the count again. */
export function shadowSpend(workspace: string, agentId: string, planId: string): { runs: number; tokens: number; unfinished: boolean } {
  const head = readShadowHead(workspace, agentId);
  if (head === null || head.row.planId !== planId) return { runs: 0, tokens: 0, unfinished: false };
  return { runs: head.row.runsUsed, tokens: head.row.tokensUsed, unfinished: head.row.state === "started" };
}

/**
 * Shadow session IDs named by this agent's signed shadow journal rows, up to the verified head. Drift reports leave a
 * session out only when it is named here and holds an admitted shadow row. An unreadable journal names none, so every
 * session stays counted: a damaged journal can never hide a session from monitoring.
 */
export function signedShadowSessionIds(workspace: string, agentId: string): ReadonlySet<string> {
  try {
    const head = readShadowHead(workspace, agentId);
    if (head === null) return new Set();
    const { prefix } = stream(agentId);
    const ledger = openUpdateSqliteLedger(workspace);
    if (ledger === null) return new Set();
    let ids: string[];
    try {
      ids = ledger.db.prepare("SELECT session_id FROM sessions WHERE session_id >= ? AND session_id < ? ORDER BY session_id")
        .pluck().all(prefix, `${prefix.slice(0, -1)}.`) as string[];
    } finally { ledger.close(); }
    const named = new Set<string>();
    for (const id of ids) {
      const suffix = id.slice(prefix.length);
      if (!/^\d{16}$/.test(suffix) || Number(suffix) > head.sequence) continue;
      const parsed = rowSchema.safeParse(readUpdateAuditInSession(workspace, id, SHADOW_AUDIT, agentId).meta);
      if (parsed.success) named.add(parsed.data.shadowSessionId);
    }
    return named;
  } catch {
    return new Set(); // Counted, never hidden: see above.
  }
}

interface BaselineInput { input: string; turn: number; payloadSha256: string }

/** The baseline's recorded first-turn input, read through the verified session reader. Anything unusual refuses. */
function baselineInput(workspace: string, agentId: string, sessionId: string, plan: CanaryPlan): BaselineInput {
  const evidence = openUpdateEvidence(workspace);
  try {
    // Verification reads every payload, so a session with an erased, pruned or altered payload throws here.
    const session = evidence.verifySession(sessionId);
    if (session === null || monitoringMeta(session.rows[0]!).agentId !== agentId) throw new Error("No verified session of this agent has that id.");
    if (monitoringMeta(session.rows[0]!).parentSession !== undefined) throw new Error("The session is a fork; its first turn carries its parent's history.");
    const versions = updatePolicyRowsOf(session.rows).filter(row => row.decision !== "refuse").map(row => row.versionDigest);
    if (versions.at(-1) !== plan.baselineVersionDigest) throw new Error("The session did not run the canary's baseline version.");
    const turnOf = (row: EvidenceEvent) => extractEnvelope(row.meta_json)?.turn ?? null;
    const turns = session.rows.map(turnOf).filter((turn): turn is number => turn !== null);
    if (turns.length === 0) throw new Error("The session has no recorded user input.");
    const first = Math.min(...turns);
    const inTurn = session.rows.filter(row => turnOf(row) === first);
    const messages = inTurn.filter(row => row.event_type === "user/message");
    const meta = messages.length === 1 ? monitoringMeta(messages[0]!) : {};
    if (messages.length !== 1 || inTurn.some(row => row.event_type === "user/attachment")
      || meta.sourceInputFormat !== undefined || meta.spilled != null || meta.sourceSteeringMessageId !== undefined) {
      throw new Error("The session's first turn is not one plain text input, so it cannot be sent again exactly.");
    }
    const bytes = evidence.readPayload(messages[0]!);
    if (bytes === null) throw new Error("The session's recorded input is empty or was removed.");
    return { input: bytes.toString("utf8"), turn: first, payloadSha256: messages[0]!.payload_sha256 };
  } finally { evidence.close(); }
}

export interface PreparedShadow {
  workspace: string; agentId: string; plan: CanaryPlan; actor: string; shadowSessionId: string; baselineSessionId: string;
  baselineTurn: number; inputPayloadSha256: string; input: string;
}
export interface ShadowReservation { sequence: number; reservedTokens: number }

function assertWindow(plan: CanaryPlan, now: number): void {
  if (now < plan.startAt) throw new Error("The canary has not started yet, so it takes no shadow runs.");
  if (now >= plan.endAt) throw new Error("The canary reached its maximum duration, so it takes no shadow runs.");
}

/** The shadow budget left under this plan, read from the verified journal head. Throws when nothing is left. */
function remaining(head: { row: ShadowRow } | null, plan: CanaryPlan): { runs: number; tokens: number; reservedTokens: number } {
  const spent = head === null || head.row.planId !== plan.planId ? { runs: 0, tokens: 0 } : { runs: head.row.runsUsed, tokens: head.row.tokensUsed };
  if (spent.runs >= plan.shadow.maxRuns) throw new Error(`The canary's shadow run cap (${plan.shadow.maxRuns}) is used up.`);
  const reservedTokens = plan.shadow.maxTokens - spent.tokens;
  if (reservedTokens <= 0) {
    throw new Error(head?.row.state === "started" ? "An earlier shadow run did not finish, and its reservation used up the shadow token budget."
      : `The canary's shadow token budget (${plan.shadow.maxTokens}) is used up.`);
  }
  return { ...spent, reservedTokens };
}

/** Every check that needs no model call and writes nothing: owner, canary, window, baseline input, budget left. */
export function prepareShadowRun(input: { workspace: string; agentId: string; sessionId: string; sessionTokenFile: string }): PreparedShadow {
  const { workspace, agentId, sessionId } = input;
  const actor = canaryOwner(workspace, input.sessionTokenFile, "Starting a shadow run");
  assertHomeOutsideWorkspace(workspace);
  const state = readCanaryState(workspace, agentId);
  if (state === null || state.change.status !== "active") throw new Error("Shadow runs need an active canary for this agent.");
  const { plan } = state.change;
  if (!plan.shadow.enabled) throw new Error("Shadow runs are off for this canary. Plan a canary with --shadow to allow them.");
  if (plan.shadow.maxRuns === 0 || plan.shadow.maxTokens === 0) throw new Error("The canary's shadow budget is zero.");
  assertWindow(plan, Date.now());
  remaining(readShadowHead(workspace, agentId), plan);
  const baseline = baselineInput(workspace, agentId, sessionId, plan);
  return { workspace, agentId, plan, actor, shadowSessionId: randomUUID(), baselineSessionId: sessionId, baselineTurn: baseline.turn,
    inputPayloadSha256: baseline.payloadSha256, input: baseline.input };
}

/**
 * The start row, written just before composition (after the run options were parsed and admitted): it reserves one run
 * and the whole remaining token budget. `finishShadowRun` replaces the reservation with the measured spend.
 */
export function reserveShadowRun(prepared: PreparedShadow): ShadowReservation {
  const { workspace, agentId, plan } = prepared;
  return withConfigSignaturePairLock(workspace, () => {
    assertWindow(plan, Date.now());
    const head = readShadowHead(workspace, agentId);
    const left = remaining(head, plan);
    const row: ShadowRow = { schema: SHADOW_SCHEMA, state: "started", planId: plan.planId, actor: prepared.actor, runsUsed: left.runs + 1,
      tokensUsed: left.tokens + left.reservedTokens, reservedTokens: left.reservedTokens, shadowSessionId: prepared.shadowSessionId,
      baselineSessionId: prepared.baselineSessionId, baselineTurn: prepared.baselineTurn, inputPayloadSha256: prepared.inputPayloadSha256,
      shadowTokens: null, shadowFinalEventHash: null, shadowSealSha256: null };
    return { sequence: appendShadowRow(workspace, agentId, head?.sequence ?? 0, row), reservedTokens: left.reservedTokens };
  });
}

/** What the shadow session spent and how it sealed. Unreadable or unmeasured spend is charged as the whole reservation. */
function measuredShadow(prepared: PreparedShadow, reservation: ShadowReservation): Pick<ShadowRow, "shadowTokens" | "shadowFinalEventHash" | "shadowSealSha256"> {
  const charged = { shadowTokens: reservation.reservedTokens, shadowFinalEventHash: null, shadowSealSha256: null };
  const evidence = openUpdateEvidence(prepared.workspace);
  try {
    const session = evidence.verifySession(prepared.shadowSessionId);
    if (session === null) return charged; // Composition began but no session verifies: the reservation stays charged.
    const { priorTokens, priorUnmeasured } = priorTokensOf(sessionTokenCounts(session.rows));
    const seal = session.record.session_seal_sig;
    return { shadowTokens: priorUnmeasured ? Math.max(priorTokens, reservation.reservedTokens) : priorTokens,
      shadowFinalEventHash: session.record.session_final_event_hash ?? null, shadowSealSha256: seal ? sha256Hex(seal) : null };
  } catch {
    return charged; // The session did not verify: the reservation stays charged, never released.
  } finally { evidence.close(); }
}

/** The end row: measured spend replaces the reservation, with digests that link the shadow session to its baseline. */
export function finishShadowRun(prepared: PreparedShadow, reservation: ShadowReservation): ShadowRow {
  const { workspace, agentId } = prepared;
  const measured = measuredShadow(prepared, reservation);
  return withConfigSignaturePairLock(workspace, () => {
    const head = readShadowHead(workspace, agentId);
    if (head === null || head.sequence !== reservation.sequence || head.row.state !== "started" || head.row.shadowSessionId !== prepared.shadowSessionId) {
      throw new Error("The shadow journal changed during the run; the run's reservation stays charged.");
    }
    const row: ShadowRow = { ...head.row, ...measured, state: "finished", reservedTokens: 0,
      tokensUsed: head.row.tokensUsed - head.row.reservedTokens + (measured.shadowTokens ?? head.row.reservedTokens) };
    appendShadowRow(workspace, agentId, head.sequence, row);
    return row;
  });
}
