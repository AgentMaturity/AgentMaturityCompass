import { z } from "zod";
import { STUDIO_TRIAL_CONNECTIONS } from "../llm/studioProviders.js";

/**
 * What a signed trial is bound to. The task record reads this schema while it loads, and nativeTrial.ts loads the task
 * record again through the a4 stages. In a file of its own the schema is there whichever of the two is loaded first.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const trialConnection = z.enum(STUDIO_TRIAL_CONNECTIONS);
export const trialBinding = z.strictObject({
  projectId: z.string().regex(/^a4p_[0-9a-f]{32}$/), headSeq: z.number().int().nonnegative(), headDigest: digest,
  answersDigest: digest, packDigest: digest.nullable(), connection: trialConnection, connectionId: z.string().uuid().optional(), contextDigest: digest, reviewDigest: digest,
  approvedPlan: z.strictObject({
    approvalRequestId: z.string().regex(/^apprreq_[a-f0-9]{32}$/), entrySha256: digest, registrySha256: digest,
    planDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/), model: z.string().min(1).max(200), aspireRevision: z.number().int().positive()
  }).optional(),
  practice: z.string().regex(/^[0-9a-f]{24}$/).optional(), checksDigest: digest.optional(), priceDigest: digest.optional(), repeatOf: digest.optional()
});
export type TrialBinding = z.infer<typeof trialBinding>;
