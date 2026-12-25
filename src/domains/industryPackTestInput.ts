import { z } from "zod";

export const industryPackTestInputSchema = z.object({
  agentId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?$/),
  executedAttempts: z.union([z.literal(1), z.literal(25)]).optional(),
}).strict();
