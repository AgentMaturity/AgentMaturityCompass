import type { EvidenceEvent } from "../../src/types.js";

export function sampleEvent(i: number): EvidenceEvent {
  return { id: "e" + i, ts: 1700000000000 + i, session_id: "sample", runtime: "unknown", event_type: "stdout",
    payload_path: null, payload_inline: "fixture", payload_sha256: "sha", meta_json: "{}",
    prev_event_hash: "h" + (i - 1), event_hash: "h" + i, writer_sig: "sig" };
}
