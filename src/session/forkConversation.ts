/** A fork snapshots the verified surface; it never replays parent side effects. */
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { answerWriters, type AnswerWriter } from "./answerWriters.js";
import { readEventPayload } from "./eventPayload.js";
import { parseRequestHeaderMeta } from "./requestHeaderMeta.js";
import { historyRefuse } from "./sessionHistoryReader.js";
import type { SessionService, SessionEventRef } from "./sessionService.js";
import { extractEnvelope } from "./sessionTypes.js";
import { foldSurfaceEntries } from "./surfaceProjection.js";
import { inspectSpillObject } from "./spill/spillStore.js";
import { readPersonWords } from "./spill/spillInput.js";
import { DEFAULT_SPILL_POLICY, extractSpillRef } from "./spill/spillTypes.js";
import { OLLAMA_CHAT_ID } from "../llm/providers/ollamaContract.js";
import { OLLAMA_CALL_KEY_PREFIX, readOllamaCallKey } from "../llm/providers/ollamaToolIdentity.js";
import { copiedOllamaCalls, offeredOllamaCall, type OllamaCall } from "../llm/request/ollamaCalls.js";
import { offersAs } from "../llm/request/requestSources.js";
import { assertNativeFileBytes } from "../attachments/nativeImageInput.js";
import { NATIVE_ORDERED_INPUT_FORMAT } from "../attachments/nativeOrderedInput.js";
import { broughtByTool } from "../agent/toolPictures.js";
import { holdsAboutYou } from "../prompt/context/aboutYouContext.js";

export function assertForkTurns(rows: readonly EvidenceEvent[]): void {
  let active: number | null = null, last = 0, ended = false;
  for (const row of rows) {
    if (!["turn/start", "turn/end", "turn/seal"].includes(row.event_type)) continue;
    const turn = extractEnvelope(row.meta_json)?.turn;
    const metadata = JSON.parse(row.meta_json) as { turn?: unknown };
    if (!Number.isSafeInteger(turn) || metadata.turn !== turn) historyRefuse("TAMPERED", "Parent turn boundary identities disagree.");
    if (row.event_type === "turn/start") {
      if (active !== null || turn !== last + 1) historyRefuse("TAMPERED", "Parent turn starts overlap or are not sequential.");
      active = turn!; ended = false;
    } else if (row.event_type === "turn/end") {
      if (active !== turn || ended) historyRefuse("TAMPERED", "Parent turn ending has no unique active turn.");
      ended = true;
    } else {
      if (active !== turn || !ended) historyRefuse("UNSEALED", "Parent turn seal has no completed turn ending.");
      last = turn!; active = null;
    }
  }
}

/** Where a copy ends that leaves out an answer without an end: at the last finished one, 0 when none is. Undefined when the newest answer is finished, so the copy takes all of the chat. */
export function lastFinishedTurn(rows: readonly EvidenceEvent[]): number | undefined {
  const last = (type: string): number => Math.max(0, ...rows.filter(row => row.event_type === type).map(row => extractEnvelope(row.meta_json)?.turn ?? 0));
  const begun = last("turn/start"), finished = last("turn/seal");
  return begun === finished ? undefined : finished;
}

export function selectForkPrefix(rows: readonly EvidenceEvent[], forkTurn?: number): { rows: readonly EvidenceEvent[]; forkTurn: number } {
  if (forkTurn !== undefined && (!Number.isSafeInteger(forkTurn) || forkTurn < 0)) {
    historyRefuse("INVALID_INPUT", "Fork turn must be a nonnegative safe integer.");
  }
  const starts = rows.filter(row => row.event_type === "turn/start");
  const latest = starts.at(-1);
  const turn = forkTurn ?? (latest ? extractEnvelope(latest.meta_json)!.turn : 0);
  if (turn === 0) {
    const first = rows.findIndex(row => row.event_type === "turn/start");
    return { rows: first < 0 ? rows : rows.slice(0, first), forkTurn: 0 };
  }
  const matchingStarts = starts.filter(row => extractEnvelope(row.meta_json)!.turn === turn);
  const seals = rows.filter(row => row.event_type === "turn/seal" && extractEnvelope(row.meta_json)!.turn === turn);
  if (matchingStarts.length !== 1 || seals.length !== 1 || rows.indexOf(seals[0]!) <= rows.indexOf(matchingStarts[0]!)) {
    historyRefuse("UNSEALED", "Fork turn must identify one complete sealed parent turn; recover the parent explicitly or select an earlier sealed turn.");
  }
  const prefix = forkTurn === undefined ? rows : rows.slice(0, rows.indexOf(seals[0]!) + 1);
  assertForkTurns(prefix);
  return { rows: prefix, forkTurn: turn! };
}

