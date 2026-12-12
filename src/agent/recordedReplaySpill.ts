/**
 * HP-43: replay of a tool result whose full output was spilled to the content-addressed spill store.
 *
 * The loop is given the recorded preview (the signed `tool/result` payload), because that is what the model read. A
 * new spill would mint a new locator and change the preview, so replay never spills again. What replay checks instead:
 * the full object still matches its signed commitment (read through `readSpilled`, which checks the stored size, the
 * ciphertext and the plaintext digest), and the spill policy of this build, given those full bytes and the recorded
 * locator, decides to spill and produces exactly the recorded preview. A difference is reported, never repaired.
 */
import type { EvidenceEvent } from "../types.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { SPILL_FULL_CAPTURE_SUBJECT, SPILL_SUBJECT_META_KEY } from "../session/spill/spillInput.js";
import { spillPreview } from "../session/spill/spillPolicy.js";
import { readSpilled } from "../session/spill/spillStore.js";
import { extractSpillRef, parseSpillLocator, resolveSpillPolicyConfig, SPILL_META_KEY } from "../session/spill/spillTypes.js";
import { MAX_FULL_CAPTURE_BYTES } from "../tools/builtin/captureRedaction.js";

/** Largest spilled tool output replay reads back. It also counts toward the replay's 32 MiB tape bound. */
const MAX_REPLAY_SPILL_BYTES = 16 * 1024 * 1024;

export interface SpillDifference {
  readonly fields: string[];
  readonly expected: string;
  readonly actual: string;
}

type SpilledResultCheck =
  | { readonly status: "not-spilled" }
  | { readonly status: "refused"; readonly reason: string }
  | { readonly status: "checked"; readonly bytes: number; readonly difference: SpillDifference | null };

function metaOf(row: EvidenceEvent): Record<string, unknown> {
  const meta: unknown = JSON.parse(row.meta_json);
  return typeof meta === "object" && meta !== null ? meta as Record<string, unknown> : {};
}

/** A spill commitment replay can pair: a tool result's, never an input, attachment or file before-image. */
export function isToolResultSpillCommitment(row: EvidenceEvent): boolean {
  const meta = metaOf(row);
  return typeof meta.toolCallId === "string" && !Object.hasOwn(meta, SPILL_SUBJECT_META_KEY);
}

/**
 * HL-20: a kept full shell capture. Replay feeds the recorded tool string (which names the capture) and runs no shell,
 * so the row is history only: it pairs with no result and is not read.
 */
export function isFullCaptureCommitment(row: EvidenceEvent): boolean {
  if (row.event_type !== "tool/spill-commitment") return false;
  const meta = metaOf(row);
  return meta[SPILL_SUBJECT_META_KEY] === SPILL_FULL_CAPTURE_SUBJECT && typeof meta.callId === "string" && !Object.hasOwn(meta, "toolCallId");
}

/** What replay found for one kept capture; "not checked" when the source never reached the verified tape read. */
export type FullCaptureStatus = "intact" | "missing" | "tampered" | "inconsistent-record" | "payload-too-large"
  | "payload-key-unavailable" | "unsafe-payload" | "not checked";

/**
 * HL-20: whether a kept capture's object is still there and matches its signed digest. Called only from the verified tape
 * read, beside `checkSpilledResult`, with the same gates in the same order: a locator naming this row's session and
 * format, a recorded size within the smaller of the replay spill limit and the capture ceiling (refused before any read),
 * the vault read once through the contained, size-capped reader, and the object through `readSpilled` (contained,
 * no-follow, bounded by the signed size). `reader` is a test seam.
 */
