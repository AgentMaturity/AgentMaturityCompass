import { rowMetadata } from "../ledger/encryption/sameRow.js";
import type { EvidenceEvent, EvidenceEventType } from "../types.js";

// The turn-sealed session spine rides entirely inside the existing evidence
// chain: every session event is an ordinary `evidence_events` row, and the
// per-session ordering is carried by the SessionEnvelope embedded in meta_json.
// Because the envelope lives in meta_json it is inside `event_hash`, so its
// contents (seq, prevSessionEventHash, surface op, synthetic flag) are as
// tamper-evident as any other hashed field.

// The event types that make up the session spine. These are a strict
// superset added to EvidenceEventType; none of them may be added to
// AUTO_INCIDENT_FALLBACK_EVENT_TYPES (ledger.ts) or every tool call would open
// an incident.
export const SESSION_EVENT_TYPES: ReadonlySet<EvidenceEventType> = new Set<EvidenceEventType>([
  "session/open",
  "session/close",
  "turn/start",
  "turn/end",
  "turn/seal",
  "step/start",
  "step/end",
  "request/header",
  "request/tools",
  "request/response",
  "request/failure",
  "system/prompt",
  "user/message",
  "user/attachment",
  "assistant/block",
  "tool/call",
  "tool/result",
  "tool/spill-commitment",
  "approval/request",
  "approval/answer",
  "sandbox/mode",
  "session/recovery-claim",
  "session/recovered",
  // P2-12 writer fencing and resume rules; surface op `none`, recorded between turns.
  "session/heartbeat",
  "session/migration",
  "tool/reconciled",
  // The agent loop's control rows. Each has surface op `none`: a queued message
  // is not model-visible until a step claims it and records a `user/message`.
  "loop/inbox",
  "loop/cancel",
  "loop/veto",
  // `loop/compact` changes the derived surface without rewriting evidence.
  // Historical rows use `replace`; new origin-addressed rows use `compact`.
  "loop/compact"
]);

// Sentinel value of SessionEnvelope.prevSessionEventHash at seq 0. A concrete
// string (rather than null) so the per-session chain has a fixed-width, hashable
// genesis marker, mirroring how the global chain seeds prev_event_hash.
export const SESSION_GENESIS = "SESSION_GENESIS";

// Stable meta_json key under which the envelope is embedded. Chosen so it does
// NOT collide with the keys sanitizeMetaForHash strips (`receipt`,
// `receipt_sha256`) — the envelope must survive into the hash pre-image.
export const SESSION_ENVELOPE_META_KEY = "amcSession";

export type SurfaceRole = "system" | "user" | "assistant" | "tool";

export type SurfaceKind = "text" | "thinking" | "tool_use" | "tool_result" | "image" | "audio";

export interface SurfacePartRef {
  readonly kind: SurfaceKind;
  // INVARIANT BY CONSTRUCTION: this equals the row's own payload_sha256, so
  // every projected part is the payload of exactly one logged event.
  readonly sha256: string;
}

// How a session event mutates the derived conversation surface. Slots are named
// buckets; append adds a part to a role's slot, replace swaps a slot's part,
// retract removes it, compact atomically edits an authenticated origin range,
// and none leaves the surface untouched (control events and redaction shadows).
export type SurfaceOp =
  | { readonly op: "none" }
  | { readonly op: "append"; readonly slot: string; readonly role: SurfaceRole; readonly part: SurfacePartRef }
  | { readonly op: "replace"; readonly slot: string; readonly part: SurfacePartRef }
  | { readonly op: "retract"; readonly slot: string; readonly reason: string }
  /** One atomic edit of a contiguous, origin-addressed live range. */
  | { readonly op: "compact"; readonly origins: readonly string[];
      readonly replacement: { readonly role: SurfaceRole; readonly part: SurfacePartRef } | null };

