/**
 * Who wrote each answer of a chat, and when.
 *
 * The AI of a chat did not write every answer in it. A chat can go on with another AI, which gets a copy of the words, and
 * a run can move to a reserve AI in the middle. The request before an answer names the AI that was asked. A copied answer
 * has no request of its own: the signed row beside it names its writer, as `copyForkConversation` found it in the old chat.
 */
import { z } from "zod";
import type { EvidenceEvent } from "../types.js";
import { readReportedModel } from "./reportedModel.js";
import { parseRequestHeaderMeta } from "./requestHeaderMeta.js";

const writerSchema = z.object({ provider: z.string().min(1).max(200), model: z.string().max(400), at: z.number().int().positive(),
  /** The model that the provider says it answered with; null when it gave no name. */
  answered: z.string().max(402).nullish() });
const copiedSchema = z.object({ copiedEventId: z.string(), writer: writerSchema });
export type AnswerWriter = Readonly<z.infer<typeof writerSchema>>;

/** By the id of the answer's row. An answer of an unknown writer has none, and nothing may guess one. */
export function answerWriters(rows: readonly EvidenceEvent[]): ReadonlyMap<string, AnswerWriter> {
  const writers = new Map<string, AnswerWriter>();
  let asked: Pick<AnswerWriter, "provider" | "model"> | null = null;
  let parts: string[] = [];
  for (const row of rows) {
    if (row.event_type === "request/header") {
      const header = parseRequestHeaderMeta(row.meta_json);
      asked = header && { provider: header.providerId, model: header.model };
      parts = [];
    } else if (row.event_type === "assistant/block" && asked) {
      writers.set(row.id, { ...asked, at: row.ts });
      parts.push(row.id);
    } else if (row.event_type === "request/response" || row.event_type === "request/failure") {
      // The row that ends a request comes after the parts of its answer.
      const answered = readReportedModel((JSON.parse(row.meta_json) as { reportedModel?: unknown }).reportedModel);
      if (answered !== undefined) for (const id of parts) writers.set(id, { ...writers.get(id)!, answered });
    }
    else if (row.event_type === "audit") {
      const copied = copiedSchema.safeParse(JSON.parse(row.meta_json));
      if (copied.success) writers.set(copied.data.copiedEventId, copied.data.writer);
    }
  }
  return writers;
}
