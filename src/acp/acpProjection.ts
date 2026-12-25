import { broughtByTool } from "../agent/toolPictures.js";
import { isToolContext } from "../agent/agentDriverSupport.js";
import { UNSIGNED } from "../agent/runReport.js";
import { compactionSummaryRows } from "../agent/compaction/summaryPrompt.js";
import { readEventPayload, type EventPayloadRead } from "../session/eventPayload.js";
import { readPersonWords } from "../session/spill/spillInput.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { projectAcpAttachment } from "./acpImageHistory.js";
import { acpToolCallView } from "./acpToolCallView.js";
import { MAX_CHAT_LINE_BYTES } from "../wire/ndjsonFraming.js";
import { ACP_MAX_TURN_UPDATE_BYTES } from "./acpCommittedUpdates.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { projectCurrentAcpPlan } from "./acpPlanProjection.js";
import { summaryOf } from "../session/openaiItemMeta.js";
import { failedRequestBlocks } from "../session/historyRule.js";
import { NativeAudioProvenanceError, validateNativeAudioProvenance } from "../session/nativeAudioProvenance.js";

/**
 * Turning signed session rows into ACP `session/update` notifications
 * (plan P7.1a).
 *
 * THERE IS NO TOKEN STREAMING HERE, AND THERE CANNOT BE IN THIS SLICE.
 * `StreamRecorder.recordBlocks` writes one row per COMPLETED block of a
 * COMPLETED model response, and rows are the only signed artifact AMC has. So
 * the smallest unit of assistant text this projection can honestly emit is a
 * whole block. A per-token ACP stream would have to be read off the raw provider
 * stream, bypassing the ledger -- which is precisely the unsigned side channel
 * the recorder exists to close. A client watching in an editor therefore sees
 * text arrive in block-sized pieces, not character by character, and sees them
 * when the turn's rows have been written rather than as the model speaks.
 *
 * That is a real limitation of this slice and it is stated rather than dressed
 * up: ACP's `PromptResponse` carries no content field, so ALL content reaches
 * the client through these notifications.
 *
 * A ROW WITHOUT PROVENANCE IS NOT PROJECTED. An unsigned row is content AMC
 * cannot vouch for, and handing it to a client that will render it as the
 * agent's own words would launder it. Such rows are skipped and counted, and the
 * count is reported so a caller can refuse the whole turn rather than quietly
 * showing less than happened.
 */



export interface AcpSessionUpdate {
  readonly sessionUpdate: string;
  readonly [field: string]: unknown;
}

export interface AcpProjectedUpdate {
  readonly seq: number;
  readonly eventId: string;
  readonly eventHash: string;
  readonly update: AcpSessionUpdate;
}

export interface ProjectedUpdates {
  /** Present only for callers requesting stable committed event identities. */
  readonly entries?: readonly AcpProjectedUpdate[];
  readonly updates: readonly AcpSessionUpdate[];
  /** How many rows were skipped for having no signature. */
  readonly unsigned: number;
}

/**
 * Project the rows a prompt produced.
 *
 * The caller passes the whole session's rows and the count it has already
 * projected; only the tail is turned into updates. Without that cursor a second
 * prompt would re-send the first prompt's entire output, which a client renders
 * as the agent repeating itself.
 */
