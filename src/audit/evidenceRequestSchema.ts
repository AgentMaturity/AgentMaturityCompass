import { z } from "zod";
import { safeIdSchema } from "../utils/pathSafety.js";

export const exportFilename = z.string().regex(/^\.amc\/audit\/binders\/exports\/(?:agent|node|workspace)\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,154}\.amcaudit$/);

export const pendingApprovalSchema = z.object({
  v: z.literal(1),
  requestId: safeIdSchema,
  approvalRequestId: safeIdSchema,
  intentId: z.string().min(1),
  agentId: safeIdSchema,
  createdTs: z.number().int()
});

export const evidenceRequestItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ARTIFACT_HASH"),
    id: z.string().min(1),
    sha256: z.string().length(64)
  }),
  z.object({
    kind: z.literal("PROOF"),
    id: z.string().min(1)
  }),
  z.object({
    kind: z.literal("CONTROL"),
    controlId: z.string().min(1)
  })
]);

export const evidenceRequestSchema = z.object({
  v: z.literal(1),
  requestId: z.string().min(1),
  createdTs: z.number().int(),
  scope: z.object({
    type: z.enum(["WORKSPACE", "NODE", "AGENT"]),
    id: z.string().min(1)
  }),
  requestedItems: z.array(evidenceRequestItemSchema).min(1),
  controlMapSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  status: z.enum(["OPEN", "APPROVED", "REJECTED", "FULFILLED"]),
  requesterUserIdHash: z.string().min(8),
  approvals: z
    .array(
      z.object({
        approvalEventHash: z.string().length(64),
        userIdHash: z.string().min(8),
        role: z.enum(["OWNER", "AUDITOR", "APPROVER", "OPERATOR", "VIEWER"])
      })
    )
    .optional(),
  fulfillment: z
    .object({
      binderSha256: z.string().length(64),
      exportedAtTs: z.number().int()
    })
    .optional()
});

export type EvidenceRequest = z.infer<typeof evidenceRequestSchema>;
