/**
 * The agent's pending work, as a fold over signed rows.
 *
 * Ported from dsh's `Inbox` (`packages/core/agent/src/inbox.ts`), with one
 * change that matters: dsh's splices are session events in an unsigned log, and
 * these are signed, hash-chained evidence. The ordering dsh chose for its own
 * reasons — commit the durable splice BEFORE mutating the live projection — is
 * kept for a stronger one here: a queue that moved before its row committed
 * would be a queue whose state the log cannot explain.
 *
 * TWO LANES, ONE PRIMITIVE. `next-turn` holds prompts that each deserve their
 * own turn; `next-step` holds steering and injected context that joins the
 * nearest step boundary. A claim takes ALL of `next-step` and, at a turn
 * boundary, exactly ONE queued prompt — so a second queued prompt stays for the
 * next turn instead of being merged into this one.
 *
 * REPLAY. The projection is rebuilt from the session's own `loop/inbox` rows at
 * construction, so a driver built over an existing session keeps that session's
 * queue rather than starting empty and silently losing work. An unreadable or
 * inconsistent splice THROWS: a queue that cannot be reconstructed is not a
 * queue that should be guessed at.
 */
import { randomUUID } from "node:crypto";
import type { EvidenceEvent } from "../types.js";
import { readEventPayload } from "../session/eventPayload.js";
import { queuedInputPayloadRoute } from "../session/sessionPayloadCap.js";
import { resolveSpilledInboxPayload } from "../session/spill/spillInput.js";
import { readLoopInboxMeta, validClientRequestId } from "../session/loopEventMeta.js";
import type { InboxOrigin, InboxSpliceOp, InboxSteeringMeta, InboxTarget, LoopInboxMeta, SteeringDisposition } from "../session/loopEventMeta.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { SessionService } from "../session/sessionService.js";
import { isolatedNotify, type InboxMessage, type InboxReceipt, type LoopNotification } from "./loopTypes.js";
import { decodeNativeImageInput, encodeNativeImageInput, NATIVE_IMAGE_INPUT_FORMAT, snapshotNativeImages, type NativeImageInput } from "../attachments/nativeImageInput.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { decodeNativeOrderedInput, encodeNativeOrderedInput, NATIVE_ORDERED_INPUT_FORMAT,
  snapshotNativeInputParts, type NativeInputPart } from "../attachments/nativeOrderedInput.js";
import { decodeNativeAudioInput, encodeNativeAudioInput, NATIVE_AUDIO_INPUT_FORMAT,
  snapshotNativeAudioParts, type NativeAudioPart } from "../attachments/nativeAudioInput.js";

/** How an insertion was routed, beyond the target itself. */
export interface InsertOptions {
  readonly steering?: InboxSteeringMeta;
  readonly steeringMessageId?: string;
  readonly clientRequestId?: string;
  readonly images?: readonly NativeImageInput[];
  readonly parts?: readonly NativeInputPart[];
  readonly audioParts?: readonly NativeAudioPart[];
  /** Whether this insertion is allowed to wake an idle driver. */
  readonly wake: boolean;
  /** The target the sender asked for, when this one is a demotion. */
  readonly demotedFrom: InboxTarget | null;
}

const TARGETS: readonly InboxTarget[] = ["next-turn", "next-step"];
export const INBOX_TARGET_REFUSAL = "Message refused. Choose next-step or next-turn as the inbox target.";

export class LoopInbox {
  private readonly session: SessionService;

  private readonly notify: (notification: LoopNotification) => void;

  private readonly requests = new Map<string, { readonly fingerprint: string; readonly receipt: InboxReceipt }>();

  private readonly steering = new Map<string, InboxSteeringMeta>();

  private readonly state: Record<InboxTarget, InboxMessage[]> = { "next-turn": [], "next-step": [] };

  constructor(session: SessionService, notify: (notification: LoopNotification) => void) {
    this.session = session;
    this.notify = isolatedNotify(notify);
    const events = this.session.readEvents();
    this.replay(events);
    this.expireInterruptedSteering(events);
  }