export function projectSessionUpdates(
  workspace: string,
  events: readonly EvidenceEvent[],
  from: number,
  options: { readonly includeUser?: boolean; readonly to?: number; readonly includeEventIdentity?: boolean; readonly includeCurrentPlans?: boolean;
    /** Committed `thinking` blocks as `agent_thought_chunk` (only for clients that negotiated it; SH-UI-04). */
    readonly includeThoughts?: boolean;
    /** Local bounded collection only: no replay array is retained. Discard collected state if projection throws or returns unsigned rows. */
    readonly collectUpdate?: (update: AcpSessionUpdate, source: EvidenceEvent) => void } = {}
): ProjectedUpdates {
  const to = options.to ?? events.length;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > events.length) {
    throw new AcpFailure(ACP_ERROR.invalidParams, "Invalid committed projection range.");
  }
  if (options.collectUpdate && (!options.includeUser || options.includeEventIdentity)) {
    throw new AcpFailure(ACP_ERROR.invalidParams, "A local collector requires faithful user replay and cannot request a second replay array.");
  }
  const updates: AcpSessionUpdate[] = [];
  const entries: AcpProjectedUpdate[] = [];
  let unsigned = 0;
  let historyBytes = 0;
  if (options.includeUser) {
    try { validateNativeAudioProvenance(workspace, events); }
    catch (error) { throw new AcpFailure(ACP_ERROR.internal, "Original signed audio history cannot be faithfully replayed; no prefix was emitted.",
      { reason: error instanceof NativeAudioProvenanceError ? error.reason : "evidence-inconsistent" }); }
  }

  // A compaction summary step's prompt and answer are context aids, not conversation.
  const inSummaryStep = compactionSummaryRows(events);
  const failed = failedRequestBlocks(events); // HP-54: a cut-off reply (or call) the loop asked again is not replayed
  for (const event of events.slice(from, to)) {
    // `UNSIGNED` is IMPORTED, not restated. This file declared its own
    // `"UNSIGNED"` while the ledger writes `"unsigned"`, so this comparison
    // matched nothing and the guard could not fire -- under the docstring above
    // asserting that unprovenanced rows are never projected. A guard that cannot
    // fail is worse than no guard, because it reads as protection.
    if (event.writer_sig === UNSIGNED) {
      unsigned += 1;
      continue;
    }
    if (inSummaryStep(event) || failed.get(event.id) === true) continue;
    // Reuse only this row's bytes for rendering. Each subsequent projection reads and checks the payload again.
    const replay = options.includeUser && (event.event_type === "user/message" || event.event_type === "tool/result"
      || (event.event_type === "assistant/block" && metaOf(event)["blockKind"] === "text"))
      ? readEventPayload(workspace, event) : undefined;
    if (replay && replay.status !== "ok") {
      throw new Error("Session history payload is unavailable; cannot faithfully replay the conversation.");
    }
    const currentPlan = options.includeCurrentPlans ? projectCurrentAcpPlan(workspace, event, events) : null;
    const update = currentPlan ?? (options.includeUser && event.event_type === "user/attachment"
      ? broughtByTool(event, events) ? null : projectAcpAttachment(workspace, event, events)
      : options.includeUser && event.event_type === "user/message"
        ? userUpdate(personText(workspace, event, events, replay)) : updateFor(workspace, event, options.includeThoughts === true, replay));
    if (update) {
      if (options.includeUser) {
        // The replay array is preflighted before session/load emits ANY prefix.
        // Local collectors retain their own bounded state; no frame leaves this program then, so a large picture passes.
        const bytes = Buffer.byteLength(JSON.stringify({ sessionId: event.session_id, update }), "utf8");
        if (bytes > (options.collectUpdate ? MAX_CHAT_LINE_BYTES : 900_000) || (!options.collectUpdate && historyBytes + bytes > ACP_MAX_TURN_UPDATE_BYTES)) {
          throw new AcpFailure(ACP_ERROR.internal,
            "Session history exceeds the ACP replay frame or aggregate bound; no partial replay is available.", { reason: "history-output-limit" });
        }
        historyBytes += bytes;
      }
      if (options.collectUpdate) options.collectUpdate(update, event);
      else updates.push(update);
      if (options.includeEventIdentity) {
        const envelope = extractEnvelope(event.meta_json);
        if (!envelope) throw new AcpFailure(ACP_ERROR.internal, "Committed update has no session sequence identity.");
        entries.push({ seq: envelope.seq, eventId: event.id, eventHash: event.event_hash, update });
      }
    }
  }

  return { updates, unsigned, ...(options.includeEventIdentity ? { entries } : {}) };
}

/** The whole message, also when it is longer than one signed row holds. */
function personText(workspace: string, event: EvidenceEvent, events: readonly EvidenceEvent[], payload?: EventPayloadRead): string | null {
  const words = readPersonWords(workspace, event, events, payload);
  if (words.status !== "ok") throw new AcpFailure(ACP_ERROR.internal,
    "Committed ACP text payload is unavailable; the stream cannot faithfully continue.", { reason: `payload-${words.status}` });
  return words === payload ? payloadText(workspace, event, payload) : words.bytes.toString("utf8");
}

