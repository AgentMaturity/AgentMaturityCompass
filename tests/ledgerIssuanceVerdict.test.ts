import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerExitCode } from "../src/cli-trust-flags.js";
import { ledgerIssuanceVerdict } from "../src/ledger/ledgerIssuanceVerdict.js";
import { nativeEvidenceVerdict } from "../src/studio/nativeTaskVerdict.js";
import type { IssuerAdmission, TrustContext } from "../src/trust/index.js";

/**
 * A place that issues, exports or attests on a workspace ledger verdict has no acceptance flag, so it must withhold the
 * positive result for every verdict the CLI does not pass with exit 0. The first test keeps the two in step; the second
 * lists every caller of the ledger and agent-run verifiers with the decision taken for it, so a new caller needs one.
 */
const trust = { allowUnanchored: false } as TrustContext;
const anchored = { anchored: true, monitorFingerprint: "f".repeat(64), expectedFingerprint: "f".repeat(64) };

describe("the issuance verdict equals the CLI's exit-0 verdict", () => {
  const cases = [
    { name: "clean", result: { ok: true } },
    { name: "failed", result: { ok: false } },
    { name: "payloads not evaluated", result: { ok: true, payloadsNotEvaluated: ["blob"] } },
    { name: "quarantined sessions", result: { ok: false, status: "verified-with-quarantine" as const, quarantinedSessions: ["s"], rollbackChecked: true } },
    { name: "identity changed", result: { ok: true, headAnchor: { checked: true, position: null, status: "identity-changed" as const } } },
    { name: "re-anchor needed", result: { ok: true, headAnchor: { checked: false, position: null, status: "reanchor-needed" as const } } },
    { name: "anchor matched", result: { ok: true, headAnchor: { checked: true, position: 4, status: "matched" as const }, sealDowngradeChecked: true, legacySeals: 0 } },
    { name: "anchor unavailable", result: { ok: true, headAnchor: { checked: false, position: null, status: "no-mark" as const } } },
    { name: "legacy seals unchecked", result: { ok: true, sealDowngradeChecked: false, legacySeals: 2 } }
  ];
  const refused = { status: "distrusted", source: "built-in-distrust" } as unknown as IssuerAdmission;
  const roots = [
    { root: "anchored", trustRoot: anchored },
    { root: "unanchored (nobody pinned the monitor key)", trustRoot: { anchored: false, monitorFingerprint: "a".repeat(64), expectedFingerprint: null } },
    { root: "self-trust (workspace-self is never anchored)", trustRoot: { anchored: false, monitorFingerprint: "a".repeat(64), expectedFingerprint: null,
      monitorAdmission: { status: "admitted", source: "workspace-self" } as unknown as IssuerAdmission } },
    { root: "distrusted monitor key", trustRoot: { anchored: false, monitorFingerprint: "a".repeat(64), expectedFingerprint: null, monitorAdmission: refused } }
  ];
  const flagSets = [{}, { requireHeadAnchor: true }, { requireSealCheck: true }, { requireHeadAnchor: true, requireSealCheck: true }];
  const matrix = cases.flatMap(({ name, result }) => roots.flatMap(({ root, trustRoot }) =>
    flagSets.map(flags => ({ label: `${name}, ${root}, ${JSON.stringify(flags)}`, result, trustRoot, flags }))));
  it.each(matrix)("$label", ({ result, trustRoot, flags }) => {
    const full = { ...result, errors: [] as string[], trustRoot };
    const issued = ledgerIssuanceVerdict(full, flags);
    expect(issued.ok).toBe(ledgerExitCode(full, trust, flags) === 0);
    expect(issued.notClean === undefined).toBe(issued.ok);
  });

  it("review PoC M2: ok:true with an unanchored trust root no longer issues", () => {
    const result = { ok: true, errors: [] as string[], trustRoot: { anchored: false, monitorFingerprint: "a".repeat(64), expectedFingerprint: null } };
    const issued = ledgerIssuanceVerdict(result);
    expect(issued.ok).toBe(false);
    expect(issued.notClean).toBe("monitor-key-not-pinned");
    expect(issued.errors[0]).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(ledgerExitCode(result, trust)).toBe(1);
  });

  it("evidence this machine anchored at another path (re-anchor needed) withholds issuance, named", () => {
    const moved = { ok: true, errors: [] as string[], trustRoot: anchored, headAnchor: { checked: false, position: null, status: "reanchor-needed" as const } };
    const issued = ledgerIssuanceVerdict(moved);
    expect(issued.ok).toBe(false);
    expect(issued.notClean).toBe("head-anchor-reanchor-needed");
    expect(issued.errors).toEqual(["Not clean enough to rely on (head-anchor-reanchor-needed): this machine anchored this evidence at another path, not here (a copy or a moved folder)."]);
  });

  it("required checks name themselves", () => {
    const result = { ok: true, errors: [] as string[], trustRoot: anchored, headAnchor: { checked: false, position: null, status: "no-mark" as const } };
    expect(ledgerIssuanceVerdict(result, { requireHeadAnchor: true }).notClean).toBe("head-anchor-unavailable");
    expect(ledgerIssuanceVerdict({ ...result, sealDowngradeChecked: false, legacySeals: 1 }, { requireSealCheck: true }).notClean).toBe("seal-check-unavailable");
    expect(ledgerIssuanceVerdict(result).ok).toBe(true);
  });

  it("names the status in its errors and leaves a clean verdict unchanged", () => {
    const clean = { ok: true, errors: [] as string[], trustRoot: anchored };
    expect(ledgerIssuanceVerdict(clean)).toBe(clean);
    expect(ledgerIssuanceVerdict({ ok: true, errors: [], trustRoot: anchored, headAnchor: { checked: true, position: null, status: "identity-changed" } }).errors)
      .toEqual(["Not clean enough to rely on (head-anchor-identity-changed): this machine anchored a different workspace identity at this path."]);
    expect(ledgerIssuanceVerdict({ ok: true, errors: [], trustRoot: anchored, payloadsNotEvaluated: ["b"] }).errors)
      .toEqual(["Not clean enough to rely on (payloads-not-evaluated): some payloads were not evaluated (the vault holding their key is locked)."]);
    expect(ledgerIssuanceVerdict({ ok: false, errors: ["q"], trustRoot: anchored, status: "verified-with-quarantine" as const }).errors)
      .toEqual(["q", "Not clean enough to rely on (verified-with-quarantine): sessions with missing records are quarantined."]);
  });

  it("Studio's native task verdict names a changed identity instead of an unpinned key", () => {
    const report = { ok: false, prefixVerified: false, integrityOk: true, scope: "complete-ledger", unfinalizedSessions: [],
      headAnchor: { checked: true, position: null, status: "identity-changed" } };
    expect(nativeEvidenceVerdict(report).error).toBe("This machine anchored a different workspace identity at this path; the store was replaced or the "
      + "workspace was re-created. If that was you, run amc session accept-head --reason \"<why>\" yourself in a terminal. No verified result is claimed.");
  });
});