// The envelope embedded in meta_json on every session event. The Session
// service is the single writer for its own session, so it holds the per-session
// head (seq + prevSessionEventHash) in memory and pays no extra query per
// append; it re-reads on open and on recovery.
export interface SessionEnvelope {
  readonly v: 1;
  readonly sessionId: string;
  readonly seq: number; // per-session, 0-based, strictly monotone
  readonly prevSessionEventHash: string; // prior event_hash IN THIS SESSION; SESSION_GENESIS at seq 0
  readonly turn: number | null; // null for session-scoped events
  readonly step: number | null;
  readonly surface: SurfaceOp;
  readonly synthetic: boolean; // true only for crash-recovery appends
}

// Shared vocabulary used across the service, projection, and recovery so a tool
// outcome or approval answer is spelled the same way everywhere.
export type ToolOutcome = "OK" | "ERROR" | "DENIED" | "CANCELLED" | "TOOL_OUTCOME_UNKNOWN";

export type ToolDispatch = "native" | "code";

export type TurnTrigger = "user" | "followup" | "steer" | "resume";

/**
 * Why a turn ended.
 *
 * Seven facts, deliberately not five:
 *   - `complete`     — the model finished and asked for nothing more.
 *   - `cancelled`    — a LIVE cancel; always carries a {@link TurnCancelCause}.
 *   - `error`        — the turn failed.
 *   - `interrupted`  — the process DIED; written only by crash repair.
 *   - `max_steps`    — the loop's own per-turn step cap stopped it.
 *   - `max_tokens`   — a step hit the model's output ceiling. Sticky across the
 *     rest of the turn: a later step that completes normally must not downgrade
 *     the fact that output was truncated somewhere in it.
 *   - `blocked`      — a pre-step listener vetoed the turn before any model call.
 *     The vetoing party and the messages the veto consumed are recorded in the
 *     `loop/veto` row that precedes this one, not squeezed into a reason string.
 */
export type TurnEndReason =
  | "complete"
  | "cancelled"
  | "error"
  | "interrupted"
  | "max_steps"
  | "max_tokens"
  | "blocked";

/**
 * WHO stopped a live agent turn.
 *
 * Carried ONLY by a `reason: "cancelled"` turn/end, and carried INSIDE the
 * hashed turn/end meta — so "who stopped this agent", the question an auditor of
 * a regulated deployment actually asks, is signed evidence rather than an
 * annotation sitting beside the evidence.
 *
 * A live cancel and a crash are TWO DIFFERENT FACTS and this vocabulary keeps
 * them apart. A cancel writes `reason: "cancelled"` with one of these causes;
 * crash repair (src/session/sessionRecovery.ts) writes `reason: "interrupted"`
 * and never a cause. "Someone stopped this agent" is not "this agent died", and
 * a reader of the log must never have to guess which of the two happened —
 * see ./turnLifecycleMeta.ts, where that separation is enforced on write.
 */
export type TurnCancelCause =
  | { readonly kind: "user" }
  | { readonly kind: "parent" }
  | { readonly kind: "hook"; readonly reason: string }
  | { readonly kind: "disposed" }
  /**
   * An operator run limit (SH-LOOP-06, src/agent/runLimits.ts) or a turn guard (src/agent/turnGuards.ts) the driver
   * enforced. `tools` names the refused or repeated tools of a guard stop, sorted.
   */
  | { readonly kind: "limit"; readonly condition: TurnLimitCondition; readonly bound: number; readonly unmeasured?: true; /** The sum holds an estimate for a stopped or failed request. */ readonly about?: true; readonly tools?: readonly string[];
    /** With `unmeasured`: the request whose usage was unknown, when it was not a model step (HP-05). */
    readonly unmeasuredBy?: "compaction-summary" };

/** What a `limit` cause stopped on. `max-cost-usd` is the only one whose bound may be a fraction (US dollars). */
export type TurnLimitCondition = "max-turns" | "max-tokens" | "deadline" | "max-cost-usd" | "repeated-call" | "malformed-responses" | "denials";
const LIMIT_CONDITIONS: ReadonlySet<unknown> = new Set<TurnLimitCondition>(["max-turns", "max-tokens", "deadline", "max-cost-usd", "repeated-call", "malformed-responses", "denials"]);

/** The tool names a limit cause may carry: at most 16, each 1-128 characters. */
function isLimitToolList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 16 && value.every(name => typeof name === "string" && name.length >= 1 && name.length <= 128);
}