function userUpdate(text: string | null): AcpSessionUpdate | null {
  // The runtime-context snapshot the pre-step committed (GAP-WP39) and a tool's context are harness context, not something the client said.
  return text === null || isContextSnapshot(text) || isToolContext(text) ? null : { sessionUpdate: "user_message_chunk", content: { type: "text", text } };
}

function updateFor(workspace: string, event: EvidenceEvent, includeThoughts: boolean, replay?: EventPayloadRead): AcpSessionUpdate | null {
  const meta = metaOf(event);

  if (event.event_type === "assistant/block") {
    // Text blocks become message chunks and, when the client asked for them,
    // recorded thinking blocks become thought chunks. A tool_use block is
    // reported through `tool/call` below, and emitting both would show the
    // same action twice.
    const kind = meta["blockKind"];
    if (kind !== "text" && !(includeThoughts && kind === "thinking")) return null;
    const text = payloadText(workspace, event, replay);
    if (text === null) return null;
    if (kind === "thinking" && text === "") return { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: summaryOf(meta["openai"]) } };
    return { sessionUpdate: kind === "text" ? "agent_message_chunk" : "agent_thought_chunk", content: { type: "text", text } };
  }

  if (event.event_type === "tool/call") {
    const toolCallId = meta["toolCallId"];
    if (typeof toolCallId !== "string") return null;
    const toolName = typeof meta["toolName"] === "string" ? meta["toolName"] : "tool";
    return {
      sessionUpdate: "tool_call",
      toolCallId,
      // Standard kind/title/locations from the signed row's name and frozen
      // arguments (src/acp/acpToolCallView.ts); the arguments themselves are
      // not sent.
      ...acpToolCallView(workspace, toolName, payloadJson(workspace, event)),
      // `pending` rather than `in_progress`: the row records that the call was
      // decided on, and the ledger has no separate "started" moment to read.
      status: "pending"
    };
  }

  if (event.event_type === "tool/result") {
    const toolCallId = meta["toolCallId"];
    if (typeof toolCallId !== "string") return null;
    const text = payloadText(workspace, event, replay);
    return {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: meta["outcome"] === "OK" ? "completed" : "failed",
      ...(meta["outcome"] === "TOOL_OUTCOME_UNKNOWN" ? { _meta: { "dev.agentmaturity.amc": { outcome: "TOOL_OUTCOME_UNKNOWN" } } } : {}),
      ...(text === null ? {} : { content: [{ type: "content", content: { type: "text", text } }] })
    };
  }

  return null;
}

/** The row's committed JSON payload, or null when it is not a JSON object (never a thrown refusal: locations are optional). */
function payloadJson(workspace: string, event: EvidenceEvent): unknown {
  try {
    const text = payloadText(workspace, event);
    const value: unknown = text === null ? null : JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function metaOf(event: EvidenceEvent): Record<string, unknown> {
  try {
    return JSON.parse(event.meta_json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The row's lossless text, or an explicit refusal when it cannot be read.
 *
 * A payload that was pruned, archived or spilled is NOT rendered as a
 * placeholder string the way `readAgentRunSummary` does for a human-facing
 * report. Refuse the projection instead of advancing past missing content: a
 * silently shortened stream would falsely imply faithful delivery.
 */
function payloadText(workspace: string, event: EvidenceEvent, payload = readEventPayload(workspace, event)): string | null {
  if (payload.status !== "ok") throw new AcpFailure(ACP_ERROR.internal,
    "Committed ACP text payload is unavailable; the stream cannot faithfully continue.", { reason: `payload-${payload.status}` });
  if (sha256Hex(payload.bytes) !== event.payload_sha256) throw new Error("ACP payload does not match its committed digest.");
  const text = payload.bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(payload.bytes)) throw new AcpFailure(ACP_ERROR.internal, "Committed ACP text is not lossless UTF-8.");
  return text;
}