/** The size and digest of the whole text of a very long result. It stays in the old chat, and the note of the copy names it. */
function wholeResult(source: EvidenceEvent): { readonly whole?: { readonly bytes: number; readonly sha256: string } } {
  const ref = source.event_type === "tool/result" ? extractSpillRef(source.meta_json) : null;
  return ref === null ? {} : { whole: { bytes: ref.bytes, sha256: ref.contentSha256 } };
}

export interface ForkPart {
  readonly source: EvidenceEvent;
  readonly copy: (session: SessionService) => SessionEventRef;
  /** What the AI of the old chat was thinking, not what it said. */
  readonly thought?: true;
  /** What the next request needs to send this call back to Ollama. */
  readonly call?: OllamaCall;
}

/** Reads what the record of this chat says about its calls of Ollama, with the checks of a request that sends them back. */
function ollamaCalls(workspace: string, rows: readonly EvidenceEvent[], byId: ReadonlyMap<string, EvidenceEvent>): (row: EvidenceEvent, key: unknown, name: unknown) => OllamaCall | null {
  const copied = copiedOllamaCalls(rows);
  return (row, key, name) => {
    try { readOllamaCallKey(key as string); } catch { return null; }
    if ((JSON.parse(row.meta_json) as { providerName?: unknown }).providerName === undefined) return copied.get(row.id) ?? null;
    const found = offeredOllamaCall(rows, byId, row);
    if (typeof found === "string") return null;
    const read = readEventPayload(workspace, found.offered);
    return read.status === "ok" && offersAs(read.bytes, found.offered, found.call.wireName, String(name)) ? found.call : null;
  };
}

/** The AI that this chat asked last. A copy that asked nothing yet goes on with the AI of its last answer. */
function lastAsked(rows: readonly EvidenceEvent[]): Pick<AnswerWriter, "provider" | "model"> | undefined {
  const header = parseRequestHeaderMeta(rows.filter(row => row.event_type === "request/header").at(-1)?.meta_json ?? "{}");
  return header ? { provider: header.providerId, model: header.model } : [...answerWriters(rows).values()].at(-1);
}

/** Preflight every byte and supported dependency BEFORE a child or writer exists.
 * Sound and the replay of Gemini need their own provenance contracts.
 * Refuse them rather than copy dangling refs. Of a very long result the AI saw a short form:
 * the copy holds the same bytes, without the reference to the whole text (`wholeResult`).
 * A picture of the person stands whole in its own row, so its copy needs no row of the inbox.
 * `./forkWords.ts` copies the words alone, which need none of these.
 * `next`: who answers in the copy, when it can be another AI than until now.
 */
