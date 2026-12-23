import { signatureEnvelopeSchema } from "../crypto/signing/signatureEnvelope.js";
import { z } from "zod";
import { evidenceCoverageSchema } from "../bench/benchSchema.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import { conformanceStatusSchema } from "../domains/conformance/conformanceSchema.js";

import { documentSchemas } from "./binderDocument.js";
export { binderPiiScanSchema, binderPiiFindingSchema } from "./binderDocument.js";

export const { binderScopeSchema, binderSectionStatusSchema, binderTrustSchema, binderControlsSectionSchema,
  binderJsonSchema, restrictedBinderSchema } = documentSchemas(evidenceCoverageSchema, safeIdSchema, conformanceStatusSchema);

export type AuditBinderJson = z.infer<typeof binderJsonSchema>;

export type RestrictedBinder = z.infer<typeof restrictedBinderSchema>;
export type AuditBinderDocument = AuditBinderJson | RestrictedBinder;

/** Preserve version 1 diagnostics for existing callers, including incomplete or unversioned files. */
export function parseAuditDocument(value: unknown): AuditBinderDocument {
  if (typeof value === "object" && value !== null && "v" in value && value.v === 2) return restrictedBinderSchema.parse(value);
  return binderJsonSchema.parse(value);
}

export const binderSignatureSchema = z.object({
  digestSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number().int(),
  signer: z.literal("auditor"),
  envelope: signatureEnvelopeSchema.optional()
});
