import { randomUUID } from "node:crypto";
import { promptHookRefusal } from "../extensions/nativeCommandHooks.js";
import { nativeFailureGuidance } from "./nativeFailureGuidance.js";
import { getMode } from "../mode/mode.js";
import type { InboxSteeringMeta, SteeringRefusalReason } from "../session/loopEventMeta.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { SessionService } from "../session/sessionService.js";
import { agentMarker } from "../vault/operatorContext.js";
import type { LoopInbox } from "./inbox.js";
import type { StepRunnerInit } from "./stepRunner.js";

export type SteeringOwner = Pick<InboxSteeringMeta, "principalRef"> & { readonly surface: "chat" | "sdk" | "acp" | "studio" };
export type SteeringResult =
  | { readonly status: "consumed"; readonly turn: number; readonly requestEventId: string }
  | { readonly status: "not-consumed" | "refused"; readonly turn: number | null; readonly reason: string };

const MAX_STEER_BYTES = 16 * 1024;
const MAX_STEERS_PER_TURN = 4;
const STUDIO_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const UNSIGNED_REFUSAL = "Steering requires signing. AMC cannot record a signed refusal with AMC_NO_SIGN.";

type Pending = { readonly resolve: (result: SteeringResult) => void; readonly reject: (error: unknown) => void };
type Turn = {
  readonly turn: number;
  readonly signal: AbortSignal;
  readonly screening: AbortController;
  readonly pending: Map<string, Pending>;
  readonly hookRuns: Set<Promise<void>>;
  count: number;
};

function textRefusal(text: string, owner: SteeringOwner): string | undefined {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_STEER_BYTES || !text.trim()) {
    return "Enter steering text within 16 KiB.";
  }
  if (Buffer.from(text).toString("utf8") !== text || (owner.surface === "studio" && STUDIO_CONTROLS.test(text))) {
    return "Steering text must be valid UTF-8 and follow the surface's input rules.";
  }
}

/** Tracks acknowledgment and request provenance. The signed inbox remains the only input queue. */
export class TurnSteering {
  private turn: Turn | null = null;
  private readonly projected = new Map<string, string>();
  private owner: SteeringOwner | undefined;

  constructor(private readonly session: SessionService, private readonly inbox: LoopInbox, owner?: SteeringOwner) {
    if (owner !== undefined) this.bindOwner(owner);
  }

  bindOwner(owner: SteeringOwner): void {
    if (this.owner || this.turn) throw new Error("Steering ownership must be bound before the turn starts.");
    if (!/^[\x21-\x7e]{1,256}$/.test(owner.principalRef)) throw new Error("Steering needs a bounded principal reference.");
    this.owner = Object.freeze({ ...owner });
  }

  open(turn: number, signal: AbortSignal): void {
    this.turn = { turn, signal, pending: new Map(), hookRuns: new Set(), screening: new AbortController(), count: 0 };
  }

  legacy(targetTurn: number | null): InboxSteeringMeta {
    return { surface: "cli", principalRef: "local-writer", targetTurn };
  }

  admit(text: string, owner: SteeringOwner, revalidate?: () => boolean): Promise<SteeringResult> {
    const turn = this.turn;
    const refuse = (reasonClass: SteeringRefusalReason, reason: string): Promise<SteeringResult> => {
      const surface = owner?.surface;
      if (surface === "chat" || surface === "sdk" || surface === "acp" || surface === "studio") {
        this.session.recordSteeringRefusal(surface, reasonClass);
      }
      return Promise.resolve({ status: "refused", turn: turn?.turn ?? null, reason });
    };
    if (process.env.AMC_NO_SIGN === "1") return Promise.resolve({ status: "refused", turn: turn?.turn ?? null, reason: UNSIGNED_REFUSAL });
    if (!turn || turn.signal.aborted) return refuse("no-active-turn", "There is no active turn to steer.");
    if (agentMarker() !== null || getMode(this.session.workspace) !== "owner") return refuse("agent-mode", "Only the active turn owner can steer.");
    if (!this.owner || owner?.surface !== this.owner.surface || owner?.principalRef !== this.owner.principalRef
      || revalidate?.() === false) return refuse("wrong-owner", "Only the active turn owner can steer.");
    const reason = textRefusal(text, this.owner);
    if (reason) return refuse(typeof text === "string" && Buffer.byteLength(text, "utf8") > MAX_STEER_BYTES ? "oversize" : "invalid-text", reason);
    if (turn.count >= MAX_STEERS_PER_TURN) return refuse("turn-limit", "This turn has reached its limit of four steering submissions.");
    this.session.assertDispatchFence();
    turn.count++;
    const messageId = randomUUID(), steering = { ...this.owner, targetTurn: turn.turn, projection: "identified" } as const;
    const result = new Promise<SteeringResult>((resolve, reject) => turn.pending.set(messageId, { resolve, reject }));
    const hookRun = this.screen(turn, messageId, text, steering, revalidate).catch(error => {
      turn.pending.get(messageId)?.reject(error);
      turn.pending.delete(messageId);
    });
    turn.hookRuns.add(hookRun);
    void hookRun.then(() => turn.hookRuns.delete(hookRun));
    return result;
  }

