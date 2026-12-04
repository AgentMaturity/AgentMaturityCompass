import { z } from "zod";
import { compareDecisionPacketSources } from "../experiments/nativeDecisionComparison.js";
import { nativeComparisonHtml } from "../experiments/nativeComparisonHtml.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

export const comparisonUploadLimit = 8 * 1024 * 1024;
export const comparisonUpload = z.strictObject({
  manifest: z
    .string()
    .min(1)
    .max(256 * 1024),
  packets: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.json$/),
        content: z.string().min(1).max(comparisonUploadLimit),
      })
    )
    .min(2)
    .max(64),
});

export const comparisonReview = z.strictObject({
  schema: z.literal("amc.studio-experiment-comparison/v1"),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  arms: z.number().int().min(2).max(16),
  verifiedPackets: z.number().int().min(2).max(64),
  html: z.string(),
  sessionIds: z.array(z.string()),
});

export function reviewUploadedComparison(bytes: Buffer, trustedKey: string) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const input = JSON.parse(text);
  assertNoDuplicateJsonKeys(text);
  const { manifest, packets } = comparisonUpload.parse(input);
  const files = new Map(packets.map(({ name, content }) => [name, content]));
  if (files.size !== packets.length)
    throw new Error("Duplicate upload filename.");
  const comparison = compareDecisionPacketSources(
    Buffer.from(manifest),
    (name, limit) => {
      const content = files.get(name);
      if (content === undefined || Buffer.byteLength(content) > limit)
        throw new Error("Required packet unavailable.");
      files.delete(name);
      return Buffer.from(content);
    },
    trustedKey
  );
  if (files.size || comparison.arms.length < 2)
    throw new Error("Supply the declared packets for two or more arms.");
  const sessions = new Set<string>();
  for (const arm of comparison.arms) {
    for (const slot of arm.attempts) {
      for (const row of slot.record?.cases ?? []) {
        for (const side of [row.baseline, row.candidate]) {
          for (const session of side.nativeSessionIds) sessions.add(session);
        }
      }
    }
  }
  return {
    schema: "amc.studio-experiment-comparison/v1" as const,
    manifestSha256: comparison.manifestSha256,
    arms: comparison.arms.length,
    verifiedPackets: packets.length,
    html: nativeComparisonHtml(comparison),
    sessionIds: [...sessions],
  };
}