  get nextTurn(): readonly InboxMessage[] {
    return this.state["next-turn"];
  }

  get nextStep(): readonly InboxMessage[] {
    return this.state["next-step"];
  }

  get hasContinuingInput(): boolean {
    return this.nextStep.some(({ messageId }) => (this.steering.get(messageId)?.surface ?? "cli") === "cli");
  }

  get hasPending(): boolean {
    return this.nextTurn.length > 0 || this.nextStep.length > 0;
  }

  /**
   * Queue one message as a signed row. Above the per-event cap, the signed spill commitment is durable before the
   * object is written. The inbox row then holds the descriptor from src/session/spill/spillInput.ts.
   * Input above the blob cap is refused before recording or acknowledging a queued message.
   */
  insert(target: InboxTarget, text: string, origin: InboxOrigin, options: InsertOptions): InboxReceipt {
    if (!TARGETS.includes(target)) {
      this.session.recordInboxTargetRefusal();
      throw new RangeError(INBOX_TARGET_REFUSAL);
    }
    if (options.clientRequestId !== undefined && !validClientRequestId(options.clientRequestId)) throw new Error("clientRequestId must be 1 through 128 visible ASCII characters.");
    if (options.audioParts !== undefined && (text !== "" || options.images !== undefined || options.parts !== undefined)) throw new Error("Audio input cannot be combined with legacy text/image input options.");
    const audioParts = options.audioParts === undefined ? undefined : snapshotNativeAudioParts(options.audioParts);
    if (options.parts !== undefined && (text !== "" || options.images !== undefined)) throw new Error("Ordered input cannot be combined with legacy text/images.");
    const parts = options.parts === undefined ? undefined : snapshotNativeInputParts(options.parts);
    const images = snapshotNativeImages(options.images);
    const list = this.state[target];
    const payloadText = audioParts !== undefined ? encodeNativeAudioInput(audioParts) : parts !== undefined ? encodeNativeOrderedInput(parts) : images.length === 0 ? text : encodeNativeImageInput(text, images);
    const what = "The queued input (text plus encoded media)", encoded = Buffer.from(payloadText, "utf8");
    const format = audioParts !== undefined ? NATIVE_AUDIO_INPUT_FORMAT : parts !== undefined ? NATIVE_ORDERED_INPUT_FORMAT : images.length ? NATIVE_IMAGE_INPUT_FORMAT : undefined;
    const fingerprint = options.clientRequestId === undefined ? "" : requestFingerprint(target, origin, options.wake, options.demotedFrom, format, encoded);
    if (options.clientRequestId !== undefined) {
      const previous = this.requests.get(options.clientRequestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error("clientRequestId already names a different submission.");
        return previous.receipt;
      }
    }
    const messageId = options.steeringMessageId ?? randomUUID();
    const route = queuedInputPayloadRoute(this.session.workspace, what, encoded.byteLength);
    const retained = route.spill ? this.session.retainOversizeInput(what, encoded, route.cap, { subject: "loop/inbox", messageId }) : null;
    const ref = this.session.recordLoopEvent({
      kind: "inbox", op: "insert", target,
      start: list.length,
      removedCount: 0,
      messageIds: [messageId],
      origin,
      text: retained === null ? payloadText : retained.descriptor.toString("utf8"),
      ...(format === undefined ? {} : { payloadFormat: format }),
      wake: options.wake,
      demotedFrom: options.demotedFrom,
      ...(options.steering === undefined ? {} : { steering: options.steering }),
      ...(options.clientRequestId === undefined ? {} : { clientRequestId: options.clientRequestId, clientRequestSha256: fingerprint })
    });
    const message: InboxMessage = Object.freeze({ messageId, text, origin,
      ...(audioParts === undefined ? {} : { audioParts, inputEventId: ref.eventId }),
      ...(parts === undefined ? {} : { parts, inputEventId: ref.eventId }),
      ...(images.length === 0 ? {} : { images, inputEventId: ref.eventId }) });
    const receipt: InboxReceipt = Object.freeze({ eventId: ref.eventId, messageId, target, demotedFrom: options.demotedFrom });
    if (options.clientRequestId !== undefined) this.requests.set(options.clientRequestId, { fingerprint, receipt });
    if (options.steering !== undefined) this.steering.set(messageId, options.steering);
    list.push(message);
    this.notify({ kind: "inbox", op: "insert", target, messageIds: [message.messageId] });
    return receipt;
  }

