/**
 * The durable half of a dispatch: what the model produced, and how it ended.
 *
 * WHY THIS EXISTS AT ALL. A `ctx.llm.stream()` call that handed chunks to a
 * consumer and wrote nothing would be an unsigned side channel — model output
 * that reached a caller and never reached the log. AMC's whole claim is that a
 * governed run is reconstructable, and a request whose response lives only in
 * the caller's memory breaks it at the first hop. So the seam that dispatches is
 * also the seam that records, and there is no path through it that does one
 * without the other.
 *
 * WHY RECORDING HAPPENS AT SETTLE AND NOT PER `block-end`. Because the keep/drop
 * decision is not knowable until the stream terminates: a `max_tokens` finish
 * retroactively drops every tool call in the response, since a call cut off
 * mid-arguments may mean something other than what it appears to say. Writing a
 * `tool/call` row when the block closed would produce a signed, dispatchable row
 * for a call AMC then decided not to dispatch. Deferring costs the un-recorded
 * tail of an in-flight stream on a crash — which is exactly the crash-loss bound
 * P2.2 already documents at the step boundary, so it introduces no new exposure.
 *
 * WHICH ROW A BLOCK BECOMES. Text and thinking become `assistant/block`. A tool
 * call becomes `tool/call`, because that is the row AMC's surface projection and
 * its request derivation already read a tool_use part out of — its meta carries
 * the call id and tool name, and `assistant/block` has nowhere to put them. A
 * tool call the model emitted is `dispatch: "native"` with no parent token by
 * construction: a code-mode sub-call (P4.5) is dispatched from inside a running
 * program, never decoded from a provider stream, so neither field is a guess.
 *
 * WHAT IS NEVER FABRICATED. An `image` or `tool_result` block arriving in a
 * provider stream has no durable payload this seam can honestly write — an
 * image block carries a digest, not bytes — so it is refused rather than
 * recorded as something else. That is an adapter defect, and a loud one beats a
 * signed row nobody can explain.
 */
import type { SessionEventRef, SessionService } from "../../session/sessionService.js";
import type {
  RecordedBlockRef,
  RecordedCredential,
  RecordedFailure,
  RecordedResidency,
  RecordedUsage,
  RequestOutcomeParams
} from "../../session/requestOutcomeMeta.js";
import { BlockAssembler } from "../blockAssembler.js";
import type { AssembledBlock, StreamAssembly } from "../blockAssembler.js";
import { isFailedFinish } from "../streamChunk.js";
import type { StreamChunk, StreamTokenUsage } from "../streamChunk.js";
import type { LlmFailure } from "../llmFailure.js";
import { isRetryableFailure } from "../retryPolicy.js";
import type { PinnedRoute } from "./adapterRegistry.js";
import { containsCredential, scrubCredential } from "./credentialGuard.js";
import { ReportedModel } from "../../session/reportedModel.js";

/** Thrown when a stream produced a block this seam cannot honestly record. */
export class LlmRecordingError extends Error {
  readonly code = "AMC_LLM_RECORDING_UNRECORDABLE_BLOCK";

  constructor(message: string) {
    super(message);
    this.name = "LlmRecordingError";
  }
}

/** How a recorder is pointed at one dispatch. */
export interface StreamRecorderInit {
  readonly session: SessionService;
  /** The route this call pinned. Its adapter identity lands on the settlement row. */
  readonly pinned: PinnedRoute;
  readonly headerEventId: string;
  readonly requestDigest: string;
  /** What the credentials seam said about the reference — never its value. */
  readonly credential: RecordedCredential;
  /**
   * The value resolved for this request, held ONLY to scrub it back out of
   * provider text before that text is signed. Never recorded, never returned.
   */
  readonly secret: string | null;
  /** Injectable clock, so a duration in a signed row is testable. */
  readonly now: () => number;
  readonly dispatchAttempted?: () => boolean;
}

/** A settled dispatch: the full assembly, and the row that closed it. */
export interface SettledStream {
  readonly webContinuation?: import("../web/webLimits.js").Continuation;
  readonly assembly: StreamAssembly;
  /** The `request/response` or `request/failure` row. */
  readonly outcomeEventId: string;
  /** Null on the success path. */
  readonly failure: LlmFailure | null;
  /** The connection never opened (the code, for example ECONNREFUSED), as in the row. */
  readonly connectFailed?: string;
}

