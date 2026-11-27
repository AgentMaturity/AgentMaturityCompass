import { z } from "zod";
import { USER_ROLES } from "../auth/roles.js";

/**
 * Electronic signature contracts (HP-40). Leaf module: approvalSchemas imports it, so it imports nothing but zod and the
 * role list. AMC supplies the controls; whether they meet 21 CFR Part 11 or EU Annex 11 is the customer's validated
 * process (docs/ELECTRONIC_SIGNATURES.md).
 */

const ESIGNATURE_SCHEMA = "amc.esignature/v1";
const ESIGN_POLICY_SCHEMA = "amc.esign-policy/v1";
export const ESIGN_MANIFEST_SCHEMA = "amc.esign-manifest/v1";

/** The closed set of meanings and their fixed labels; an organisation adds `org:<slug>` meanings in its signed policy. */
export const ESIGN_MEANING_LABELS = {
  authorship: "Authorship",
  review: "Review",
  approval: "Approval",
  responsibility: "Responsibility"
} as const;
export type ClosedMeaning = keyof typeof ESIGN_MEANING_LABELS;
export const CLOSED_MEANINGS = Object.keys(ESIGN_MEANING_LABELS) as ClosedMeaning[];

const ACTION_CLASS_NAMES = ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] as const;
const FIXED_SELECTORS = ["approval:version", "approval:subject-erasure", "validation-package", "record-digest"] as const;

export const hexDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const meaningIdSchema = z.union([z.enum(CLOSED_MEANINGS as [ClosedMeaning, ...ClosedMeaning[]]), z.string().regex(/^org:[a-z0-9][a-z0-9-]{0,62}$/)]);
const meaningSchema = z.strictObject({ id: meaningIdSchema, label: z.string().min(1).max(200) });
export const esignSelectorSchema = z.union([
  z.enum(FIXED_SELECTORS),
  z.string().regex(new RegExp(`^approval:class:(?:${ACTION_CLASS_NAMES.join("|")})$`))
]);
export type EsignSelector = z.infer<typeof esignSelectorSchema>;
/** An agent can never sign: AGENT is refused wherever a signer role is named. */
const signerRoleSchema = z.enum(USER_ROLES).refine(role => role !== "AGENT", "AGENT can never sign");
const decisionKindSchema = z.enum(["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"]);
const policyRefSchema = z.strictObject({ sequence: z.number().int().positive().safe(), policySha256: hexDigestSchema });

/** Fixed on an approval request at creation, inside the signed request and its binding digest (design 3.4, D4). */
export const esignRequirementSchema = z.strictObject({
  selector: esignSelectorSchema,
  decisions: z.array(decisionKindSchema).min(1).max(3),
  meanings: z.array(meaningSchema).min(1).max(32),
  roles: z.array(signerRoleSchema).min(1).max(USER_ROLES.length),
  policy: policyRefSchema.nullable(),
  floor: z.boolean()
});
export type EsignRequirement = z.infer<typeof esignRequirementSchema>;

const id = z.string().min(1).max(256);
const signedRecordSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("approval-decision"), agentId: id, approvalRequestId: id, requestBindingDigest: hexDigestSchema,
    decision: decisionKindSchema, mode: z.enum(["SIMULATE", "EXECUTE"]), reasonSha256: hexDigestSchema
  }),
  z.strictObject({
    kind: z.literal("validation-package"), agentId: id, type: z.string().min(1).max(64), packageDigestSha256: hexDigestSchema,
    binderSha256: hexDigestSchema, workspaceSignerId: hexDigestSchema
  }),
  z.strictObject({
    kind: z.literal("record-digest"), fileName: z.string().min(1).max(255), sizeBytes: z.number().int().nonnegative().safe(),
    sha256: hexDigestSchema, label: z.string().max(200)
  })
]);
export type SignedRecord = z.infer<typeof signedRecordSchema>;