/**
 * Boundary validation for a cause. A cause read back out of a stored row is
 * untrusted until its shape is checked, and a cause handed in by a caller that
 * type-checking did not cover (a JS host, an `as` cast) must not reach the log
 * malformed — a signed row saying `cancelCause: {}` would be worse than none.
 */
export function isTurnCancelCause(value: unknown): value is TurnCancelCause {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  switch (candidate.kind) {
    case "user":
    case "parent":
    case "disposed":
      return true;
    case "hook":
      return typeof candidate.reason === "string";
    case "limit":
      return LIMIT_CONDITIONS.has(candidate.condition) && typeof candidate.bound === "number"
        && (candidate.condition === "max-cost-usd" ? Number.isFinite(candidate.bound) && candidate.bound > 0 : Number.isSafeInteger(candidate.bound) && candidate.bound >= 0)
        && (candidate.unmeasured === undefined || candidate.unmeasured === true)
        && (candidate.about === undefined || candidate.about === true)
        && (candidate.unmeasuredBy === undefined || (candidate.unmeasured === true && candidate.unmeasuredBy === "compaction-summary"))
        && (candidate.tools === undefined || isLimitToolList(candidate.tools));
    default:
      return false;
  }
}

/**
 * What an approver answered.
 *
 * `allow_always` was removed before anything could record one. Signed rows are
 * immutable, so a member that ships is permanent — and a standing grant is a
 * policy decision belonging in the approval policy (where it is signed,
 * scoped and revocable), not a per-answer flag that silently widens every
 * later request. Removed while the union still had zero producers and the
 * ledger zero rows carrying it.
 */
export type ApprovalAnswer = "allow" | "deny" | "unavailable";

/**
 * Token accounting for a step.
 *
 * The cache counts are NULLABLE, and that is the whole point of the type. A
 * provider that reports no cache figures has not reported zero — it has
 * reported nothing, and the two are different facts. Writing 0 would put a
 * number nobody measured into a signed row and into every cost projection that
 * later reads it, which is the same fabrication `usage: null` exists to refuse
 * one level up (see ./turnLifecycleMeta.ts).
 */
export interface TokenUsage {
  /** Output subset; absent on historical step metadata and never added to token totals. */
  readonly reasoningTokens?: number | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
}

function isSurfacePartRef(value: unknown): value is SurfacePartRef {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  const kind = candidate.kind;
  const validKind =
    kind === "text" ||
    kind === "thinking" ||
    kind === "tool_use" ||
    kind === "tool_result" ||
    kind === "image" || kind === "audio";
  return validKind && typeof candidate.sha256 === "string";
}

function isSurfaceOp(value: unknown): value is SurfaceOp {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  switch (candidate.op) {
    case "none":
      return true;
    case "append":
      return (
        typeof candidate.slot === "string" &&
        (candidate.role === "system" ||
          candidate.role === "user" ||
          candidate.role === "assistant" ||
          candidate.role === "tool") &&
        isSurfacePartRef(candidate.part)
      );
    case "replace":
      return typeof candidate.slot === "string" && isSurfacePartRef(candidate.part);
    case "retract":
      return typeof candidate.slot === "string" && typeof candidate.reason === "string";
    case "compact": {
      const replacement = candidate.replacement as Record<string, unknown> | null;
      return Array.isArray(candidate.origins) && candidate.origins.length > 0 && candidate.origins.length <= 256
        && candidate.origins.every(origin => typeof origin === "string" && origin.length > 0)
        && new Set(candidate.origins).size === candidate.origins.length
        && (replacement === null || (typeof replacement === "object" && replacement !== null
          && typeof replacement.role === "string" && ["user", "assistant", "tool"].includes(replacement.role) && isSurfacePartRef(replacement.part)));
    }
    default:
      return false;
  }
}

// Boundary validation: an envelope pulled out of a stored row is untrusted until
// its shape is checked, so extractEnvelope narrows through this guard rather
// than casting.
export function isSessionEnvelope(value: unknown): value is SessionEnvelope {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    typeof candidate.sessionId === "string" &&
    typeof candidate.seq === "number" &&
    typeof candidate.prevSessionEventHash === "string" &&
    (candidate.turn === null || typeof candidate.turn === "number") &&
    (candidate.step === null || typeof candidate.step === "number") &&
    typeof candidate.synthetic === "boolean" &&
    isSurfaceOp(candidate.surface)
  );
}