/** What the settlement observer is told: the assembly, the rows written for it, and whether the request failed. */
export interface RecordedSettlement {
  readonly assembly: StreamAssembly;
  readonly outcomeEventId: string;
  readonly failed: boolean;
  readonly blocks: readonly RecordedBlockRef[];
}

/** Keep numeric fields for compatibility; provenance distinguishes missing
 * reports from measured zero, and a failed stream retains its known subtotal. */
function recordUsage(usage: StreamTokenUsage | null, complete = true): RecordedUsage {
  return {
    reported: usage !== null,
    complete: usage !== null && complete,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheReadTokens: usage?.cacheReadTokens ?? null,
    cacheWriteTokens: usage?.cacheWriteTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    ...(usage?.speed === undefined ? {} : { speed: usage.speed })
  };
}

/**
 * How a block's row labels the stop.
 *
 * A truncated block says so in its own row rather than inheriting the stream's
 * finish reason: several blocks can be open at once, so "the stream ended" and
 * "this block was cut off" are different facts about different blocks.
 */
function blockStopReason(record: AssembledBlock, isLast: boolean, finishLabel: string): string | null {
  if (record.outcome.status === "truncated") return "truncated";
  return isLast ? finishLabel : null;
}

export class StreamRecorder {
  private readonly assembler = new BlockAssembler();

  private readonly init: StreamRecorderInit;

  private readonly startedAtMs: number;

  private settled = false;

  private readonly reported: ReportedModel;

  private settlementObserver: ((settlement: RecordedSettlement) => void) | null = null;

  constructor(init: StreamRecorderInit) {
    this.init = init;
    this.startedAtMs = init.now();
    this.reported = new ReportedModel((name) => containsCredential(name, init.secret));
  }

  /** Each name of a model that the provider gives with this answer. */
  readonly hearModel = (name: unknown): void => { this.reported.hear(name); };

  /** Called once, after the settlement rows are written (HP-27: the live preview closes its commitments here). */
  observeSettlement(observer: (settlement: RecordedSettlement) => void): void {
    this.settlementObserver = observer;
  }

  /** Fold one chunk. The grammar runs inside the assembler; violations throw. */
  push(chunk: StreamChunk): void {
    this.assembler.push(chunk);
  }

  /**
   * Settle a stream that reached its terminal finish chunk.
   *
   * A terminal finish can still be a FAILURE — an adapter that decoded an
   * in-band provider error emits `finish` with an `error` reason — and that
   * settles as `request/failure`, not as a response. The alternative would be a
   * `request/response` row whose finish reason says the call failed, which two
   * different queries would then disagree about.
   */
  complete(httpStatus: number): SettledStream {
    const assembly = this.assembler.complete();
    const reason = assembly.finishReason;
    if (reason !== null && isFailedFinish(reason)) {
      return this.record(assembly, {
        kind: reason.kind,
        failure: reason.failure,
        httpStatus
      });
    }
    return this.record(assembly, null, httpStatus);
  }

  /**
   * Settle a stream that ended without a terminal finish — a transport drop, a
   * cancellation, a decode that threw.
   *
   * @param cause short machine-stable reason, recorded on the assembly.
   */
  fail(input: {
    readonly failure: LlmFailure;
    readonly kind: "error" | "aborted";
    readonly httpStatus: number | null;
    readonly cause: string;
    readonly connectFailed?: string;
    readonly residency?: RecordedResidency;
  }): SettledStream {
    const assembly = this.assembler.abort(input.cause);
    return this.record(assembly, { kind: input.kind, failure: input.failure, httpStatus: input.httpStatus,
      ...(input.connectFailed === undefined ? {} : { connectFailed: input.connectFailed }),
      ...(input.residency === undefined ? {} : { residency: input.residency }) });
  }

