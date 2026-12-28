/**
 * What a request needs to send an earlier tool call back to Ollama: the model that was asked, and the name that the
 * function had in that request.
 *
 * AMC made the number of such a call itself, so the number alone proves nothing. In its own chat a call names the signed
 * request that offered the function. A copy of the chat has no such request, and never claims one: there a signed row
 * beside the call says both facts again, as AMC read them in the old chat (src/session/forkConversation.ts).
 */
import { z } from "zod";
import { parseRequestHeaderMeta } from "../../session/requestHeaderMeta.js";
import type { EvidenceEvent } from "../../types.js";
import { OLLAMA_CHAT_ID, OLLAMA_CHAT_VERSION } from "../providers/ollamaContract.js";

const callSchema = z.object({ encoderId: z.literal(OLLAMA_CHAT_ID), encoderVersion: z.literal(OLLAMA_CHAT_VERSION),
  model: z.string().min(1), wireName: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict();
const besideSchema = z.object({ copiedEventId: z.string(), forkSource: z.object({ sessionId: z.string(), eventId: z.string(), eventHash: z.string() }), copiedCall: callSchema });
export type OllamaCall = Readonly<z.infer<typeof callSchema>>;

/** By the id of the copied row. A call that no signed row speaks of has none, and nothing may guess it. */
export function copiedOllamaCalls(rows: readonly EvidenceEvent[]): ReadonlyMap<string, OllamaCall> {
  return new Map(rows.flatMap(row => {
    const beside = row.event_type === "audit" && row.meta_json.includes("copiedCall") ? besideSchema.safeParse(JSON.parse(row.meta_json)) : null;
    return beside?.success ? [[beside.data.copiedEventId, beside.data.copiedCall] as const] : [];
  }));
}

interface OfferedOllamaCall {
  readonly call: OllamaCall;
  /** The signed request, and the row with the functions that it offered. Whoever asks still reads that row and looks for the name. */
  readonly asked: EvidenceEvent;
  readonly offered: EvidenceEvent;
}

/** The earlier request of the same chat that offered this call, or why the record does not hold it. */
export function offeredOllamaCall(events: readonly EvidenceEvent[], byId: ReadonlyMap<string, EvidenceEvent>, row: EvidenceEvent): OfferedOllamaCall | string {
  const named = (JSON.parse(row.meta_json) as { providerName?: Record<string, unknown> }).providerName;
  const asked = typeof named?.headerEventId === "string" ? byId.get(named.headerEventId) : undefined;
  const header = asked?.event_type === "request/header" ? parseRequestHeaderMeta(asked.meta_json) : null;
  if (!asked || !header || header.encoderId !== OLLAMA_CHAT_ID || header.encoderVersion !== OLLAMA_CHAT_VERSION || row.event_type !== "tool/call"
      || events.indexOf(asked) >= events.indexOf(row) || named?.version !== 1 || named.encoderId !== header.encoderId || named.encoderVersion !== header.encoderVersion) {
    return "Ollama replay does not resolve to its original earlier request, model and signed payload";
  }
  const offered = header.toolSchemaEventId === null ? undefined : byId.get(header.toolSchemaEventId);
  if (offered?.event_type !== "request/tools" || offered.payload_sha256 !== header.toolSchemaSha256 || events.indexOf(offered) >= events.indexOf(asked)) return "Ollama call lacks its original offered schema commitment";
  const call = callSchema.safeParse({ encoderId: header.encoderId, encoderVersion: header.encoderVersion, model: header.model, wireName: named.wireName });
  return call.success ? { call: call.data, asked, offered } : "Ollama historical call was not bound to that request's exact offered function";
}
