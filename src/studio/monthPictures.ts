/**
 * What the pictures of one person cost since a day (rows of src/llm/companyPictures.ts), for the person's own limit for a
 * month. A picture that is on its way, or that may be paid without having arrived, counts with the price that stood there
 * before the press.
 */
import { z } from "zod";
import { readEventPayload } from "../session/eventPayload.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { browserPerson } from "../you/aboutYouPerson.js";

const usd = z.number().min(0).max(1_000);
const facts = z.object({ by: z.string(), estimatedUsd: usd.optional(), intendedEventId: z.string().optional(), usd: usd.nullish(), reason: z.string().optional() });
const PICTURES = /^ops-picture_(?:intended|made|not_made)-/;
/** After these OpenAI may still charge. After every other reason nothing was made, or nothing was sent. */
const MAYBE_PAID: ReadonlySet<string> = new Set(["NO_ANSWER", "PICTURE_FAILED"]);

/** `rows`: checked by the reader of the record. Throws when a row cannot be read: a sum without it would be too small. */
export function picturesUsd(workspace: string, rows: readonly EvidenceEvent[], person: string, since: number): number {
  const prices = new Map<string, number>();
  for (const event of rows) {
    if (event.ts < since || event.event_type !== "audit" || !PICTURES.test(event.session_id)) continue;
    const read = readEventPayload(workspace, event);
    if (read.status !== "ok" || sha256Hex(read.bytes) !== event.payload_sha256) throw new Error("A picture of this month cannot be read.");
    const { by, estimatedUsd, intendedEventId = event.id, usd: paid, reason } = facts.parse(JSON.parse(read.bytes.toString("utf8")));
    if (browserPerson(by) !== person) continue;
    if (reason === undefined ? paid != null : !MAYBE_PAID.has(reason)) prices.set(intendedEventId, paid ?? 0);
    else if (estimatedUsd !== undefined && !prices.has(event.id)) prices.set(event.id, estimatedUsd);
  }
  return [...prices.values()].reduce((sum, one) => sum + one, 0);
}
