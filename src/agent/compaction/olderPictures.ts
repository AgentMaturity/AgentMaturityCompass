/**
 * Every request sends all pictures and PDFs of a chat again, and a company takes only so much in one request. Before a message with
 * a picture goes out, the oldest pictures leave the memory of the AI with a signed `loop/compact` row, until the new ones
 * fit. They stay in the chat and in the record.
 */
import { MAX_REQUEST_IMAGE_BYTES, MAX_REQUEST_IMAGES } from "../../attachments/nativeImageInput.js";
import { describeLiveEntries } from "../../session/surfaceCompaction.js";
import type { InboxMessage } from "../loopTypes.js";
import type { StepRunnerInit } from "../stepRunner.js";
import { positions } from "./autoCompact.js";
import { boundThoughts } from "./runningAnswer.js";

/** Gemini takes 20 MB in one request, and a picture grows by a third as text. */
const GEMINI_BYTES = 12 * 1024 * 1024;
/** With more than 20 pictures in a request Claude refuses each one that has a side of more than 3,000 pixels. */
const CLAUDE_PICTURES = 20;

/** Gemini has several names here: "gemini", "gemini-audio" and "google". */
const room = (providerId: string): { readonly bytes: number; readonly pictures: number } => ({
  bytes: /^(?:gemini|google)/.test(providerId) ? GEMINI_BYTES : MAX_REQUEST_IMAGE_BYTES,
  pictures: providerId === "anthropic" ? CLAUDE_PICTURES : MAX_REQUEST_IMAGES
});

/** Runs between two steps, before the pictures of `messages` are recorded. Returns how many older ones left. */
export function makeRoomForPictures(init: Pick<StepRunnerInit, "session" | "route">, messages: readonly InboxMessage[], turn: number): number {
  const pictures = messages.flatMap(message => [...(message.images ?? []),
    ...[...(message.parts ?? []), ...(message.audioParts ?? [])].flatMap(part => part.type === "image" ? [part.image] : [])]);
  const sounds = messages.flatMap(message => (message.audioParts ?? []).flatMap(part => part.type === "audio" ? [part.audio] : []));
  if (pictures.length + sounds.length === 0) return 0;
  const { session, route } = init, events = session.readEvents(), rows = new Map(events.map(row => [row.id, row]));
  const live = describeLiveEntries(events), most = room(route.providerId);
  const media = live.filter(entry => entry.kind === "image" || entry.kind === "audio")
    .map(entry => ({ entry, bytes: Number((JSON.parse(rows.get(entry.originEventId)!.meta_json) as { bytes?: unknown }).bytes) }));
  let bytes = [...pictures, ...sounds].reduce((sum, { data }) => sum + Buffer.byteLength(data, "base64"), 0) + media.reduce((sum, item) => sum + item.bytes, 0);
  let count = pictures.length + media.filter(({ entry }) => entry.kind === "image").length, left = 0;
  for (const { entry, bytes: size } of media) {
    if (bytes <= most.bytes && count <= most.pictures) break;
    if (entry.kind !== "image") continue;
    session.dropSurfaceRange({ originEventIds: [entry.originEventId],
      reason: "An older picture or PDF left the memory of the AI, because one request cannot hold more of them. It stays in the chat and in the record." });
    bytes -= size; count -= 1; left += 1;
  }
  if (left > 0) for (const run of boundThoughts(live, events, positions(events), turn, route.params)) {
    session.dropSurfaceRange({ originEventIds: run, reason: "A thought of this answer is bound to the pictures before it, and an older one left. The signed row remains." });
  }
  return left;
}