export function checkFullCapture(workspace: string, row: EvidenceEvent, reader: typeof readSpilled = readSpilled): FullCaptureStatus {
  const ref = extractSpillRef(row.meta_json);
  if (ref === null) return "tampered";
  if (ref.locator === null) return "missing";
  const locator = parseSpillLocator(ref.locator);
  if (locator === null || locator.version !== ref.v || locator.sessionHash !== sha256Hex(row.session_id)) return "inconsistent-record";
  if (ref.bytes > Math.min(MAX_REPLAY_SPILL_BYTES, MAX_FULL_CAPTURE_BYTES)) return "payload-too-large";
  let vaultBytes: Buffer | undefined;
  if (ref.v === 2 && process.env.AMC_NO_SIGN !== "1") {
    try { vaultBytes = readContained(workspace, ".amc/vault.amcvault", 16 * 1024 * 1024); }
    catch { return "payload-key-unavailable"; }
  }
  const read = reader(workspace, ref, undefined, vaultBytes);
  read.bytes?.fill(0);
  return read.status === "ok" ? "intact" : read.status === "missing" || read.status === "unretrievable" ? "missing"
    : read.status === "key-unavailable" ? "payload-key-unavailable" : read.status === "invalid-locator" ? "unsafe-payload" : "tampered";
}

const refusal = (reason: string): SpilledResultCheck => ({ status: "refused", reason });

/**
 * Check one recorded tool result against its spill. `commitment` is the signed `tool/spill-commitment` row the session
 * wrote for this call before the object, and `preview` is the result row's own verified payload.
 */
export function checkSpilledResult(workspace: string, result: EvidenceEvent, commitment: EvidenceEvent | undefined, preview: Buffer): SpilledResultCheck {
  const declared = metaOf(result)[SPILL_META_KEY];
  const ref = extractSpillRef(result.meta_json);
  if (ref === null) return declared === null || declared === undefined ? { status: "not-spilled" } : refusal("unsupported-spill");
  // The session could not retain the object when it ran: the full output was never available, as after an erasure.
  if (ref.locator === null) return refusal("missing-payload");
  const callId = metaOf(result).toolCallId;
  if (commitment === undefined || metaOf(commitment).toolCallId !== callId || !isToolResultSpillCommitment(commitment)
      || canonicalize(extractSpillRef(commitment.meta_json)) !== canonicalize(ref)) return refusal("inconsistent-record");
  const locator = parseSpillLocator(ref.locator);
  if (locator === null || locator.version !== ref.v || locator.sessionHash !== sha256Hex(result.session_id)) return refusal("inconsistent-record");
  if (ref.bytes > MAX_REPLAY_SPILL_BYTES) return refusal("payload-too-large");
  const config = resolveSpillPolicyConfig();
  // A preview above this build's inline limit would be spilled again in the replay session.
  if (preview.byteLength > config.maxInlineBytes) return refusal("unsupported-spill");
  // Read the vault file once, contained, and parse the key from exactly those bytes (as replay does for blobs).
  let vaultBytes: Buffer | undefined;
  if (ref.v === 2 && process.env.AMC_NO_SIGN !== "1") {
    try { vaultBytes = readContained(workspace, ".amc/vault.amcvault", 16 * 1024 * 1024); }
    catch { return refusal("payload-key-unavailable"); }
  }
  const read = readSpilled(workspace, ref, undefined, vaultBytes);
  if (read.status !== "ok") {
    return refusal(read.status === "missing" || read.status === "unretrievable" ? "missing-payload"
      : read.status === "key-unavailable" ? "payload-key-unavailable"
      : read.status === "invalid-locator" ? "unsafe-payload" : "tampered-payload");
  }
  const full = read.bytes;
  try {
    const fields: string[] = [];
    if (full.byteLength <= config.maxInlineBytes) fields.push("spillDecision");
    const now = spillPreview(full, config, ref.contentSha256, ref.locator, null);
    if (!now.equals(preview)) fields.push("spillPreview");
    return { status: "checked", bytes: full.byteLength,
      difference: fields.length === 0 ? null : { fields, expected: sha256Hex(preview), actual: sha256Hex(now) } };
  } finally { full.fill(0); }
}
