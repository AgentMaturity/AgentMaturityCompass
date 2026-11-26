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

/** Every file that calls a ledger or agent-run verifier, and what it does with a not-clean verdict. */
const ISSUES = "issues a positive result: wraps the verdict in ledgerIssuanceVerdict";
const DECISIONS: Record<string, { decision: string; mustContain?: string }> = {
  "src/transparency/sessionAnchorProof.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/evidence/auditPacket.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/audit/binderCollector.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/assurance/assuranceRunner.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/redteam/runner.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/diagnostic/runner.ts": { decision: ISSUES, mustContain: "ledgerIssuanceVerdict(" },
  "src/agent/runReport.ts": { decision: "defines verifyAgentRun(s): head mark always on; ok is false for a changed identity", mustContain: "\"identity-changed\"" },
  "src/a4/assembleBuild.ts": { decision: "A4 Review: erasure findings and a changed identity read as not verified", mustContain: "\"identity-changed\"" },
  "src/harness/harnessCli.ts": { decision: "harness verify: refuses a run that does not verify or has a changed identity", mustContain: "\"identity-changed\"" },
  "src/compliance/validationSessions.ts": { decision: "validation package: keeps only runs with ok (false for every not-clean verdict) and names why", mustContain: "\"identity-changed\"" },
  "src/lifecycle/monitoringEvidence.ts": { decision: "monitoring: accepts only runs verifyAgentRuns reports ok" },
  "src/studio/nativeTaskVerdict.ts": { decision: "Studio Close and verify: verified only on ok; a changed identity is named", mustContain: "\"identity-changed\"" },
  "src/cli.ts": { decision: "amc verify, verify all, evidence verify: the CLI verdict functions (ledgerExitCode, verifyAllExit)" },
  "src/cli-session-commands.ts": { decision: "session verify uses ledgerExitCode; session replay refuses a failed chain and reads only" },
  "src/cli/agentLoopVerification.ts": { decision: "agent-loop verify: agentRunExitCode" },
  "src/verify/verifyAll.ts": { decision: "verify all: status and headAnchor go to verifyAllExit" },
  "src/ledger/ledgerVerification.ts": { decision: "defines the verifiers" },
  "src/index.ts": { decision: "re-exports the verifier" },
  "src/agent/index.ts": { decision: "re-exports the verifier" },
  "src/ledger/ledger.ts": { decision: "re-exports the verifier" },
  "src/a4/spec/assemble.ts": { decision: "words only (names the verifier in a label)" },
  "src/a4/stages/assemble.ts": { decision: "words only (names the verifier in a description)" },
  "src/assurance/certificate.ts": { decision: "verifies a carried ledger copy in a staging folder: no machine mark applies; a failure is an error" },
  "src/bundles/bundle.ts": { decision: "verifies an extracted bundle in a staging folder: no machine mark applies; a failure is an error" },
  "src/ops/backup/backupEngine.ts": { decision: "verifies a staged backup copy: no machine mark applies; a failure is an error" },
  "src/actions/actionEvidenceCoverage.ts": { decision: "coverage metric: not evaluated on a failed chain; issues no verdict" },
  "src/kernel/services/evidenceServices.ts": { decision: "returns the raw verdict to its caller" },
  "src/ledger/verifyRepair.ts": { decision: "repair tool: reads the verdict before repairing" },
  "src/migration/legacy/scan.ts": { decision: "migration scan: a gate on the raw verdict, issues nothing" },
  "src/ops/retention/retentionEngine.ts": { decision: "retention: reports verification errors after pruning" },
  "src/unified/unifiedSurfaceInspection.ts": { decision: "inspection display: shows not-evaluated payloads separately (B1), issues nothing" },
  "src/session/sessionCompactionWorkflow.ts": { decision: "writer gate: the head anchor never makes a writer refuse (by design)" },
  "src/session/sessionResume.ts": { decision: "writer gate: the head anchor never makes a writer refuse (by design)" },
  "src/session/sessionRecovery.ts": { decision: "writer gate: the head anchor never makes a writer refuse (by design)" }
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return path.endsWith(join("console", "assets")) ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("every caller of the ledger and agent-run verifiers has a decision", () => {
  const root = join(__dirname, "..");
  const callers = sourceFiles(join(root, "src")).filter(path => readFileSync(path, "utf8").split("\n")
    .some(line => /^\s*[^/* ]/.test(line) && /\b(verifyLedgerIntegrity|verifyAll|verifyAgentRuns?|verifyNativeSessionContinuation)\b/.test(line)))
    .map(path => relative(root, path)).sort();

  it("lists exactly the current callers", () => {
    expect(callers).toEqual(Object.keys(DECISIONS).sort());
  });

  it.each(Object.entries(DECISIONS).filter(([, entry]) => entry.mustContain !== undefined))("%s applies its decision in code", (path, entry) => {
    expect(readFileSync(join(root, path), "utf8")).toContain(entry.mustContain);
  });
});
