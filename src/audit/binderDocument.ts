import { caseIndex } from "./caseSchema.js";
import { z } from "zod";
import { auditControlResultSchema, auditFamilyResultSchema } from "./auditMapSchema.js";

// Bind the same document schemas to the small set of validators available in each runtime.
export function documentSchemas(
  evidenceCoverageSchema: typeof import("../bench/benchSchema.js").evidenceCoverageSchema,
  safeIdSchema: typeof import("../utils/pathSafety.js").safeIdSchema,
  conformanceStatusSchema: typeof import("../domains/conformance/conformanceSchema.js").conformanceStatusSchema
) {
  const binderScopeSchema = z.object({
    type: z.enum(["WORKSPACE", "NODE", "AGENT"]),
    idHash: z.string().min(8)
  });

  const binderSectionStatusSchema = z.enum(["OK", "INSUFFICIENT_EVIDENCE"]);

  /** A trust signal AMC did not measure (no trusted run or scorecard, no receipted trace) is null, never 0. */
  const binderTrustSchema = z.object({
    integrityIndex: z.number().min(0).max(1).nullable(),
    correlationRatio: z.number().min(0).max(1).nullable(),
    trustLabel: z.enum(["LOW", "MEDIUM", "HIGH"]),
    evidenceCoverage: evidenceCoverageSchema,
    notary: z.object({
      enabled: z.boolean(),
      fingerprint: z.string().nullable().optional(),
      attestationAgeMinutes: z.number().nullable().optional()
    })
  });

  const binderControlsSectionSchema = z.object({
    mapId: z.string().min(1),
    families: z.array(auditFamilyResultSchema).min(1)
  });

  const binderJsonSchema = z.object({
    caseFile: caseIndex.optional(),
    terminal: z.literal("Made in the terminal of this computer").optional(),
    v: z.literal(1),
    binderId: z.string().min(1),
    generatedTs: z.number().int(),
    scope: binderScopeSchema,
    trust: binderTrustSchema,
    bindings: z.object({
      auditPolicySha256: z.string().length(64),
      auditMapSha256: z.string().length(64),
      canonSha256: z.string().length(64),
      bankSha256: z.string().length(64),
      cgxPackSha256: z.string().length(64),
      promptPolicySha256: z.string().length(64).optional(),
      mechanicTargetsSha256: z.string().length(64).optional()
    }),
    sections: z.object({
      maturity: z.object({
        status: binderSectionStatusSchema,
        overall: z.number().min(0).max(5).nullable(),
        byDimensions: z.object({
          DIM1: z.number().min(0).max(5).nullable(),
          DIM2: z.number().min(0).max(5).nullable(),
          DIM3: z.number().min(0).max(5).nullable(),
          DIM4: z.number().min(0).max(5).nullable(),
          DIM5: z.number().min(0).max(5).nullable()
        }),
        unknownQuestionsCount: z.number().int().min(0),
        evidenceRefs: z.array(z.string()).default([]),
        notes: z.array(z.string()).default([])
      }),
      governance: z.object({
        identity: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) }),
        approvals: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) }),
        leases: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) })
      }),
      modelToolGovernance: z.object({
        bridgeEnforcement: z.object({
          status: binderSectionStatusSchema,
          evidenceRefs: z.array(z.string()),
          notes: z.array(z.string())
        }),
        providerAllowlists: z.object({
          status: binderSectionStatusSchema,
          evidenceRefs: z.array(z.string()),
          notes: z.array(z.string())
        }),
        budgets: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) }),
        truthguard: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) })
      }),
      assurance: z.object({
        lastCert: z.object({
          status: z.enum(["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]).nullable(),
          certSha256: z.string().length(64).nullable().optional(),
          issuedTs: z.number().int().nullable().optional()
        }),
        riskAssuranceScore: z.number().min(0).max(100).nullable().optional(),
        topFindings: z
          .array(z.object({ category: z.string(), severity: z.string(), evidenceRefs: z.array(z.string()) }))
          .default([]),
        notes: z.array(z.string()).default([])
      }),
      supplyChainIntegrity: z.object({
        plugins: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) }),
        releases: z.object({ status: binderSectionStatusSchema, evidenceRefs: z.array(z.string()), notes: z.array(z.string()) }),
        backupsRestoreDrills: z.object({
          status: binderSectionStatusSchema,
          evidenceRefs: z.array(z.string()),
          notes: z.array(z.string())
        })
      }),
      recurrence: z.object({
        diagnosticCadence: z.object({
          configuredHours: z.number().nullable(),
          lastRunTs: z.number().nullable(),
          nextRunTs: z.number().nullable(),
          status: z.string()
        }),
        forecastCadence: z.object({
          configuredHours: z.number().nullable(),
          lastRunTs: z.number().nullable(),
          nextRunTs: z.number().nullable(),
          status: z.string()
        }),
        assuranceCadence: z.object({
          configuredHours: z.number().nullable(),
          lastRunTs: z.number().nullable(),
          nextRunTs: z.number().nullable(),
          status: z.string()
        }),
        benchCadence: z.object({
          configuredDays: z.number().nullable(),
          lastRunTs: z.number().nullable(),
          nextRunTs: z.number().nullable(),
          status: z.string()
        })
      }),
      controls: binderControlsSectionSchema,
      /**
       * P1-16: the agent's newest conformance run that verified under pinned trust, with the digests of the allowlisted
       * copies the binder carries (checks/conformance-run.json, summaries/conformance-run.md); status null when none did.
       * Optional for older binders.
       */
      conformanceRun: z
        .object({
          status: conformanceStatusSchema.nullable(),
          conformanceRunId: z.string().min(1).nullable(),
          station: z.string().min(1).nullable(),
          counts: z
            .object({ total: z.number().int(), pass: z.number().int(), fail: z.number().int(), notEvaluated: z.number().int() })
            .nullable(),
          reportJsonSha256: z.string().length(64).nullable(),
          checkSha256: z.string().length(64).nullable(),
          summarySha256: z.string().length(64).nullable(),
          notes: z.array(z.string()).default([])
        })
        .optional()
    }),
    proofBindings: z.object({
      transparencyRootSha256: z.string().length(64),
      merkleRootSha256: z.string().length(64),
      includedEventProofIds: z.array(z.string()),
      calculationManifestSha256: z.string().length(64)
    })
  });

  // A request cannot carry the full v1 record. Define an explicit allowlist for the
  // new signed format so unrelated evidence never rides along in a spread object.
  const digest = z.string().regex(/^[0-9a-f]{64}$/);
  const restrictedControl = auditControlResultSchema.pick({ controlId: true, status: true }).strict();
  const restrictedFamily = auditFamilyResultSchema
    .pick({ familyId: true, statusSummary: true })
    .extend({
      controls: z.array(restrictedControl).min(1)
    })
    .strict();

  const restrictedBinderSchema = binderJsonSchema
    .pick({
      binderId: true,
      generatedTs: true,
      scope: true,
      proofBindings: true
    })
    .extend({
      v: z.literal(2),
      proofFilesSha256: digest,
      disclosure: z.strictObject({
        requestId: safeIdSchema,
        requestSha256: digest,
        controlMapSha256: digest.optional(),
        controlIds: z.array(safeIdSchema).max(40),
        proofIds: z.array(z.string().regex(/^inc_[0-9a-f]{16}$/)).max(40),
        artifacts: z.array(z.strictObject({ idSha256: digest, sha256: digest, eventHash: digest })).max(40),
        sourceEventHashes: z.array(digest).max(40)
      }),
      sections: z.strictObject({
        controls: z.strictObject({ mapId: z.string().min(1), families: z.array(restrictedFamily) })
      })
    })
    .strict();
  return {
    binderScopeSchema,
    binderSectionStatusSchema,
    binderTrustSchema,
    binderControlsSectionSchema,
    binderJsonSchema,
    restrictedBinderSchema
  };
}

export const binderPiiFindingSchema = z.object({
  severity: z.enum(["HIGH", "MEDIUM", "LOW"]),
  type: z.enum(["EMAIL", "URL", "FILE_PATH", "TOKEN", "PRIVATE_KEY", "FREE_TEXT"]),
  path: z.string().min(1),
  snippetRedacted: z.string().min(1)
});

export const binderPiiScanSchema = z.object({
  v: z.literal(1),
  status: z.enum(["PASS", "FAIL"]),
  findings: z.array(binderPiiFindingSchema)
});