  steeringOf(messageId: string): InboxSteeringMeta | undefined { return this.steering.get(messageId); }

  // A zero-width splice adds signed disposition evidence without changing the replayed queue.
  recordSteering(steering: InboxSteeringMeta, disposition: SteeringDisposition): void {
    this.session.recordLoopEvent({ kind: "inbox", op: "cancel", target: "next-step", start: 0, removedCount: 0,
      messageIds: [], origin: null, text: null, wake: false, demotedFrom: null, steering: { ...steering, disposition } });
    if (disposition.status !== "carried") this.steering.delete(disposition.messageId);
  }

  recordSteeringClaims(messages: readonly InboxMessage[], turn: number): void {
    for (const { messageId } of messages) {
      const steering = this.steering.get(messageId);
      if (steering?.surface === "cli" && steering.targetTurn !== null && steering.targetTurn < turn) {
        this.recordSteering(steering, { messageId, status: "carried", turn });
      }
      if (steering && steering.surface !== "cli" && steering.targetTurn !== turn) {
        throw new Error("Steering belongs to a different turn.");
      }
    }
  }

  unsettledLegacyClaims(): ReadonlyArray<readonly [string, InboxSteeringMeta]> {
    const queued = new Set([...this.nextStep, ...this.nextTurn].map(message => message.messageId));
    return [...this.steering].filter(([messageId, attribution]) => attribution.surface === "cli" && !queued.has(messageId));
  }

  private expireInterruptedSteering(events: readonly EvidenceEvent[]): void {
    const signed = events.filter(row => row.writer_sig && row.writer_sig !== "unsigned");
    for (const [messageId, steering] of this.steering) {
      if (steering.surface === "cli") {
        if (!TARGETS.some(target => this.state[target].some(item => item.messageId === messageId))) this.steering.delete(messageId);
        continue;
      }
      const turn = steering.targetTurn;
      if (turn !== null && !this.nextStep.some(item => item.messageId === messageId)) {
        const projected = this.interruptedProjections(signed, messageId, turn, steering.projection === "identified");
        const sourceIds = new Set(projected.map(row => row.id));
        const request = projected.length === 0 ? undefined : signed.slice(signed.indexOf(projected[0]!) + 1).find(row =>
          row.event_type === "request/header" && extractEnvelope(row.meta_json)?.turn === turn
          && parseRequestHeaderMeta(row.meta_json)?.sourceEventIds.some(id => sourceIds.has(id)));
        if (request !== undefined) {
          this.recordSteering(steering, { messageId, status: "consumed", turn, requestEventId: request.id, repeatGuardReset: null });
          continue;
        }
        if (projected.length > 0) {
          const live = new Set(this.session.liveSurfaceEntries().map(entry => entry.originEventId));
          const originEventIds = projected.map(row => row.id).filter(id => live.has(id));
          if (originEventIds.length > 0) this.session.dropSurfaceRange({ originEventIds, reason: "Steering was interrupted before a request was recorded." });
        }
      }
      this.cancelNextStep(messageId);
      this.recordSteering(steering, { messageId, status: "not-consumed", turn: steering.targetTurn, reason: "interrupted" });
    }
  }