  private record(
    assembly: StreamAssembly,
    failed: { readonly kind: "error" | "aborted"; readonly failure: LlmFailure; readonly httpStatus: number | null; readonly connectFailed?: string;
      readonly residency?: RecordedResidency } | null,
    successStatus = 0
  ): SettledStream {
    if (this.settled) {
      throw new LlmRecordingError("this dispatch has already been settled; a settlement is written once");
    }
    this.settled = true;
    const finishLabel = failed?.kind ?? assembly.finishReason?.kind ?? "unknown";
    const blocks = this.recordBlocks(assembly, finishLabel);
    const reportedModel = this.reported.value;
    const base = {
      headerEventId: this.init.headerEventId,
      requestDigest: this.init.requestDigest,
      providerId: this.init.pinned.providerId,
      adapterId: this.init.pinned.adapterId,
      adapterVersion: this.init.pinned.adapterVersion,
      durationMs: this.init.now() - this.startedAtMs,
      blocks,
      ...(this.init.dispatchAttempted === undefined ? {} : { dispatchAttempted: this.init.dispatchAttempted() }),
      // "It gave no name" is only known about an answer that came to its end.
      ...(reportedModel === undefined || (reportedModel === null && failed !== null) ? {} : { reportedModel })
    };

    const params: RequestOutcomeParams =
      failed === null
        ? {
            ...base,
            httpStatus: successStatus,
            outcome: "completed",
            // The grammar refuses a successful finish that is not one of these
            // three, so the narrowing below cannot silently reclassify a stream.
            finishReason:
              assembly.finishReason?.kind === "tool_calls" || assembly.finishReason?.kind === "max_tokens"
                ? assembly.finishReason.kind
                : "stop",
            usage: recordUsage(assembly.usage)
          }
        : {
            ...base,
            httpStatus: failed.httpStatus,
            outcome: "failed",
            finishReason: failed.kind,
            failure: this.recordFailure(failed.failure),
            usage: recordUsage(assembly.usage, false),
            // AMC's decision at dispatch time, under the policy this route
            // froze when it registered — recorded beside the provider's facts
            // and never inside them. See ../retryPolicy.ts.
            policy: {
              mode: this.init.pinned.retryPolicy.mode,
              retryable: isRetryableFailure(this.init.pinned.retryPolicy, failed.failure)
            },
            credential: this.init.credential,
            ...(failed.connectFailed === undefined ? {} : { connectFailed: failed.connectFailed }),
            ...(failed.residency === undefined ? {} : { residency: failed.residency })
          };

    const ref: SessionEventRef = this.init.session.recordRequestOutcome(params);
    this.settlementObserver?.({ assembly, outcomeEventId: ref.eventId, failed: failed !== null, blocks });
    return { assembly, outcomeEventId: ref.eventId, failure: failed?.failure ?? null, ...(failed?.connectFailed === undefined ? {} : { connectFailed: failed.connectFailed }) };
  }

  /** Provider facts, with any resolved credential value removed first. */
  private recordFailure(failure: LlmFailure): RecordedFailure {
    return {
      message: scrubCredential(failure.message, this.init.secret),
      code: failure.code,
      status: failure.status ?? null,
      providerRetryAfterMs: failure.providerRetryAfterMs ?? null,
      ...(failure.providerDelayHeader === undefined ? {} : { providerDelayHeader: failure.providerDelayHeader }),
      requestId: failure.requestId ?? null
    };
  }

  /**
   * Write one row per surviving block, and name every dropped one.
   *
   * `ordinal` — not the adapter's `index` — is the durable block index, because
   * adapter indexes are only required to be distinct while a signed sequence
   * must be dense.
   */
  private recordBlocks(assembly: StreamAssembly, finishLabel: string): readonly RecordedBlockRef[] {
    const kept = assembly.blocks.filter((record) => record.outcome.status !== "dropped");
    const lastKept = kept[kept.length - 1];
    return assembly.blocks.map((record) => {
      if (record.outcome.status === "dropped") {
        // A dropped block still reached the consumer's stream, so its content
        // must be committed in a signed row. Returning eventId: null wrote
        // nothing, which meant the model produced bytes a consumer observed and
        // the log could not account for — the unsigned side-channel P2.3's
        // spill shipped, one layer down. It also contradicted the assembler's
        // own stated intent that a dropped block "is still recorded, so 'the
        // model emitted an empty block' stays a fact anyone can read off the
        // log". The row is marked with the drop reason as its stopReason, so a
        // reader can tell a dropped block from a kept one without inferring it.
        return {
          eventId: this.writeDroppedBlock(record, record.outcome.reason),
          ordinal: record.ordinal,
          kind: record.blockKind,
          status: "dropped" as const,
          reason: record.outcome.reason
        };
      }
      const stopReason = blockStopReason(record, record === lastKept, finishLabel);
      return {
        eventId: this.writeBlock(record, stopReason),
        ordinal: record.ordinal,
        kind: record.blockKind,
        status: record.outcome.status,
        reason: null
      };
    });
  }

