import { z } from "zod";
import { traceLabels, typedRubric } from "./traceCaseRubrics.js";

// Share the actual validation rules with Studio's API reference without importing storage or user sessions.
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .min(1)
  .max(8192)
  .refine((value) => value.trim().length > 0, "text is blank");
const key = z.string().min(1).max(256);
const sourceKey = z.strictObject({
  agentId: key,
  projectId: key,
  leaseId: key,
  eventId: key,
});
export const traceCaseDraftInput = z.strictObject({
  source: sourceKey,
  dataset: key,
  expectedHead: digest,
  prompt: text,
  reviewers: z.tuple([key, key]),
  rubricDefinition: typedRubric.optional(),
});

export const reviewSubmission = z.strictObject({
  id: digest,
  sequence: z.number().int().min(0).max(511),
  rubric: digest,
  action: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("label"), label: traceLabels }),
    z.strictObject({
      action: z.literal("recuse"),
      reason: z.string().trim().min(1).max(8192),
    }),
  ]),
});