// Attach the envelope to a type-specific meta object under the stable key. The
// envelope is placed first, then the type meta keys in their given insertion
// order. Key order is load-bearing: sanitizeMetaForHash re-stringifies in
// insertion order and canonicalize() never descends into meta_json, so meta
// built in a different key order hashes differently. Callers MUST build the
// type meta with a fixed key order; this helper fixes the envelope's position.
export function embedEnvelope(
  meta: Record<string, unknown>,
  envelope: SessionEnvelope
): Record<string, unknown> {
  return { [SESSION_ENVELOPE_META_KEY]: envelope, ...meta };
}

const NON_SESSION_SLASH_EVENT_TYPES: ReadonlySet<EvidenceEventType> = new Set<EvidenceEventType>(["work/accepted", "time/checkpoint"]);

export type SessionEnvelopeAdmission =
  | { readonly ok: true; readonly envelope: SessionEnvelope | null }
  | { readonly ok: false; readonly code: "TAMPERED" | "UNSUPPORTED_FORMAT"; readonly message: string };

/** Distinguish true legacy rows from malformed or unsupported native evidence. */
export function admitSessionEnvelope(metaJson: string, eventType: EvidenceEventType): SessionEnvelopeAdmission {
  return admitRowEnvelope({ meta_json: metaJson, event_type: eventType });
}

/** The same for a row that was read. Its metadata is parsed once, however many checks ask. */
export function admitRowEnvelope(row: Pick<EvidenceEvent, "meta_json" | "event_type">): SessionEnvelopeAdmission {
  const eventType = row.event_type;
  let metadata: unknown;
  try { metadata = rowMetadata(row); }
  catch { return { ok: false, code: "TAMPERED", message: "A persisted event has malformed metadata." }; }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { ok: false, code: "TAMPERED", message: "A persisted event has malformed metadata." };
  }
  if (Object.hasOwn(metadata, SESSION_ENVELOPE_META_KEY)) {
    const raw = (metadata as Record<string, unknown>)[SESSION_ENVELOPE_META_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, code: "TAMPERED", message: "Malformed native session envelope." };
    }
    if (!("v" in raw) || raw.v !== 1) {
      return { ok: false, code: "UNSUPPORTED_FORMAT", message: "Unsupported session envelope version; signed rows are never migrated in place." };
    }
    if (!isSessionEnvelope(raw)) {
      return { ok: false, code: "TAMPERED", message: "Malformed native session envelope." };
    }
    return { ok: true, envelope: raw };
  }
  // Operational evidence written outside a native session spine: wire intake
  // (receipt-bound) and signed time checkpoints (src/time/checkpoint.ts).
  if (NON_SESSION_SLASH_EVENT_TYPES.has(eventType)) return { ok: true, envelope: null };
  if (SESSION_EVENT_TYPES.has(eventType) || eventType.includes("/")) {
    return { ok: false, code: "UNSUPPORTED_FORMAT", message: "Native event has no supported session envelope; history cannot silently skip it." };
  }
  return { ok: true, envelope: null };
}

// Inverse of embedEnvelope. Returns null when the row carries no well-formed
// envelope (a non-session event, or malformed meta) rather than throwing, so
// callers can cheaply distinguish spine rows from the rest of the ledger.
export function extractEnvelope(metaJson: string): SessionEnvelope | null {
  return rowEnvelope({ meta_json: metaJson });
}

/** The same for a row that was read. Its metadata is parsed once, however many checks ask. */
export function rowEnvelope(row: Pick<EvidenceEvent, "meta_json">): SessionEnvelope | null {
  let parsed: unknown;
  try {
    parsed = rowMetadata(row);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const candidate = (parsed as Record<string, unknown>)[SESSION_ENVELOPE_META_KEY];
  if (!isSessionEnvelope(candidate)) {
    return null;
  }
  return candidate;
}