/**
 * Every place that issues, labels or publishes something about a ledger or run, found by what it produces, not only by
 * who calls two verifier functions, so a wrapper cannot hide one:
 * - verifier: calls a ledger or agent-run verifier, or a wrapper of one (verifyLedgerForIssuance, ledgerIssuanceVerdict);
 * - transparency: appends a transparency entry (a published claim);
 * - positive: sets `verified: true`, `verificationPassed`/`integrityOk`/`ledgerVerified: true`, `verification: "verified"`
 *   or the red-team SIGNED_VALID label on an output;
 * - signs-evidence: signs (artifact-seal, policy signer, run hash, bundle manifest) in a file that reads ledger evidence.
 * Each entry carries a decision and the reason for it; `mustContain` checks the decision is in the code.
 */
type Decision = { decision: string; reason: string; mustContain?: string };
const ISSUES = "issues on verifyLedgerForIssuance: the live store, this machine's head mark, the operator's trust context and the issuance checks";
const issues = (reason: string): Decision => ({ decision: ISSUES, reason, mustContain: "verifyLedgerForIssuance(" });
const PUBLISHED = "records that a signed policy, configuration or plan was published, applied or requested";
const published = (what: string): Decision => ({ decision: PUBLISHED, reason: `${what}; the entry claims nothing about the ledger's integrity` });
const ROW_PROVENANCE = "row or source provenance: `verified: true` means one signature or one source was checked, never a ledger verdict";
const provenance = (what: string): Decision => ({ decision: ROW_PROVENANCE, reason: what });
const WRITER = "writer gate: the head anchor never makes a writer refuse (by design); it issues nothing";
const RECHECK = "re-checks at export: assertLedgerCleanForIssuance refuses the signed artefact, naming why, unless the live ledger passes now";
const recheck = (what: string): Decision => ({ decision: RECHECK, reason: what, mustContain: "assertLedgerCleanForIssuance(" });
const through = (what: string): Decision => ({ decision: "issues through a producer that re-checks at export", reason: what });