export const esignatureSchema = z.strictObject({
  schema: z.literal(ESIGNATURE_SCHEMA),
  signatureId: z.string().regex(/^esig_[a-f0-9]{32}$/),
  record: signedRecordSchema,
  recordDigest: hexDigestSchema,
  meaning: meaningSchema,
  signer: z.strictObject({
    userId: id, username: id, printedName: z.string().min(1).max(256), rolesAtSigning: z.array(z.enum(USER_ROLES)).min(1),
    usersFileSha256: hexDigestSchema, provisioning: z.enum(["created-by-principal", "self-provisioned"])
  }),
  signedAt: z.iso.datetime(),
  statementSha256: hexDigestSchema,
  /** The statement format the person read (review M3-3): absent is version 1, verified under its own rule; 2 shows the reason and the call arguments. */
  statementVersion: z.literal(2).optional(),
  reauth: z.strictObject({
    method: z.literal("password"),
    identification: z.literal("session"),
    sessionDigest16: z.string().regex(/^[a-f0-9]{16}$/),
    sessionIssuedTs: z.number().int(),
    passwordChangedTs: z.number().int().nullable(),
    /** Failed attempts before this success: at most 2 at the terminal (three tries); in Studio, this user's failures on this request since their last success there. */
    failedAttempts: z.number().int().min(0).max(1_000_000),
    /** The terminal (CLI) or a signed-in Studio session over loopback or TLS; an older reader refuses the Studio form. */
    operator: z.union([
      z.strictObject({ tty: z.literal(true), mode: z.string().min(1).max(64), osUser: z.string().max(256) }),
      z.strictObject({ tty: z.literal(false), channel: z.literal("studio"), mode: z.string().min(1).max(64) })
    ])
  }),
  policy: policyRefSchema.nullable(),
  /** v1 readers refuse any other value; a per-user key would add "user-key" and a second signature (decision D1). */
  attestation: z.literal("workspace-key"),
  workspaceId: z.string().min(1).max(256)
});
export type Esignature = z.infer<typeof esignatureSchema>;

/** The copy embedded in a signed approval decision, with the ledger row it was written to. */
export const esignAttachmentSchema = z.strictObject({
  record: esignatureSchema,
  chain: z.strictObject({ eventId: z.string().min(1).max(256), eventHash: hexDigestSchema })
});
export type EsignAttachment = z.infer<typeof esignAttachmentSchema>;

const ruleSchema = z.strictObject({
  select: esignSelectorSchema,
  decisions: z.array(decisionKindSchema).min(1).max(3).optional(),
  meanings: z.array(meaningIdSchema).min(1).max(32).optional(),
  roles: z.array(signerRoleSchema).min(1).max(USER_ROLES.length).optional()
});

/** `.amc/esign-policy.yaml`: strict; unknown keys, selectors or meanings refuse the whole policy. */
export const esignPolicySchema = z.strictObject({
  schema: z.literal(ESIGN_POLICY_SCHEMA),
  meanings: z.array(z.strictObject({ id: z.string().regex(/^org:[a-z0-9][a-z0-9-]{0,62}$/), label: z.string().min(1).max(200) })).max(32).optional(),
  rules: z.array(ruleSchema).max(64),
  reauthentication: z.strictObject({ method: z.literal("password") })
}).superRefine((policy, ctx) => {
  const defined = new Set((policy.meanings ?? []).map(meaning => meaning.id));
  if (defined.size !== (policy.meanings ?? []).length) ctx.addIssue({ code: "custom", message: "organisation meanings must be unique" });
  for (const rule of policy.rules) {
    for (const meaning of rule.meanings ?? []) {
      if (meaning.startsWith("org:") && !defined.has(meaning)) ctx.addIssue({ code: "custom", message: `meaning ${meaning} is not defined` });
    }
  }
});
export type EsignPolicy = z.infer<typeof esignPolicySchema>;
