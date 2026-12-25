import { z } from "zod";
import type { LiveTextPreviewEvent } from "../llm/adapter/liveTextPreview.js";

/**
 * `_amc/session/live_text` (amc-live-text-v1), runtime to client, sent only to a client that asked for it with
 * `liveText: "amc-live-text-v1"` at initialize: the words of an answer while the model writes them, then the end of that
 * model request. A signed row stands before every piece (src/session/liveTextCommitRule.ts), but the words are
 * provisional: the answer is what the signed record holds.
 */
export const LIVE_TEXT_METHOD = "_amc/session/live_text";
export const LIVE_TEXT_FORMAT = "amc-live-text-v1";

const identity = { sessionId: z.string().min(1).max(256), headerEventId: z.string().min(1).max(256) };
const liveTextSchema = z.union([
  z.object({ ...identity, text: z.string().min(1) }).strict(),
  z.object({ ...identity, end: z.object({ truncated: z.boolean(), mismatch: z.literal(true).optional(), failed: z.literal(true).optional() }).strict() }).strict()
]);
export type LiveTextNotice = z.infer<typeof liveTextSchema>;

/** The runtime side: one notice for each piece, cut so that a frame stays far below the reader's limit of 1 MiB. */
export function liveTextNotifier(notify: (method: string, notice: LiveTextNotice) => void): (event: LiveTextPreviewEvent) => void {
  return event => {
    const { sessionId, headerEventId } = event;
    if (event.kind === "text") {
      for (const [text] of event.text.matchAll(/.{1,65536}/gsu)) notify(LIVE_TEXT_METHOD, { sessionId, headerEventId, text });
    } else if (event.kind === "end") {
      const { truncated, mismatch, failed } = event;
      notify(LIVE_TEXT_METHOD, { sessionId, headerEventId, end: { truncated, mismatch, failed } });
    }
  };
}

/** The client side: the notice as sent, or null when it is not in the agreed form. */
export function admitLiveText(params: unknown): LiveTextNotice | null {
  const read = liveTextSchema.safeParse(params);
  return read.success ? read.data : null;
}
