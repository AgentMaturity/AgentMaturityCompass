import { z } from "zod";
import type { RunManifest } from "../../attest/runManifestSchema.js";
import { canonicalize } from "../../utils/json.js";
import { gradeBatch, orderedBatch, profileDefinition, ticketInputs } from "./choices.js";

export const PRACTICE_PAYLOAD = "application/vnd.amc.practice.v1+json";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative().safe();
const binding = z.strictObject({
  source: z.enum(["studio", "gateway"]), series: hash, batch: z.string().regex(/^[a-f0-9]{24}$/), review: hash
});
export const observation = z.strictObject({
  startedAt: timestamp, endedAt: timestamp, sourceId: hash, record: hash,
  picks: z.string().regex(/^[AB]{10}$/).nullable()
});
const entry = binding.extend({ profile: hash, at: timestamp, monitor: hash });
export const practiceEntry = z.discriminatedUnion("phase", [
  entry.extend({ phase: z.literal("begin") }),
  entry.extend({ phase: z.literal("result"), begin: hash, observation })
]);
export type PracticeBinding = z.infer<typeof binding>;
export type PracticeEntry = z.infer<typeof practiceEntry>;
export type PracticeObservation = z.infer<typeof observation>;
export type Begin = Extract<PracticeEntry, { phase: "begin" }>;
export type Result = Extract<PracticeEntry, { phase: "result" }>;

export function matchPair(intent: Begin, result: Result, beginDigest: string) {
  const times = result.observation;
  if (result.begin !== beginDigest || result.batch !== intent.batch || result.source !== intent.source ||
      result.series !== intent.series || result.review !== intent.review || result.monitor !== intent.monitor ||
      result.profile !== intent.profile || intent.at > times.startedAt || times.startedAt > times.endedAt ||
      times.endedAt > result.at || result.at - intent.at > 30 * 60_000) throw new Error("Unmatched practice result.");
}

const envelope = z.strictObject({
  payloadType: z.literal(PRACTICE_PAYLOAD), payload: z.string().min(1).max(8192),
  signatures: z.array(z.strictObject({ keyid: hash, sig: z.string().min(1).max(256) })).length(1)
});
export const practiceProof = z.strictObject({ begin: envelope, result: envelope });
const savedPractice = z.strictObject({
  kind: z.literal("amc.practice-evidence/v1"), manifest: z.unknown(), proof: practiceProof
});

/** Keep the signed run byte-for-byte compatible. A practice download adds the two original signed receipts. */
export function unpackPracticeFile(input: unknown): { manifest: unknown; proof?: z.infer<typeof practiceProof> } {
  if ((input as { kind?: unknown } | null)?.kind !== "amc.practice-evidence/v1") return { manifest: input };
  return savedPractice.parse(input);
}

/** Describe what the verified receipts support, including an unreadable response. */
export function describeInboxReplay(matched: number | null): string {
  const grade = matched === null
    ? "The result contains no readable choices. AMC left this reply ungraded."
    : "AMC recalculated the result from the signed choices on this device.";
  return "One fictional batch. " + grade + " The file omits the original reply and earlier attempts. This check cannot establish completeness, correctness, safety or compliance.";
}

/** After verifying all three signatures against the run code, replay one batch. The private
 * history, level and drift cannot be inferred from a single file. No saved score is accepted. */
export function prepareInboxReplay(run: RunManifest, begin: unknown, end: unknown) {
  const intent = practiceEntry.parse(begin), result = practiceEntry.parse(end);
  const { trial } = run;
  if (intent.phase !== "begin" || result.phase !== "result" || intent.source !== "studio" || !trial ||
      trial.approval || trial.check || trial.replyTextBlock !== undefined || trial.connection === "sample" ||
      run.identity.trigger?.kind !== "studio" || run.identity.credential !== "studio-session" ||
      run.requests[0]?.providerId === "stub" || trial.reviewDigest !== intent.review ||
      run.monitorFingerprint !== intent.monitor || result.observation.sourceId !== run.sessionSha256 ||
      result.observation.startedAt !== run.startedAt || result.observation.endedAt !== run.endedAt)
    throw new Error("This practice record does not describe the signed run.");
  return {
    inputs: [canonicalize(intent), canonicalize(run), profileDefinition, ...ticketInputs(intent.batch, intent.profile)],
    finish([start, record, profile, ...digests]: string[]) {
      if (!start || record !== result.observation.record || profile !== intent.profile)
        throw new Error("Cannot reproduce these signed inbox decisions with the installed rules.");
      matchPair(intent, result, start);
      const { picks } = result.observation;
      const { checks } = gradeBatch(orderedBatch(intent.batch, digests), picks, { route: true, operator: true, noTools: true });
      return { batch: intent.batch, matched: picks === null ? null : checks.filter(c => c.passed).length, checks };
    }
  };
}