  private authorized(revalidate?: () => boolean): boolean {
    return process.env.AMC_NO_SIGN !== "1" && agentMarker() === null && getMode(this.session.workspace) === "owner" && (revalidate?.() ?? true);
  }

  private async screen(turn: Turn, messageId: string, text: string, steering: InboxSteeringMeta, revalidate?: () => boolean): Promise<void> {
    const current = () => this.turn === turn && !turn.signal.aborted;
    const denied = await promptHookRefusal({ workspace: this.session.workspace, prompt: text, sessionId: this.session.sessionId,
      signal: AbortSignal.any([turn.signal, turn.screening.signal]), record: row =>
        this.session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row }) });
    if (!current()) return; // The turn-close path owns its disposition.
    this.session.assertDispatchFence();
    if (denied !== undefined || !this.authorized(revalidate)) {
      const unsigned = process.env.AMC_NO_SIGN === "1";
      // A hook's own text names local paths; the answer goes to remote hosts (Studio, ACP), so it carries fixed words.
      const reason = unsigned ? UNSIGNED_REFUSAL : denied === undefined ? "Only the active turn owner can steer."
        : nativeFailureGuidance(denied.kind === "untrusted" ? "AMC_PROMPT_HOOK_UNTRUSTED" : "AMC_PROMPT_HOOK_REFUSED").summary;
      if (!unsigned) this.inbox.recordSteering(steering, { messageId, status: "refused", turn: turn.turn, reason: denied === undefined ? "owner-authority-changed" : "hook-denied" });
      turn.pending.get(messageId)?.resolve({ status: "refused", turn: turn.turn, reason });
      turn.pending.delete(messageId);
      return;
    }
    this.inbox.insert("next-step", text, "steer", { wake: false, demotedFrom: null, steering, steeringMessageId: messageId });
  }

  projectedUser(messageId: string, eventId: string): void {
    if (this.inbox.steeringOf(messageId)) this.projected.set(messageId, eventId);
  }

  /** The existing request seam returns the signed header before the response can offer tools. */
  bindRequest(init: StepRunnerInit, reset: () => void): StepRunnerInit {
    if (this.projected.size === 0) return init;
    return { ...init, llm: { ...(init.llm.pin === undefined ? {} : { pin: init.llm.pin.bind(init.llm) }), prepare: spec => {
      const prepared = init.llm.prepare(spec);
      this.requestPrepared(prepared.headerEventId, reset);
      return prepared;
    } } };
  }

  private requestPrepared(requestEventId: string, reset: () => void): void {
    const turn = this.turn;
    if (!turn || this.projected.size === 0) return;
    const header = this.session.readEvents().find(row => row.id === requestEventId && row.event_type === "request/header");
    const sources = header?.writer_sig && extractEnvelope(header.meta_json)?.turn === turn.turn
      ? parseRequestHeaderMeta(header.meta_json)?.sourceEventIds : undefined;
    if (!sources) throw new Error("The signed request for steering could not be read.");
    const delivered = [...this.projected].filter(([, eventId]) => sources.includes(eventId));
    if (header?.writer_sig === "unsigned" && delivered.some(([id]) => this.inbox.steeringOf(id)?.surface !== "cli")) {
      throw new Error("Turn-owned steering requires a signed request.");
    }
    if (delivered.length > 0) reset();
    for (const [messageId] of delivered) {
      const steering = this.inbox.steeringOf(messageId)!;
      this.inbox.recordSteering(steering, { messageId, status: "consumed", turn: turn.turn, requestEventId, repeatGuardReset: true });
      this.projected.delete(messageId);
      turn.pending.get(messageId)?.resolve({ status: "consumed", turn: turn.turn, requestEventId });
      turn.pending.delete(messageId);
    }
  }

  async close(reason: string): Promise<void> {
    const turn = this.turn;
    this.turn = null; // Close admission synchronously before cleanup or observers run.
    if (!turn) return;
    turn.screening.abort();
    try {
      for (const [messageId, pending] of turn.pending) this.expire(turn.turn, messageId, pending, reason);
      for (const [messageId, steering] of this.inbox.unsettledLegacyClaims()) {
        const status = reason === "cancelled" && !this.projected.has(messageId) ? "dropped" : "not-consumed";
        this.inbox.recordSteering(steering, { messageId, status, turn: turn.turn, reason });
        this.projected.delete(messageId);
      }
    } catch (error) {
      for (const pending of turn.pending.values()) pending.reject(error);
      throw error;
    } finally {
      await Promise.all(turn.hookRuns);
    }
  }

  private expire(turn: number, messageId: string, pending: Pending, reason: string): void {
    const projected = this.projected.get(messageId);
    if (projected) {
      this.session.dropSurfaceEntry({ originEventId: projected, reason: "Steering was not included in a request before the target turn ended." });
      this.projected.delete(messageId);
    }
    this.inbox.cancelNextStep(messageId);
    this.inbox.recordSteering({ ...this.owner!, targetTurn: turn }, { messageId, status: "not-consumed", turn, reason });
    pending.resolve({ status: "not-consumed", turn, reason });
  }
}