  private interruptedProjections(rows: readonly EvidenceEvent[], messageId: string, turn: number, identified: boolean): EvidenceEvent[] {
    const users = rows.filter(row => row.event_type === "user/message" && extractEnvelope(row.meta_json)?.turn === turn);
    const exact = users.filter(row => JSON.parse(row.meta_json).sourceSteeringMessageId === messageId);
    if (identified || exact.length > 0) return exact;

    // Early owned-steer rows predate the projection ID. A projection could only occur in the step following its signed claim.
    const claim = rows.findIndex(row => {
      if (row.event_type !== "loop/inbox" || extractEnvelope(row.meta_json)?.turn !== turn) return false;
      const meta = readLoopInboxMeta(row.meta_json);
      return meta?.op === "claim" && meta.messageIds.includes(messageId);
    });
    if (claim === -1) return [];
    const step = rows.slice(claim + 1).find(row => row.event_type === "step/start" && extractEnvelope(row.meta_json)?.turn === turn);
    if (step === undefined) return [];
    const insertion = rows.slice(0, claim).find(row => {
      const meta = row.event_type === "loop/inbox" ? readLoopInboxMeta(row.meta_json) : null;
      return meta?.op === "insert" && meta.messageIds[0] === messageId;
    });
    if (insertion === undefined) return [];
    const bytes = readQueuedInputBytes(this.session.workspace, rows, insertion, messageId, { what: "agent inbox: interrupted steer", consequence: "steering provenance cannot be replayed." });
    const digest = sha256Hex(bytes);
    const stepNumber = extractEnvelope(step.meta_json)?.step;
    return users.filter(row => row.payload_sha256 === digest && extractEnvelope(row.meta_json)?.step === stepNumber
      && JSON.parse(row.meta_json).sourceSteeringMessageId === undefined);
  }

  /** The first durable admission, including messages already claimed or withdrawn. */
  requestReceipt(clientRequestId: string): InboxReceipt | undefined {
    return this.requests.get(clientRequestId)?.receipt;
  }

  /** Withdraw one still-pending message through the existing signed cancel splice. */
  withdraw(messageId: string): boolean {
    if (typeof messageId !== "string" || !messageId || messageId.length > 128 || /[\x00-\x20\x7f]/.test(messageId)) throw new Error("messageId must name one exact queued message.");
    for (const target of TARGETS) {
      const index = this.state[target].findIndex(message => message.messageId === messageId);
      if (index >= 0) return this.splice(target, index, 1, "cancel", "withdrawn").length === 1;
    }
    return false;
  }

  /**
   * Take the batch one step boundary is entitled to.
   *
   * All of `next-step`, plus — only at a turn boundary — the single oldest
   * queued prompt. The removals are recorded as `claim`, never `cancel`: that
   * one field is what separates "a turn consumed this" from "a cancel dropped
   * it" when the log is folded later, and no other field in the row can.
   */
  claim(target: InboxTarget): readonly InboxMessage[] {
    const claimed: InboxMessage[] = [
      ...this.splice("next-step", 0, this.state["next-step"].length, "claim")
    ];
    if (target === "next-turn") {
      claimed.push(...this.splice("next-turn", 0, 1, "claim"));
    }
    return claimed;
  }

  /** Cancel only context owned by the ending turn; preserve other queued operator work. */
  cancelNextStep(messageId: string): void {
    const index = this.state["next-step"].findIndex(message => message.messageId === messageId);
    if (index >= 0) this.splice("next-step", index, 1, "cancel");
  }

  /**
   * Drop every pending message, `next-step` before `next-turn`.
   *
   * Steering goes first so that, if the second splice were to throw, what
   * survives is the coarser-grained work rather than half-applied steering.
   */
  clear(): void {
    this.splice("next-step", 0, this.state["next-step"].length, "cancel");
    this.splice("next-turn", 0, this.state["next-turn"].length, "cancel");
  }

