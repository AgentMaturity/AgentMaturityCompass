import { z } from "zod";
import { agentVersionManifestSchema } from "./agentVersionManifest.js";

export const GOVERNANCE_STATES = ["proposed", "approved", "active", "suspended", "retired"] as const;
const note = z.string().trim().min(1).max(2000);
export const transitionSchema = z.strictObject({
  to: z.enum(GOVERNANCE_STATES), approvalId: z.string().regex(/^apprreq_[a-f0-9]{32}$/).optional(), requestApproval: z.literal(true).optional(),
  manifest: agentVersionManifestSchema.optional(), note: note.optional(), acceptOutcomeUnknown: note.optional()
});
