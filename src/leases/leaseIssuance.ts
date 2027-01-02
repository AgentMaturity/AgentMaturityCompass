import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { writeContained } from "../utils/containedFs.js";
import { leaseScopeSchema, type LeasePayload } from "./leaseSchema.js";

export const issuedDirectory = ".amc/studio/leases/issued";
export const issuedFields = z.object({
  leaseId: z.string().regex(/^lease_[a-f0-9]{32}$/), agentId: z.string().min(1),
  issuedTs: z.number().int(), expiresTs: z.number().int(), scopes: z.array(leaseScopeSchema)
});
export const issuanceRecord = issuedFields.extend({ kind: z.literal("LEASE_ISSUED") }).strict();

export function issuanceBytes(payload: LeasePayload): Buffer {
  return Buffer.from(canonicalize({ kind: "LEASE_ISSUED", ...issuedFields.parse(payload) }));
}

export function saveIssuance(workspace: string, bytes: Buffer, signature: Buffer): void {
  const record = issuanceRecord.parse(JSON.parse(bytes.toString()));
  writeContained(workspace, issuedDirectory + "/" + record.leaseId + ".json",
    canonicalize({ record, signature: signature.toString("base64") }), 0o600, "create");
}