  /** One durable removal, committed before the live list moves. */
  private splice(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    op: Extract<InboxSpliceOp, "claim" | "cancel">,
    reason: "cancelled" | "withdrawn" = "cancelled"
  ): readonly InboxMessage[] {
    const list = this.state[target];
    const count = Math.min(Math.max(deleteCount, 0), list.length - start);
    if (count <= 0) {
      return [];
    }
    const doomed = list.slice(start, start + count);
    this.session.recordLoopEvent({
      kind: "inbox",
      op,
      target,
      start,
      removedCount: count,
      messageIds: doomed.map((message) => message.messageId),
      origin: null,
      text: null,
      wake: false,
      demotedFrom: null
    });
    const removed = list.splice(start, count);
    if (op === "cancel") for (const { messageId } of removed) {
      const steering = this.steering.get(messageId);
      if (steering?.surface === "cli") this.recordSteering(steering, { messageId, status: "dropped", turn: steering.targetTurn, reason });
    }
    this.notify({ kind: "inbox", op, target, messageIds: removed.map((message) => message.messageId) });
    return removed;
  }

  /** Rebuild the two lanes from this session's committed `loop/inbox` rows. */
  private replay(events: readonly EvidenceEvent[]): void {
    for (const event of events) {
      if (event.event_type !== "loop/inbox") {
        continue;
      }
      const meta = readLoopInboxMeta(event.meta_json);
      if (meta === null) {
        throw new Error(`agent inbox: unreadable loop/inbox row ${event.id}`);
      }
      this.apply(meta, event, events);
    }
  }

  /** Apply one persisted splice, refusing anything the live lanes cannot accept. */
  private apply(meta: LoopInboxMeta, event: EvidenceEvent, events: readonly EvidenceEvent[]): void {
    const list = this.state[meta.target];
    if (meta.start > list.length || meta.start + meta.removedCount > list.length) {
      throw new Error(`agent inbox: loop/inbox row ${event.id} splices outside the replayed queue`);
    }
    const inserted = meta.op === "insert" ? [this.replayMessage(meta, event, events)] : [];
    if (meta.op === "cancel") for (const message of list.slice(meta.start, meta.start + meta.removedCount)) {
      const steering = this.steering.get(message.messageId);
      if (steering?.surface === "cli") this.steering.delete(message.messageId);
    }
    if (meta.steering?.disposition && meta.steering.disposition.status !== "carried") this.steering.delete(meta.steering.disposition.messageId);
    if (inserted.length > 0) {
      const steering = meta.steering ?? (meta.origin === "steer"
        ? { surface: "cli" as const, principalRef: "local-writer", targetTurn: extractEnvelope(event.meta_json)?.turn ?? null } : undefined);
      if (steering !== undefined) this.steering.set(inserted[0]!.messageId, steering);
      this.assertUnique(inserted[0]!.messageId, event);
      if (meta.clientRequestId !== undefined) {
        const bytes = readQueuedInputBytes(this.session.workspace, events, event, inserted[0]!.messageId,
          { what: "agent inbox: request", consequence: "request identity cannot be replayed." });
        const fingerprint = requestFingerprint(meta.target, meta.origin!, meta.wake === true, meta.demotedFrom ?? null, meta.payloadFormat, bytes);
        if (this.requests.has(meta.clientRequestId) || fingerprint !== meta.clientRequestSha256) throw new Error("agent inbox: request identity fingerprint is invalid or duplicated.");
        this.requests.set(meta.clientRequestId, { fingerprint, receipt: Object.freeze({ eventId: event.id,
          messageId: inserted[0]!.messageId, target: meta.target, demotedFrom: meta.demotedFrom ?? null }) });
      }
    }
    list.splice(meta.start, meta.removedCount, ...inserted);
  }