const prerequisite = (reason: string): Decision => ({ decision: "requires a clean ledger before starting work", reason, mustContain: "assertLedgerCleanForIssuance(" });

const DECISIONS: Record<string, Decision> = {
  "src/fleet/trustComposition.ts": recheck("signed fleet trust composition carries integrity indexes from recorded runs"),
  "src/experiments/executedExperiment.ts": prerequisite("an executed experiment checks the ledger before the first trial"),
  "src/experiments/improvementLoop.ts": prerequisite("the improvement loop checks the ledger before writing or running a candidate"),
  "src/experiments/architectureTrials.ts": prerequisite("an architecture comparison checks the ledger before starting trials"),
  // Issuers that now verify the live ledger themselves.
  "src/attest/runManifest.ts": issues("run summary export requires the operator's monitor and the authenticated sealed run"),
  "src/studio/agentAssessment.ts": issues("Studio withholds the latest assessment and its comparison unless the live ledger passes verification"),
  "src/attest/recordingMonitor.ts": issues("practice and reply reservations require the operator’s trusted monitor and an anchored ledger"),
  "src/transparency/sessionAnchorProof.ts": issues("session proof bundle: refuses on a not-clean verdict"),
  "src/transparency/sessionAnchor.ts": issues("amc session anchor: the SESSION_ROOT entry is refused on a not-clean verdict"),
  "src/evidence/auditPacket.ts": issues("audit packet: one trust context for both verdicts; the signed manifest carries integrityStatus and the CLI exits 1 when not verified"),
  "src/audit/binderCollector.ts": issues("audit binder: the ledgerHashChainValid fact is verified only on a clean verdict and otherwise names why"),
  "src/assurance/assuranceCertificates.ts": recheck("assurance certificate checks the sealed report and the live ledger before signing and at publication"),
  "src/setup/codingMoveJournal.ts": {
    decision: "verifies a local setup recovery only",
    reason: "the committed key and anchor allow a first-time move without a monitor pin only when no operator trust is configured",
    mustContain: "ledgerVerdictCode(verified, localOnly, checks)"
  },
  "src/assurance/assuranceRunner.ts": issues("assurance run: no longer workspace self-trust; verifyAssuranceRun reads the caller's pinned trust"),
  "src/redteam/runner.ts": issues("red-team run: SIGNED_VALID only on a clean verdict; no longer workspace self-trust"),
  "src/diagnostic/runner.ts": issues("diagnostic run: VALID and verificationPassed only on a clean verdict; an unpinned key is FLAG_LEDGER_UNPINNED, not tamper"),
  "src/cert/trustCertificate.ts": issues("trust certificate: refuses a broken link before the verdict, then a not-clean verdict (M2-4)"),
  "src/bundles/bundle.ts": issues("bundle export: refuses before the manifest signature, attestation and BUNDLE_EXPORTED entry; bundle verify checks a staged copy with no machine mark"),
  "src/lifecycle/monitoringEvidence.ts": issues("monitoring and post-market reports: no session counts as verified without a clean whole-ledger verdict; run checks use the operator's trust"),
  "src/compliance/validationSessions.ts": issues("validation package: suite and operations rows need a clean verdict under the trust its evidenceKeys record"),
  "src/evolve/evolveBundle.ts": issues("evolve export: refuses on a not-clean verdict; reconcileBundle's verified: true is the importer reading the export-time check"),
  "src/passport/passportInputs.ts": {
    decision: "checks the live ledger for the passport and reuses the verdict while the store key stays the same",
    reason: "the collector needs the issuance verdict and the maker can request a fresh check",
    mustContain: "const passes = verifyLedgerForIssuance(workspace).ok;"
  },
  "src/passport/passportCollector.ts": issues("passport: VERIFIED also needs a clean verdict now (LEDGER_NOT_CLEAN otherwise)"),
  "src/passport/passportApi.ts": issues("badge: a cached VERIFIED passport shows INFO while the live ledger does not pass; passport entries record their own events"),
  "src/domains/conformance/conformanceRun.ts": issues("conformance run: stored assurance reports are reused only after a clean verdict"),
  "src/ledger/issuanceVerification.ts": issues("defines the issuer verdict"),
  // Issuers that reach the verdict through another issuer.
  "src/assurance/certificate.ts": { decision: "issues through exportEvidenceBundle, which verifies the live ledger first; the exported copy is then re-checked under workspace self-trust as a documented round trip", reason: "CERT_ISSUED follows only a refused-or-clean export", mustContain: "exportEvidenceBundle(" },
  // Run verifiers and their consumers.
  "src/agent/runReport.ts": { decision: "defines verifyAgentRun(s): ok is false for a changed identity, a path not anchored here (anchorNeedsPerson) and while payloads were not evaluated", reason: "M2-3", mustContain: "run.payloadsNotEvaluated.length === 0" },
  "src/a4/assembleBuild.ts": { decision: "A4 Review: erasure, a changed identity, re-anchor needed and unevaluated payloads read as not verified, named", reason: "M2-3", mustContain: "\"payloads-not-evaluated\"" },
  "src/harness/harnessCli.ts": { decision: "harness verify: refuses a changed identity or re-anchor needed; unevaluated payloads exit 3", reason: "M2-3", mustContain: "payloadsNotEvaluated" },
  "src/cli-session-check-command.ts": {
    decision: "session check uses the agent run verdict",
    reason: "other open sessions may wait only when the run is sound and no session is quarantined",
    mustContain: `const intact = soundBesideOpenSessions(report) && !report.quarantinedSessions?.length;
        const code = agentRunExitCode({ ...report, ...seals, integrityOk: report.integrityOk || intact }, trust);`
  },
  "src/cli/agentLoopVerification.ts": { decision: "agent-loop verify: agentRunExitCode (not-evaluated payloads exit 3)", reason: "M2-3" },
  "src/studio/nativeTaskVerdict.ts": { decision: "Studio Close and verify: verified only on ok; a changed identity, re-anchor needed, NOT EVALUATED and NOT PINNED are each named with their next step", reason: "M2-3 and first run", mustContain: "NOT PINNED: " },
  "src/trust/monitorPin.ts": issues("amc trust pin-monitor: refuses to pin a key the ledger does not verify under, before the operator factor"),
  // CLI verdicts.
  "src/ledger/ledgerIssuanceVerdict.ts": { decision: "defines ledgerVerdictCode, shared by the CLI and every issuer", reason: "parity by construction" },
  "src/you/aboutYouPerson.ts": { decision: "issues nothing: `verified` says whether the signed rules of this folder could be checked", reason: "in a regulated folder, or one whose rules cannot be checked, no AI gets a person's lines", mustContain: "regulatedLeaseProfile(" },
  "src/cli-trust-flags.ts": { decision: "ledgerExitCode prints around ledgerVerdictCode", reason: "parity by construction", mustContain: "ledgerVerdictCode(" },
  "src/cli.ts": { decision: "amc verify, verify all, evidence verify: the CLI verdict functions (ledgerExitCode, verifyAllExit)", reason: "the CLI verdict itself" },
  "src/cli-session-commands.ts": { decision: "session verify uses ledgerExitCode; session replay refuses a failed chain and reads only", reason: "the CLI verdict itself" },
  "src/verify/verifyAll.ts": { decision: "verify all: status and headAnchor go to verifyAllExit", reason: "the CLI verdict itself" },
  "src/ledger/ledgerVerification.ts": { decision: "defines the verifiers", reason: "source of every verdict" },
  "src/index.ts": { decision: "re-exports the verifier", reason: "no output of its own" },
  "src/agent/index.ts": { decision: "re-exports the verifier", reason: "no output of its own" },
  "src/ledger/ledger.ts": { decision: "re-exports the verifier; signs rows and run hashes as the writer", reason: "the writer, not an issuer of verdicts" },
  "src/a4/spec/assemble.ts": { decision: "words only (names the verifier in a label)", reason: "no output" },
  "src/a4/stages/assemble.ts": { decision: "words only (names the verifier in a description)", reason: "no output" },
  // Verdicts that issue nothing positive.
  "src/ops/backup/backupEngine.ts": { decision: "backup restore seals the staged copy before committing it and refuses failed protected ledgers", reason: "M2-5", mustContain: "sealRestore(stage, target, verify.report," },
  "src/ops/backup/sealRestore.ts": { decision: "compare staged evidence to destination marks and record the structured ledgerIssuanceVerdict status in BACKUP_RESTORED", reason: "M2-5", mustContain: "verifyLedgerForRestore(stage, target, { now, trust })" },
  "src/ops/retention/retentionEngine.ts": { decision: "retention verify: not ok with unevaluated payloads", reason: "M2-5", mustContain: "payloadsNotEvaluated" },
  "src/ops/retention/retentionRun.ts": { decision: "retention run: records the prune it made (RETENTION entry) and signs its segment manifests", reason: "a record of an action on the ledger, not a verdict about it" },
  "src/actions/actionEvidenceCoverage.ts": { decision: "coverage metric: not evaluated on a failed chain; issues no verdict", reason: "a metric" },
  "src/kernel/services/evidenceServices.ts": { decision: "returns the raw verdict to its caller", reason: "no output of its own" },
  "src/ops/backup/protectedBackup.ts": {
    decision: "checks the source ledger before a protected backup or restore",
    reason: "requires evaluated payloads and an anchored root, or an admitted monitor for a local source",
    mustContain: "verified.trustRoot.monitorAdmission?.status"
  },
  "src/ops/backup/recordCheck.ts": {
    decision: "a copy is whole only when its rows, its saved texts and the signed list of these texts check out",
    reason: "it says that the records fit together, not whose key signed them. Whoever opens the copy hears about the key",
    mustContain: 'return found("failed")'
  },
  "src/ledger/verifyRepair.ts": { decision: "repair tool: reads the verdict before repairing", reason: "issues nothing" },
  "src/migration/legacy/scan.ts": { decision: "migration scan: a gate on the raw verdict, issues nothing", reason: "issues nothing" },
  "src/unified/unifiedSurfaceInspection.ts": { decision: "inspection display: shows not-evaluated payloads separately (B1), issues nothing", reason: "display only" },
  "src/session/sessionCompactionWorkflow.ts": { decision: WRITER, reason: "writer" },
  "src/session/sessionResume.ts": { decision: WRITER, reason: "writer" },
  "src/session/sessionRecovery.ts": { decision: WRITER, reason: "writer" },
  // Transparency entries about published policies, plans and artefacts.
  "src/a4/a4Binder.ts": { decision: "A4 binder: its verifier/report.json is the standalone verifier's build-time report against the builder's trust list, and the packet says so", reason: "labelled with what it attests" },
  "src/a4/a4Transparency.ts": published("A4 package signed"),
  "src/a4/stages/activate.ts": published("A4 activation"),
  "src/a4/a4Store.ts": { decision: "A4 store signs its own records (packages, builds); verdicts come from assembleBuild", reason: "records, not a ledger verdict" },
  "src/approvals/approvalPolicyEngine.ts": published("approval policy signed"),
  "src/assurance/assuranceControlPlane.ts": published("assurance policy applied, waiver requested"),
  "src/assurance/assuranceWaiverPublication.ts": published("assurance waiver active or revoked"),
  "src/audit/auditApi.ts": published("audit map or policy applied"),
  "src/audit/evidenceRequestStore.ts": published("audit evidence request created or changed"),
  "src/bench/benchApi.ts": through("publishes a bench artefact createBenchArtifact re-checked"),
  "src/bench/benchArtifact.ts": recheck("bench artefact built from stored runs"),
  "src/bench/benchComparer.ts": published("bench comparison created from bench artefacts"),
  "src/benchmarks/benchExport.ts": recheck("benchmark export carries a stored run's integrityIndex"),
  "src/bom/bomVerifier.ts": published("BOM signed"),
  "src/bootstrap/bootstrap.ts": published("bootstrap completed"),
  "src/bridge/bridgeServer.ts": published("prompt pack enforced or an override attempt"),
  "src/cgx/cgxApi.ts": published("context graph pack created"),
  "src/cgx/cgxBuilder.ts": published("context graph created"),
  "src/ci/gatePolicyPublication.ts": published("gate policy signed"),
  "src/drift/alerts.ts": published("the drift policy setup entry records the signed rules digest"),
  "src/enforce/actionEvidenceLogic.ts": published("action policy evidence logic applied or rolled back"),
  "src/enforce/scopeTemplates.ts": published("policy scope template applied"),
  "src/experiments/experimentRunner.ts": recheck("signed experiment report"),
  "src/forecast/forecastEngine.ts": published("forecast or advisory created, policy updated"),
  "src/keys/anchorLog.ts": published("key anchor recorded"),
  "src/mechanic/executionEngine.ts": published("mechanic plan approval requested"),
  "src/mechanic/mechanicApi.ts": published("mechanic plan events"),
  "src/org/orgCommitments.ts": published("organisation commitments"),
  "src/org/orgEngine.ts": recheck("organisation scorecard carries stored runs' integrity indexes"),
  "src/outcomes/outcomeContractEngine.ts": published("outcome contract signed"),
  "src/outcomes/observedWork.ts": provenance("checks individual signed replies and file observations before the outcome report verifies the ledger"),
  "src/outcomes/outcomeReport.ts": recheck("outcome report built from recorded outcome events"),
  "src/outcomes/outcomeCli.ts": through("outcome commands sign through runOutcomeReport"),
  "src/passport/passportArtifact.ts": { decision: "passport created or exported: the artefact comes from passportCollector, which applies the fresh verdict", reason: "issues through passportCollector" },
  "src/plugins/pluginApi.ts": published("plugin installed or changed"),
  "src/policyPacks/packApply.ts": published("policy pack applied"),
  "src/prompt/promptPackApi.ts": published("prompt pack created, policy applied or a lint failure"),
  "src/standard/standardApi.ts": published("standard schemas generated or checked"),
  "src/storage/blobs/blobCli.ts": published("blob re-encryption batch"),
  "src/transformation/transformAttestations.ts": published("transformation task attested"),
  "src/transformation/transformPlanner.ts": published("transformation plan or map"),
  "src/transformation/transformTracker.ts": published("transformation plan updated"),
  "src/transparency/configWitness.ts": published("configuration witness"),
  "src/transparency/logChain.ts": { decision: "defines appendTransparencyEntry", reason: "the writer" },
  "src/transparency/transparencyMerkleCli.ts": published("Merkle tree migrated"),
  "src/value/valueApi.ts": published("value contract, event or policy"),
  // Signers in files that read ledger evidence.
  "src/artifact/artifactProvenance.ts": { decision: "artefact provenance: signs what it recorded and returns its own verification result", reason: "a record of an artefact, not a ledger verdict" },
  "src/budgets/budgets.ts": { decision: "budget configuration signer", reason: "configuration, not a ledger verdict" },
  "src/incidents/oversightRecord.ts": { decision: "oversight record: refuses to append on a failed chain", reason: "a record, refuses on failure" },
  "src/ingest/ingest.ts": { decision: "ingest signs what it ingests as ledger rows", reason: "the writer" },
  "src/operator/reviewPacket.ts": { decision: "review packet: its verifier report is the build-time report against the builder's trust list, and the packet says so", reason: "labelled with what it attests" },
  "src/runtime/changeEnvelope.ts": { decision: "change envelope signer", reason: "a record of a change, not a ledger verdict" },
  "src/runtime/killSwitch.ts": { decision: "kill switch state signer", reason: "a control record, not a ledger verdict" },
  "src/storage/workspaceRecordStore.ts": { decision: "workspace record signer", reason: "a record, not a ledger verdict" },
  "src/time/checkpoint.ts": { decision: "time checkpoint signer", reason: "a time record, not a ledger verdict" },
  // Row or source provenance labels.
  "src/api/consoleReadRoutes2.ts": { decision: "console list of A4 packages: verified means the package signature verified", reason: "package signature, not a ledger verdict" },
  "src/assurance/executed/evidence.ts": provenance("executed assurance row provenance"),
  "src/attest/portableSession.ts": issues("signs portable statements from a pinned, sealed session and rechecks its receipt bindings"),
  "src/audit/validationPackage.ts": { decision: "validation package references: labelled verified only from the collection validationSessions gates on the fresh verdict", reason: "issues through validationSessions" },
  "src/catalog/evidence/mappingAdapter.ts": provenance("catalog evidence item provenance"),
  "src/catalog/evidence/types.ts": provenance("the provenance type"),
  "src/claims/evidenceProvenance.ts": provenance("a row signed by a trust-list key"),
  "src/compliance/validationControlEvidence.ts": { decision: "validation control references: labelled verified only from the gated collection", reason: "issues through validationSessions" },
  "src/domains/deep/health.ts": provenance("a regulation source was read"),
  "src/domains/deep/wealth.ts": provenance("a regulation source was read"),
  "src/domains/operatingProfiles/operatingProfileSources.ts": provenance("a source was read"),
  "src/enforce/formalVerification.ts": provenance("a formal property check result"),
  "src/experiments/verifyDecisionPacket.ts": {
    decision: "verifies a historical experiment decision",
    reason: "checks the signed packet and sealed report against supplied keys and replays the recorded gate policy",
    mustContain: 'scope: "historical-decision"',
  },
  "src/incidents/regulatoryClocksTable.ts": provenance("a regulation source was read"),
  "src/integrations/source/sourceIntakeCli.ts": provenance("an intake policy signature verified"),
  "src/leases/regulatedProfile.ts": provenance("a lease profile signature verified"),
  "src/redteam/redteamStore.ts": { decision: "reads a stored red-team report: accepts only SIGNED_VALID, which the runner gives only on a clean verdict", reason: "consumer of the runner's label" },
  "src/score/mutualVerification.ts": provenance("a mutual signature check"),
  "src/shield/conversationIntegrity.ts": provenance("a conversation hash check"),
  "src/vault/zkPrivacy.ts": provenance("a proof check")
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return path.endsWith(join("console", "assets")) ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

const VERIFIER = /\b(verifyLedgerForRestore|verifyLedgerIntegrity|verifyAll|verifyAgentRuns?|verifyNativeSessionContinuation|verifyLedgerForIssuance|assertLedgerCleanForIssuance|ledgerIssuanceVerdict|issuanceContext|ledgerVerdictCode)\b/;
const TRANSPARENCY = /\bappendTransparencyEntry\s*\(/;
const POSITIVE = /\b(verified|verificationPassed|integrityOk|ledgerVerified)\s*:\s*true\b|verification\s*:\s*"verified"|"SIGNED_VALID"/;
const SIGNS = /\b(signWithPurposeKey|signDigestWithPolicy|signDigestWithPolicyAsync|signRunHash|createManifestSignature)\s*\(/;
const EVIDENCE = /\b(openLedger|loadRunReport|latestTrustedRun|loadLatestRunSnapshot|readSessionRootDescriptor|getAllEvents)\b|evidence_events|evidence\.sqlite/;

describe("every issuer, found by what it produces, has a decision and a reason", () => {
  const root = join(__dirname, "..");
  const producers = sourceFiles(join(root, "src")).filter(path => {
    // Code lines only: no comments, no imports (an import alone produces nothing).
    const code = readFileSync(path, "utf8").split("\n").filter(line => /^\s*[^/* ]/.test(line) && !/^\s*import\s/.test(line)).join("\n");
    return VERIFIER.test(code) || TRANSPARENCY.test(code) || POSITIVE.test(code) || (SIGNS.test(code) && EVIDENCE.test(code));
  }).map(path => relative(root, path)).sort();

  it("lists exactly the current producers", () => {
    expect(producers).toEqual(Object.keys(DECISIONS).sort());
  });

  it("every entry carries a decision and a reason", () => {
    for (const [path, entry] of Object.entries(DECISIONS)) expect([path, entry.decision.length > 0 && entry.reason.length > 0]).toEqual([path, true]);
  });

  it.each(Object.entries(DECISIONS).filter(([, entry]) => entry.mustContain !== undefined))("%s applies its decision in code", (path, entry) => {
    expect(readFileSync(join(root, path), "utf8")).toContain(entry.mustContain);
  });

  it("the run verifier and its consumers withhold a path not anchored here (the head-anchor lane's re-anchor status)", () => {
    expect(readFileSync(join(root, "src/cli-session-check-command.ts"), "utf8")).toContain("verifyAgentRun(workspace, id, trust,");
    expect(readFileSync(join(root, "src/agent/runReport.ts"), "utf8")).toContain("anchorNeedsPerson(");
    expect(readFileSync(join(root, "src/a4/assembleBuild.ts"), "utf8")).toContain("\"head-anchor-reanchor-needed\"");
    expect(readFileSync(join(root, "src/harness/harnessCli.ts"), "utf8")).toContain("\"reanchor-needed\"");
  });

  it("a wrapper cannot hide an issuer: a file whose only verdict comes through verifyLedgerForIssuance is still listed", () => {
    expect(producers).toContain("src/transparency/sessionAnchor.ts");
    expect(producers).toContain("src/passport/passportApi.ts");
  });
});
