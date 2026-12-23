import { binderJsonSchema, restrictedBinderSchema, type AuditBinderJson, type RestrictedBinder } from "../../../src/audit/binderSchema.js";
import type { FILES } from "./evidenceData.js";

/** A made-up case file. The schema of the server reads it first, so a test cannot drift away from the real form. */
const sha = "ab".repeat(32);
const part = (status: "OK" | "INSUFFICIENT_EVIDENCE", ...notes: string[]) => ({ status, evidenceRefs: [], notes });
const round = (configuredHours: number | null, lastRunTs: number | null) => ({ configuredHours, lastRunTs, nextRunTs: null, status: "SCHEDULED" });

export const binder = (over: { id?: string; at?: number; overall?: number | null; reason?: string } = {}): AuditBinderJson => binderJsonSchema.parse({
  v: 1, binderId: over.id ?? "binder_0", generatedTs: over.at ?? Date.now(), scope: { type: "AGENT", idHash: "0123456789abcdef" },
  trust: { integrityIndex: null, correlationRatio: null, trustLabel: "LOW", evidenceCoverage: { observedShare: 0, attestedShare: 0, selfReportedShare: 0 }, notary: { enabled: false } },
  bindings: { auditPolicySha256: sha, auditMapSha256: sha, canonSha256: sha, bankSha256: sha, cgxPackSha256: sha },
  sections: {
    maturity: { status: "INSUFFICIENT_EVIDENCE", overall: over.overall ?? null, byDimensions: { DIM1: 2.5, DIM2: null, DIM3: null, DIM4: null, DIM5: null }, unknownQuestionsCount: 41, evidenceRefs: [], notes: [] },
    governance: { identity: part("OK", "The list of people is signed."), approvals: part("INSUFFICIENT_EVIDENCE", over.reason ?? "No approval decision in the last 30 days."), leases: part("INSUFFICIENT_EVIDENCE") },
    modelToolGovernance: { bridgeEnforcement: part("OK"), providerAllowlists: part("OK"), budgets: part("OK"), truthguard: part("INSUFFICIENT_EVIDENCE") },
    assurance: { lastCert: { status: "PASS", certSha256: sha, issuedTs: 1 }, riskAssuranceScore: 82.4, topFindings: [{ category: "injection", severity: "HIGH", evidenceRefs: [] }], notes: [] },
    supplyChainIntegrity: { plugins: part("OK"), releases: part("OK"), backupsRestoreDrills: part("OK") },
    recurrence: { diagnosticCadence: round(24, 0), forecastCadence: round(null, null), assuranceCadence: round(168, 1_700_000_000_000), benchCadence: { configuredDays: 7, lastRunTs: null, nextRunTs: null, status: "UNKNOWN" } },
    controls: { mapId: "map", families: [
      { familyId: "access", title: "Who may do what", statusSummary: { pass: 1, fail: 1, insufficient: 0 }, controls: [
        { controlId: "AC-1", status: "PASS", reasons: ["Roles are signed."], evidenceRefs: [] }, { controlId: "AC-2", status: "FAIL", reasons: ["One key is too old."], evidenceRefs: [] }] },
      { familyId: "logs", title: "What is written down", statusSummary: { pass: 0, fail: 0, insufficient: 2 }, controls: [] }] }
  },
  proofBindings: { transparencyRootSha256: sha, merkleRootSha256: sha, includedEventProofIds: ["inc_0123456789abcdef"], calculationManifestSha256: sha }
});

export const smallBinder = (): RestrictedBinder => restrictedBinderSchema.parse({
  v: 2, binderId: "binder_small", generatedTs: 1_700_000_000_000, scope: { type: "AGENT", idHash: "0123456789abcdef" }, proofFilesSha256: sha,
  proofBindings: { transparencyRootSha256: sha, merkleRootSha256: sha, includedEventProofIds: [], calculationManifestSha256: sha },
  disclosure: { requestId: "req_7", requestSha256: sha, controlIds: ["AC-1"], proofIds: ["inc_0123456789abcdef"], artifacts: [{ idSha256: sha, sha256: sha, eventHash: sha }], sourceEventHashes: [] },
  sections: { controls: { mapId: "map", families: [{ familyId: "access", statusSummary: { pass: 1, fail: 0, insufficient: 0 }, controls: [{ controlId: "AC-1", status: "PASS" }] }] } }
});

/** The answer of the check of a case file. */
export const checkOf = (file: { binderId: string; generatedTs: number }, integrity = "pass", key: string | null = "not-pinned") => ({
  ok: integrity === "pass" && key === null, binder: binder({ id: file.binderId, at: file.generatedTs, overall: 2.4 }), errors: [], fileSha256: sha,
  report: { integrity: { status: integrity }, issuerAdmission: { status: key === null ? "pass" : "fail", signatures: [{ status: key ?? "admitted" }] } }
});
export type CaseFile = (typeof FILES)[number];

export const checkCode = "AMC2-" + Array<string>(13).fill("AAAA").join("-");
export const approval = (status: string) => ({
  status, request: { approvalRequestId: "apr_1", toolName: "audit.binder.export", initiator: "owner", rolesAllowed: ["OWNER", "AUDITOR"] },
  requestBindingDigestSha256: sha, requestIntegrity: { valid: true }, chainIntegrity: { valid: true }, contextIntegrity: { valid: true },
  decisions: [{ userId: "l", username: "Lena", decision: "APPROVE_EXECUTE" }], quorum: { required: 2, received: 1 }
});
export const preview = (externalShare = false, omit: string[] = [], expiresTs = Date.now() + 900000) => {
  const selection = { scopeType: "AGENT", scopeId: "claims", reader: { kind: "board", name: "The board" }, externalShare, omit };
  const preparedBy = { name: "Mina", id: "owner" };
  const report = binder();
  const papers = ["agent", "job", "rules", "decisions", "tests", "actions", "missing"].map(kind => {
    const omitted = omit.includes(kind);
    const rows = kind === "missing" ? omit.map(part => ({ at: 1, refs: [], facts: { kind: part, reason: "omitted", by: preparedBy } }))
      : kind === "job" && !omitted ? [{ at: 1, refs: [{ id: "a", strength: "said", sha256: sha }], facts: { projectId: "p", job: "Read <b>letters" } }] : [];
    return { v: 1, binderId: report.binderId, kind, state: omitted ? "omitted" : rows.length || kind === "missing" ? "included" : "unavailable",
      rows, ...(omitted && { omittedBy: preparedBy }) };
  });
  const member = (path: string, data: unknown) => {
    const bytes = Buffer.from(JSON.stringify(data));
    return { path, bytes: bytes.length, sha256: sha, contentBase64: bytes.toString("base64") };
  };
  const files = papers.map(p => member(`papers/${p.kind}.json`, p));
  const caseFile = { v: 1, reader: selection.reader, preparedBy, fromTs: 1, throughTs: report.generatedTs, members: [],
    papers: papers.map(({ kind }, i) => ({ kind, path: files[i]!.path, bytes: files[i]!.bytes, sha256: sha })) };
  const reviewed = { ...report, caseFile };
  return { binder: reviewed, selection, papers, files: [...files, member("binder.json", reviewed)], outFile: "case.amcaudit", externalShare,
    reviewId: "20eb1212-d0e0-4451-b777-a89e414ec937", digest: sha, expiresTs, requestDigestSha256: sha };
};