export function prepareForkConversation(workspace: string, rows: readonly EvidenceEvent[], next?: { readonly provider: string; readonly model?: string | null }): readonly ForkPart[] {
  const byId = new Map(rows.map(row => [row.id, row])), callOf = ollamaCalls(workspace, rows, byId);
  const pending = new Set<string>(), completed = new Set<string>();
  const entries = foldSurfaceEntries(rows), asked = next && lastAsked(rows);
  // A picture goes along to the AI that answered after it. Another one may take none, or not this kind.
  const seen = next === undefined || (asked?.provider === next.provider && (next.model == null || next.model === asked.model))
    ? entries.map(({ role }) => role).lastIndexOf("assistant") : -1;
  let before: { readonly turn: number | null; readonly input: unknown } | undefined;
  const parts = entries.flatMap((entry, index): ForkPart | readonly ForkPart[] => {
    const source = byId.get(entry.sourceEventId);
    if (!source || source.event_hash !== entry.sourceEventHash || source.payload_sha256 !== entry.part.sha256) {
      return historyRefuse("TAMPERED", "Fork surface has inconsistent source provenance.");
    }
    const meta = JSON.parse(source.meta_json) as Record<string, unknown>;
    const providerName = meta.providerName as { encoderId?: unknown } | undefined;
    // The copy goes on without the pictures that a tool brought. The AI can ask for them again.
    if (entry.role === "user" && broughtByTool(source, rows)) return [];
    // The words and pictures of one question stand in one turn, or name the same row of the inbox. The copy has neither, so its rows say it themselves.
    const { turn } = extractEnvelope(source.meta_json)!, input = meta.sourceInputEventId;
    const sameMessage = meta.sameMessage === true || (input !== undefined && before !== undefined
      && (input === before.input || (source.event_type === "user/attachment" && turn !== null && turn === before.turn)));
    if (entry.role === "user") before = { turn, input };
    const long = ["user/message", "user/attachment"].includes(source.event_type) && extractSpillRef(source.meta_json) !== null;
    const longResult = source.event_type === "tool/result" ? extractSpillRef(source.meta_json) : null;
    const ollama = source.event_type === "tool/call" && (providerName?.encoderId === OLLAMA_CHAT_ID || String(meta.toolCallId).startsWith(OLLAMA_CALL_KEY_PREFIX));
    const call = ollama ? callOf(source, meta.toolCallId, meta.toolName) : null;
    // A call of Ollama goes back only to the model that made it.
    const same = next === undefined || (next.provider === "ollama" && (next.model == null || next.model === call?.model));
    if ((meta.spilled != null && !long && longResult === null) || meta.gemini !== undefined
        || (meta.sourceInputFormat !== undefined && meta.sourceInputFormat !== NATIVE_ORDERED_INPUT_FORMAT) || entry.part.kind === "audio"
        || providerName?.encoderId === "gemini-generate-content"
        || (ollama && (call === null || !same))) {
      return historyRefuse("UNSUPPORTED_FORMAT", "Fork cannot yet copy sound or provider-specific replay provenance; no child was created.");
    }
    const payload = readEventPayload(workspace, source), whole = long ? readPersonWords(workspace, source, rows, payload) : payload;
    // The rules for keeping can delete a picture or a file. The words can then go on without it.
    if (source.event_type === "user/attachment" && whole.status !== "ok") return historyRefuse("UNSUPPORTED_FORMAT", "An attachment is not kept any more; no child was created.");
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== source.payload_sha256) {
      return historyRefuse("TAMPERED", "Fork conversation payload is unavailable or does not match its signed digest.");
    }
    if (longResult?.locator != null && ["tampered", "invalid-locator"].includes(inspectSpillObject(workspace, longResult).status)) {
      return historyRefuse("TAMPERED", "The kept text of a long result does not match its signed digest.");
    }
    if (whole.status !== "ok") return historyRefuse("TAMPERED", "Fork conversation payload is unavailable or does not match its signed digest.");
    const content = Buffer.from(whole.bytes);
    let copy: ForkPart["copy"];
    if (entry.role === "system" && entry.part.kind === "text") {
      const text = content.toString("utf8");
      if (!Buffer.from(text).equals(content)) return historyRefuse("TAMPERED", "Fork system text is not valid UTF-8.");
      copy = session => session.recordSystemPrompt(text);
    } else if (entry.role === "user" && source.event_type === "user/attachment" && ["text", "image"].includes(entry.part.kind)) {
      if (typeof meta.filename !== "string" || typeof meta.mimeType !== "string" || meta.bytes !== content.length) {
        return historyRefuse("TAMPERED", "Fork attachment metadata does not match its signed content.");
      }
      const filename = meta.filename, mimeType = meta.mimeType, kind = entry.part.kind as "text" | "image";
      if (kind === "image") assertNativeFileBytes(content, mimeType);
      // Without `next` a picture that never came through the inbox needs no answer (`ingestAttachment` records such ones).
      if (kind === "image" && index > seen && (next !== undefined || input !== undefined)) return historyRefuse("UNSUPPORTED_FORMAT", "Fork copies a picture only for the AI that answered after it; no child was created.");
      copy = session => session.recordUserAttachment({ filename, mimeType, kind, content, sameMessage });
    } else if (entry.role === "user" && entry.part.kind === "text") {
      // Keep the byte round trip exact: malformed UTF-8 is not a user message.
      const text = content.toString("utf8");
      if (!Buffer.from(text).equals(content)) return historyRefuse("TAMPERED", "Fork user text is not valid UTF-8.");
      // The copy can go to an AI that may not see the person's lines. Its first message brings the snapshot of that day.
      if (holdsAboutYou(text)) return [];
      copy = session => session.recordUserMessage(text, undefined, undefined, sameMessage);
    } else if (entry.role === "assistant" && ["text", "thinking"].includes(entry.part.kind)) {
      const blockKind = entry.part.kind, blockIndex = Number.isSafeInteger(meta.blockIndex) ? meta.blockIndex as number : index;
      const stopReason = typeof meta.stopReason === "string" ? meta.stopReason : null;
      copy = session => session.recordAssistantBlock({ blockKind, blockIndex, stopReason, content });
    } else if (entry.role === "assistant" && entry.part.kind === "tool_use" && source.event_type === "tool/call") {
      const { toolCallId, toolName, dispatch, parentToken } = meta;
      if (typeof toolCallId !== "string" || !toolCallId || typeof toolName !== "string" || !toolName
          || (dispatch !== "native" && dispatch !== "code") || (parentToken !== null && typeof parentToken !== "string")
          || pending.has(toolCallId) || completed.has(toolCallId)) return historyRefuse("TAMPERED", "Fork tool call is malformed or ambiguous.");
      pending.add(toolCallId);
      copy = session => session.recordToolCall({ toolCallId, toolName, dispatch, parentToken, args: content });
    } else if (entry.role === "tool" && entry.part.kind === "tool_result" && source.event_type === "tool/result") {
      const { toolCallId, outcome, exitCode, timedOut, denied } = meta;
      if (content.length > DEFAULT_SPILL_POLICY.maxInlineBytes || outcome === "TOOL_OUTCOME_UNKNOWN") {
        return historyRefuse("UNSUPPORTED_FORMAT", "Fork requires settled tool results within the inline limit; unknown side effects need explicit reconciliation.");
      }
      if (typeof toolCallId !== "string" || !pending.delete(toolCallId) || typeof outcome !== "string"
          || !["OK", "ERROR", "DENIED", "CANCELLED", "TOOL_OUTCOME_UNKNOWN"].includes(outcome)
          || (exitCode !== null && !Number.isSafeInteger(exitCode)) || typeof timedOut !== "boolean" || typeof denied !== "boolean") {
        return historyRefuse("TAMPERED", "Fork tool result is malformed or has no unique preceding call.");
      }
      completed.add(toolCallId);
      copy = session => session.recordToolResult({ toolCallId, outcome: outcome as "OK" | "ERROR" | "DENIED" | "CANCELLED" | "TOOL_OUTCOME_UNKNOWN",
        exitCode: exitCode as number | null, timedOut, denied, content });
    } else {
      return historyRefuse("UNSUPPORTED_FORMAT", "Fork conversation contains an unsupported role, kind or source event; no child was created.");
    }
    return { source, copy, ...(entry.part.kind === "thinking" && { thought: true as const }), ...(call && { call }) };
  });
  if (pending.size) historyRefuse("UNSEALED", "Fork conversation has unresolved tool calls; reconcile the parent explicitly.");
  return parts;
}