  /**
   * Rebuild one queued message from its row.
   *
   * The text comes from the row's PAYLOAD, not from its meta: the payload is
   * what `payload_sha256` commits to, and that digest is what a later reader
   * joins against the `user/message` row to prove the model was shown the
   * message verbatim. Rebuilding from anything else would break that join.
   */
  private replayMessage(meta: LoopInboxMeta, event: EvidenceEvent, events: readonly EvidenceEvent[]): InboxMessage {
    const messageId = meta.messageIds[0];
    if (messageId === undefined || meta.origin === null) {
      throw new Error(`agent inbox: loop/inbox row ${event.id} inserts a message with no id or origin`);
    }
    // Pruned, missing, tampered and unresolvable are all fatal HERE even though
    // they mean different things elsewhere: either way the queued text cannot be
    // shown to a model, and continuing would silently drop a message the sender
    // was told landed. Above the cap the payload is a descriptor: the bytes come
    // from the object its preceding signed `loop/inbox` commitment names, never
    // from the descriptor itself.
    const bytes = readQueuedInputBytes(this.session.workspace, events, event, messageId,
      { what: "agent inbox: queued", consequence: `loop/inbox row ${event.id} cannot be replayed.` });
    if (meta.payloadFormat === NATIVE_AUDIO_INPUT_FORMAT) {
      return Object.freeze({ messageId, text: "", audioParts: decodeNativeAudioInput(bytes), origin: meta.origin, inputEventId: event.id });
    }
    if (meta.payloadFormat === NATIVE_ORDERED_INPUT_FORMAT) {
      return Object.freeze({ messageId, text: "", parts: decodeNativeOrderedInput(bytes), origin: meta.origin, inputEventId: event.id });
    }
    if (meta.payloadFormat === NATIVE_IMAGE_INPUT_FORMAT) {
      return Object.freeze({ messageId, ...decodeNativeImageInput(bytes), origin: meta.origin, inputEventId: event.id });
    }
    return Object.freeze({ messageId, text: bytes.toString("utf8"), origin: meta.origin });
  }

  private assertUnique(messageId: string, event: EvidenceEvent): void {
    for (const target of TARGETS) {
      if (this.state[target].some((message) => message.messageId === messageId)) {
        throw new Error(`agent inbox: loop/inbox row ${event.id} re-queues pending message ${messageId}`);
      }
    }
  }
}

/**
 * A queued row's ORIGINAL bytes: its payload, or — above the per-event cap — the
 * object named by the signed `loop/inbox` spill commitment that precedes it in
 * `events` (src/session/spill/spillInput.ts). Every reader that decodes a
 * `loop/inbox` row goes through here, so none can mistake a descriptor for the
 * queued input. Pruned, missing, tampered and unresolvable all throw, with the
 * caller's `what` and `consequence` in the message; nothing degrades.
 */
export function readQueuedInputBytes(
  workspace: string, events: readonly EvidenceEvent[], source: EvidenceEvent, messageId: string,
  describe: { readonly what: string; readonly consequence: string }
): Buffer {
  const payload = readEventPayload(workspace, source);
  if (payload.status !== "ok") throw new Error(`${describe.what} inbox payload is ${payload.status}; ${describe.consequence}`);
  if (sha256Hex(payload.bytes) !== source.payload_sha256) throw new Error(`${describe.what} inbox payload was tampered with.`);
  const spilled = resolveSpilledInboxPayload({ workspace, event: source, messageId, payload: payload.bytes, events });
  if (spilled.status === "not-spilled") return payload.bytes;
  if (spilled.status !== "ok") throw new Error(`${describe.what} inbox payload is ${spilled.status}; ${describe.consequence} (${spilled.detail})`);
  return spilled.bytes;
}

/**
 * Committed payload bytes plus admission semantics bind a caller id to exactly one request. Under P2-02 redaction the
 * redacting session recomputes it over the redacted bytes it commits, so no row keeps a digest of a protected value.
 */
export function requestFingerprint(target: InboxTarget, origin: InboxOrigin, wake: boolean, demotedFrom: InboxTarget | null,
  format: string | undefined, bytes: Buffer): string {
  return sha256Hex(canonicalize({ target: demotedFrom ?? target, origin, wake, payloadFormat: format ?? null, payloadSha256: sha256Hex(bytes) }));
}
