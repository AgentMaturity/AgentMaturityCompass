import { z } from "zod";

export const decisionPacketByteLimit = 32 * 1024 * 1024;
export const decisionDigest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const number = z.number().finite().nullable();
const assignment = z.strictObject({
  id: decisionDigest,
  sequence: count,
  expiresAt: count,
  rubricSha256: decisionDigest,
});
export const decisionReadSchemas = {
  DatasetRevision: z.strictObject({
    schema: z.literal("amc.dataset-revision-read/v1"),
    dataset: z.string().min(1).max(240),
    revision: decisionDigest,
    parent: decisionDigest.nullable(),
    contentDigest: decisionDigest,
    examplesDigest: decisionDigest,
    sourceDigest: decisionDigest.nullable(),
    exampleCount: count,
  }),
  AnnotationInbox: z.strictObject({
    schema: z.literal("amc.annotation-inbox/v1"),
    items: z.array(assignment).max(25),
    next: decisionDigest.nullable(),
    unavailable: count,
  }),
  Annotation: assignment.extend({
    schema: z.literal("amc.assigned-annotation/v1"),
    status: z.enum(["pending", "submitted"]),
  }),
  PacketResult: z.strictObject({
    schema: z.literal("amc.decision-read/v1"),
    scope: z.literal("historical-decision"),
    sha256: decisionDigest,
    reportJsonSha256: decisionDigest,
    status: z.enum(["pass", "fail", "inconclusive"]),
    decision: z.enum(["promote-candidate", "keep-baseline", "abstain"]),
    comparison: z.strictObject({
      pairedCases: count.nullable(),
      excludedCases: count.nullable(),
      candidateUnavailable: count.nullable(),
      upliftSuccessRate: number,
      upliftValuePoints: number,
      valueUnit: z.literal("points").nullable(),
      lower95: number,
      upper95: number,
    }),
  }),
};

export type DecisionRead<Name extends keyof typeof decisionReadSchemas> =
  z.infer<(typeof decisionReadSchemas)[Name]>;