/** What was written: the payload of a row, or all of a long message or a large picture, which each chat keeps under its own name. */
function writtenDigest(session: SessionService, eventId: string, payloadSha256: string, source: EvidenceEvent): readonly [string, string] {
  const long = source.event_type.startsWith("user/") ? extractSpillRef(source.meta_json) : null;
  if (long === null) return [payloadSha256, source.payload_sha256];
  const copied = session.readEvents().find(row => row.id === eventId);
  return [(copied && extractSpillRef(copied.meta_json)?.contentSha256) ?? "", long.contentSha256];
}

/** `writers`: who wrote the answers of the old chat. The new chat has another AI, so its record names them again. */
export function copyForkConversation(session: SessionService, parts: readonly ForkPart[], writers: ReadonlyMap<string, AnswerWriter>): void {
  for (const part of parts) {
    const copied = part.copy(session);
    const [now, before] = writtenDigest(session, copied.eventId, copied.payloadSha256, part.source);
    if (now !== before) {
      historyRefuse("UNSUPPORTED_FORMAT", "Current input or redaction policy changed inherited bytes; the partial child was not admitted.");
    }
    const forkSource = { ...wholeResult(part.source), sessionId: part.source.session_id, eventId: part.source.id, eventHash: part.source.event_hash,
      turn: extractEnvelope(part.source.meta_json)!.turn };
    // A copied thought belongs to an earlier answer. Request assembly asks this mark who gets it back (historyRuleTwo.ts).
    // The request that offered a copied call is in the old chat. This says what AMC read there (ollamaCalls.ts).
    const writer = writers.get(part.source.id);
    const facts = { copiedEventId: copied.eventId, forkSource, ...(writer && { writer }), ...(part.thought && { copiedThought: true }), ...(part.call && { copiedCall: part.call }) };
    session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(facts), meta: facts });
  }
}
