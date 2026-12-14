import jcs from "canonicalize";
import { z } from "zod";
import { verifyDsse } from "../attest/dsse.js";
import { recordingMonitor } from "../attest/recordingMonitor.js";
import { ruleKinds } from "../attest/replyCheckSchema.js";
import { getSigningPublicKeyPem } from "../crypto/keys.js";
import { readVoiceResult } from "../importers/livekitImport.js";
import { openLedger } from "../ledger/ledger.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { conversationMethod, conversationType, maxConversationTurns } from "./conversationScript.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const turns = z.number().int().min(2).max(maxConversationTurns);
const reply = z.strictObject({
  turn: z.number().int().positive(), record: hash, promptDigest: hash, textDigest: hash, checksDigest: hash,
  checks: z.array(z.strictObject({ kind: z.enum(ruleKinds), passed: z.boolean() })).min(1).max(ruleKinds.length),
  matched: z.boolean()
});
const identity = z.strictObject({ method: z.literal(conversationMethod), runId: z.string().uuid(), monitor: hash,
  key: hash, suiteDigest: hash, turns, source: z.enum(["gateway","native"]), routeDigest: hash,
  modelCheck: z.enum(["example", "provider-label"]).optional(), requestedModelSha256: hash.optional(),
  scope: z.literal("reply-text"), reviewDigest: hash });
const timestamp = z.number().int().nonnegative();
const started = identity.extend({ phase: z.literal("begin"), at: timestamp });
const finished = identity.extend({ phase: z.literal("result"), started: hash, at: timestamp,
  tier: z.enum(["SELF_REPORTED", "OBSERVED"]), replies: z.array(reply).min(2).max(maxConversationTurns),
  matched: z.number().int().nonnegative() });

function readConversationResult(workspace: string, trust: TrustContext, runId: string) {
  if (!z.string().uuid().safeParse(runId).success) throw new Error("Use the ID of a recorded conversation or voice import.");
  const monitor = recordingMonitor(workspace, trust);
  const key = getSigningPublicKeyPem(workspace, "artifact-seal");
  const keyId = sha256Hex(key);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    function read<T extends z.ZodType>(phase: "begin" | "result", schema: T) {
      const rows = ledger.db.prepare("SELECT e.* FROM evidence_events e JOIN sessions s USING(session_id) WHERE e.session_id=? " +
        "AND s.session_seal_sig IS NOT NULL LIMIT 2").all(`eval-conversation-v1-${runId}-${phase}`) as EvidenceEvent[];
      const row = rows[0];
      if (!row || rows.length !== 1 || row.event_type !== "audit") throw new Error("No sealed conversation result for that run.");
      const bytes = readEventPayload(workspace, row, { maxBytes: 65_536 });
      if (bytes.status !== "ok" || sha256Hex(bytes.bytes) !== row.payload_sha256) throw new Error("Unreadable conversation record.");
      const checked = verifyDsse(JSON.parse(bytes.bytes.toString("utf8")), conversationType, new Map([[keyId, key]]));
      if (!checked.ok) throw new Error("The conversation signature does not verify.");
      const item = schema.parse(JSON.parse(checked.payload.toString("utf8")));
      if (!checked.payload.equals(Buffer.from(jcs(item)!))) throw new Error("Invalid conversation record.");
      return { item, ts: row.ts, eventId: row.id };
    }
    const begin = read("begin", started);
    const end = read("result", finished);
    const result = end.item;
    const original = identity.strip().parse(result);
    if (result.monitor !== monitor || result.key !== keyId || result.runId !== runId || end.ts !== result.at ||
        begin.ts !== begin.item.at || result.at < begin.ts || result.started !== sha256Hex(jcs(begin.item)!) ||
        jcs(begin.item) !== jcs({ ...original, phase: "begin", at: begin.ts }) ||
        result.turns !== result.replies.length || result.replies.some((entry, index) =>
          entry.turn !== index + 1 || entry.matched !== entry.checks.every(rule => rule.passed)) ||
        result.matched !== result.replies.filter(entry => entry.matched).length)
      throw new Error("The text checks do not match the signed conversation.");
    return { ...result, eventId: end.eventId };
  } finally { ledger.close(); }
}

/** Select the measurement by verified record kind. A transcript alone measures no audio property. */
export function channelResult(workspace: string, trust: TrustContext, runId: string, channel: string) {
  if (channel !== "voice" && channel !== "text") throw new Error("Choose --channel text or --channel voice.");
  const mismatch = { runId, channel, status: "wrong-channel" as const, score: null };
  if (hash.safeParse(runId).success) {
    const value = readVoiceResult(workspace, trust, runId);
    if (value.channel !== channel) return mismatch;
    return { runId, channel, status: "unscored" as const, score: null, tier: value.tier, eventId: value.eventId,
      turns: value.turns, finalTranscripts: value.finalTranscripts, deliverySignatureVerified: value.deliverySignatureVerified,
      sourceDigest: value.sourceDigest, modelIds: value.modelIds, origins: value.origins, retention: value.retention };
  }
  const result = readConversationResult(workspace, trust, runId);
  if (channel !== "text") return mismatch;
  const measured = result.tier === "OBSERVED";
  return { runId, channel, tier: result.tier, eventId: result.eventId, at: result.at,
    modelCheck: result.modelCheck ?? "unknown", requestedModelSha256: result.requestedModelSha256 ?? null,
    status: measured ? "measured" as const : "example" as const, turns: result.turns,
    score: measured ? { metric: "reply-text", matched: result.matched, total: result.turns } : null };
}