  /**
   * Record a block that assembly rejected, content and all.
   *
   * Uses whatever survived — the assembled block when there is one, otherwise
   * the raw partial accumulations — so the signed row commits to exactly what
   * the consumer saw. `dropped:<reason>` as the stopReason keeps a dropped row
   * distinguishable from a kept one at a glance, which is the same discipline
   * P2.3 applied to a synthetic close: never silently indistinguishable.
   */
  private writeDroppedBlock(record: AssembledBlock, reason: string): string {
    const stopReason = `dropped:${reason}`;
    const block = record.block;
    // `partial` is non-null EXACTLY when `block` is null (AssembledBlock's own
    // contract), so a CLOSED block that was nonetheless dropped — the
    // max_tokens_truncated tool call is the live case — has its content in
    // `block` and nothing in `partial`. Reading only `partial` recorded an
    // EMPTY payload for exactly those rows, which meant the tool arguments the
    // model produced and the consumer's stream yielded never reached the signed
    // log. That was this same side-channel reopening one branch over, so the
    // content is now taken from whichever of the two actually holds it.
    const rawContent =
      block !== null
        ? block.kind === "text" || block.kind === "thinking"
          ? block.text
          : block.kind === "tool_use"
            ? `${block.name}${block.arguments}`
            : JSON.stringify(block)
        : `${record.partial?.text ?? ""}${record.partial?.toolArguments ?? ""}`;
    const gemini = block !== null && "gemini" in block ? block.gemini : undefined;
    const content = gemini === undefined ? rawContent : JSON.stringify({ type: "amc.gemini-dropped-part", version: 1,
      headerEventId: this.init.headerEventId, gemini, content: rawContent });
    const wireName = block?.kind === "tool_use" ? block.providerWireName : record.partial?.providerWireName;
    return this.init.session.recordAssistantBlock({
      blockIndex: record.ordinal,
      blockKind: record.blockKind === "tool_use" ? "tool_use" : record.blockKind,
      stopReason,
      content: wireName === undefined ? content : JSON.stringify({ type: "amc.provider-tool-drop", version: 1,
        providerName: this.providerName(wireName), content })
    }).eventId;
  }

  private writeBlock(record: AssembledBlock, stopReason: string | null): string {
    const block = record.block;
    if (block === null) {
      // Unreachable: a null block always resolves to a dropped outcome, which
      // never reaches here. Stated rather than assumed, because the alternative
      // to this throw is a signed row with an empty payload.
      throw new LlmRecordingError(
        `block ${record.ordinal} (${record.blockKind}) survived assembly with no content to record`
      );
    }
    const session = this.init.session;
    switch (block.kind) {
      case "text":
      case "thinking":
        return session.recordAssistantBlock({
          blockIndex: record.ordinal,
          blockKind: block.kind,
          stopReason,
          content: block.text,
          ...(block.gemini === undefined ? {} : { gemini: { ...block.gemini, headerEventId: this.init.headerEventId } }),
          ...(block.openai === undefined ? {} : { openai: { ...block.openai, headerEventId: this.init.headerEventId } }),
          ...(block.kind !== "thinking" || block.anthropic === undefined ? {} : { anthropic: { ...block.anthropic, headerEventId: this.init.headerEventId } })
        }).eventId;
      case "tool_use":
        return session.recordToolCall({
          toolCallId: block.id,
          toolName: block.name,
          ...(block.providerWireName === undefined ? {} : { providerName: this.providerName(block.providerWireName) }),
          dispatch: "native",
          parentToken: null,
          args: block.arguments,
          ...(block.gemini === undefined ? {} : { gemini: { ...block.gemini, headerEventId: this.init.headerEventId } })
        }).eventId;
      case "image":
      case "audio":
      case "tool_result":
        throw new LlmRecordingError(
          `adapter ${this.init.pinned.adapterId}@${this.init.pinned.adapterVersion} emitted a ${block.kind} block; ` +
            `a provider stream produces model output, and none of these kinds has a durable payload this seam can record`
        );
    }
  }

  private providerName(wireName: string) {
    return { version: 1 as const, wireName, headerEventId: this.init.headerEventId,
      encoderId: this.init.pinned.encoderId, encoderVersion: this.init.pinned.encoderVersion };
  }
}
