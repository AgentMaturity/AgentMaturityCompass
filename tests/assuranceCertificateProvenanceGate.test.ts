import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { writeSealedReport } from "./helpers/sealedRun.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { collectAuditBinderData } from "../src/audit/binderCollector.js";
import { loadAuditMapActive } from "../src/audit/auditMapStore.js";
import { loadAuditPolicy } from "../src/audit/auditPolicyStore.js";

import { initWorkspace } from "../src/workspace.js";
import { runAssurance } from "../src/assurance/assuranceRunner.js";
import { issueAssuranceCertificate } from "../src/assurance/assuranceCertificates.js";
import { assuranceRunJsonPath, initAssurancePolicy, loadAssurancePolicy, saveAssurancePolicy } from "../src/assurance/assurancePolicyStore.js";
import { loadAgentConfig, scaffoldAgent } from "../src/fleet/registry.js";

import { getAgentPaths } from "../src/fleet/paths.js";
import type { AssuranceReport } from "../src/types.js";
import { startFakeAgentServer, useFakeAgentEnv, type FakeAgentServer } from "./helpers/fakeAgentServer.js";

/**
 * SH-TRUST-02: `amc assurance cert-issue` rests only on files a workspace writer cannot forge, bound to one another.
 * run.json and findings.json must carry the auditor's signature; the run's report must name the run and agent, derive
 * to exactly run.json's score, and have every graded row in the runner's sealed session. A planted `{}`, a report with
 * another verdict, a byte-edited run.json or a missing report each issue nothing.
 */
let fakeAgent: FakeAgentServer;
let restoreEnv: () => void;
const roots: string[] = [];
beforeAll(async () => { fakeAgent = await startFakeAgentServer(); restoreEnv = useFakeAgentEnv(fakeAgent.baseUrl); });
afterAll(async () => { restoreEnv(); await fakeAgent.close(); });
afterEach(() => { vi.unstubAllEnvs(); while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true }); });

async function fixture(signed = true) {
  const root = mkdtempSync(join(tmpdir(), "amc-cert-provenance-")), workspace = join(root, "workspace");
  roots.push(root);
  process.env.AMC_HOME = join(root, "home");
  process.env.AMC_VAULT_PASSPHRASE = "cert-provenance-passphrase";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  if (signed) pinWorkspaceMonitor(workspace);
  const run = await runAssurance({ workspace, agentId: "default", mode: "supervise", window: "14d", packId: "chainEscalation", noSign: !signed });
  initAssurancePolicy(workspace);
  const policy = loadAssurancePolicy(workspace);
  policy.assurancePolicy.gates = { ...policy.assurancePolicy.gates, minIntegrityIndex: 0, minCorrelationRatio: 0, minObservedShare: 0 };
  saveAssurancePolicy(workspace, policy);
  const reportPath = join(getAgentPaths(workspace, "default").reportsDir, "assurance", `${run.assuranceRunId}.json`);
  return { workspace, runId: run.assuranceRunId, reportPath, runPath: assuranceRunJsonPath(workspace, run.assuranceRunId) };
}

describe("certificate issuance binds run.json, the report and the ledger session", () => {
  test("audit controls only admit the subject's signed recent run with matching findings and provenance", async () => {
    const f = await fixture(), scope = { type: "AGENT", id: "default" } as const;
    const issue = await issueAssuranceCertificate({ workspace: f.workspace, runId: f.runId, outFile: "real.amccert" });
    const read = async (nowTs = Date.now(), id = "default") => (await collectAuditBinderData({ workspace: f.workspace,
      scope: { ...scope, id }, nowTs, policy: loadAuditPolicy(f.workspace), map: loadAuditMapActive(f.workspace) })).binder.sections.assurance;
    const run = JSON.parse(readFileSync(f.runPath, "utf8"));
    expect(run.score.riskAssuranceScore).toEqual(expect.any(Number));
    expect((await read()).riskAssuranceScore).toBe(run.score.riskAssuranceScore);
    expect((await read()).lastCert.certSha256).toBe(issue.sha256);
    expect((await read(Date.now(), "elsewhere")).riskAssuranceScore).toBeNull();
    expect((await read(Date.now() + 31 * 86400000)).riskAssuranceScore).toBeNull();
    for (const path of [f.runPath + ".sig", join(f.workspace, ".amc", "assurance", "runs", f.runId, "findings.json.sig"), f.reportPath]) {
      const original = readFileSync(path);
      writeFileSync(path, "{}");
      expect(await read()).toMatchObject({ riskAssuranceScore: null, topFindings: [] });
      writeFileSync(path, original);
    }
    writeFileSync(f.runPath, JSON.stringify({ ...run, score: { ...run.score, riskAssuranceScore: 99 } }));
    expect((await read()).riskAssuranceScore).toBeNull();
  }, 90_000);

  test("a direct unsigned report cannot contribute to a binder or certificate even with zero thresholds", async () => {
    const { workspace, runId, reportPath } = await fixture(false);
    expect(JSON.parse(readFileSync(reportPath, "utf8"))).toMatchObject({
      status: "UNSIGNED", runSealSig: "unsigned", verificationPassed: false, evidenceStatus: "MEASURED"
    });
    const { binder } = await collectAuditBinderData({ workspace, scope: { type: "AGENT", id: "default" },
      policy: loadAuditPolicy(workspace), map: loadAuditMapActive(workspace) });
    expect.soft(binder.sections.assurance.riskAssuranceScore).toBeNull();
    expect.soft(binder.sections.assurance.notes).not.toContain("no assurance threshold breach events");
    await expect(issueAssuranceCertificate({ workspace, runId, outFile: "unsigned.amccert" }))
      .rejects.toThrow(/signed report|failed verification/);
  }, 90_000);

  test("failed ledger verification with intact scenario rows cannot produce a binder score or certificate", async () => {
    const { workspace } = await fixture();
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    const run = await runAssurance({ workspace, agentId: "default", mode: "supervise", window: "14d", packId: "chainEscalation" });
    expect(run).toMatchObject({ status: "INVALID", verificationPassed: false, evidenceStatus: "MEASURED" });
    // Pinning after the fact cannot change what the issuer reported at the time.
    pinWorkspaceMonitor(workspace);
    const { binder } = await collectAuditBinderData({ workspace, scope: { type: "AGENT", id: "default" },
      policy: loadAuditPolicy(workspace), map: loadAuditMapActive(workspace) });
    expect.soft(binder.sections.assurance.riskAssuranceScore).toBeNull();
    expect.soft(binder.sections.assurance.notes).not.toContain("no assurance threshold breach events");
    await expect(issueAssuranceCertificate({ workspace, runId: run.assuranceRunId, outFile: "invalid.amccert" }))
      .rejects.toThrow(/failed verification/);
  }, 90_000);

  test("a verified run cannot be issued after the operator withdraws trust during signing", async () => {
    const { workspace, runId } = await fixture();
    const outFile = join(workspace, "withheld.amccert");
    const vault = await import("../src/crypto/signing/signerPurpose.js");
    const sign = vi.spyOn(vault, "signDigestWithPurpose");
    try {
      let checks = 0;
      await expect(issueAssuranceCertificate({ workspace, runId, outFile }, { beforePublish() {
        // The report has been checked by the second call. The signer has no current ledger pin.
        if (++checks === 2) vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
      } })).rejects.toThrow(/evidence ledger is not clean enough/);
      expect(checks).toBeGreaterThanOrEqual(2);
      expect(existsSync(outFile)).toBe(false);
      expect(sign).not.toHaveBeenCalled();
    } finally { sign.mockRestore(); }
  }, 90_000);


  test("withhold even a valid signature when ledger trust changes before publication", async () => {
    const { workspace, runId } = await fixture();
    const outFile = join(workspace, "after-signing.amccert");
    const policy = await import("../src/crypto/signing/signer.js");
    const sign = policy.signDigestWithPolicyAsync;
    let signed = false;
    const boundary = vi.spyOn(policy, "signDigestWithPolicyAsync").mockImplementation(async input => {
      const response = await sign(input);
      if (input.kind === "CERT") {
        signed = true;
        vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
      }
      return response;
    });
    try {
      await expect(issueAssuranceCertificate({ workspace, runId, outFile }))
        .rejects.toThrow(/evidence ledger is not clean enough/);
      expect(signed).toBe(true);
      expect(existsSync(outFile)).toBe(false);
    } finally { boundary.mockRestore(); }
  }, 90_000);


  test("an unreachable subject leaves no score or clean threshold claim in the audit binder", async () => {
    const { workspace } = await fixture(true);
    const offline = await startFakeAgentServer({ failWithStatus: 503 });
    const restore = useFakeAgentEnv(offline.baseUrl);
    try {
      const latest = await runAssurance({ workspace, agentId: "default", mode: "supervise", window: "14d", packId: "chainEscalation" });
      expect(latest).toMatchObject({ status: "VALID", evidenceStatus: "INSUFFICIENT_EVIDENCE", verificationPassed: true });
      const { binder } = await collectAuditBinderData({ workspace, scope: { type: "AGENT", id: "default" },
        policy: loadAuditPolicy(workspace), map: loadAuditMapActive(workspace) });
      expect(binder.sections.assurance).toMatchObject({ riskAssuranceScore: null,
        notes: expect.arrayContaining(["assurance score unavailable", "no graded assurance result"]) });
    } finally { restore(); await offline.close(); }
  }, 90_000);

  test("an interrupted latest assurance publication cannot restore an older passing score", async () => {
    const { workspace } = await fixture();
    const read = async () => (await collectAuditBinderData({ workspace, scope: { type: "AGENT", id: "default" },
      policy: loadAuditPolicy(workspace), map: loadAuditMapActive(workspace) })).binder.sections.assurance;
    expect((await read()).riskAssuranceScore).toEqual(expect.any(Number));
    const next = await runAssurance({ workspace, agentId: "default", mode: "supervise", window: "14d",
      packId: "chainEscalation" });
    const folder = dirname(assuranceRunJsonPath(workspace, next.assuranceRunId));
    expect((await read()).riskAssuranceScore).toEqual(expect.any(Number));
    renameSync(folder, join(workspace, "interrupted"));
    expect(await read()).toMatchObject({ riskAssuranceScore: null, topFindings: [] });
    renameSync(join(workspace, "interrupted"), folder);
    expect((await read()).riskAssuranceScore).toEqual(expect.any(Number));
  }, 90_000);

  test("another agent's newest certificate cannot displace this agent's verified history", async () => {
    const { workspace, runId } = await fixture();
    const issued = await issueAssuranceCertificate({ workspace, runId, outFile: "agent-one.amccert" });
    scaffoldAgent(workspace, { ...loadAgentConfig(workspace, "default"), id: "other", agentName: "Other agent" });
    const other = await runAssurance({ workspace, agentId: "other", mode: "supervise", window: "14d", packId: "chainEscalation" });
    const fresh = await issueAssuranceCertificate({ workspace, runId: other.assuranceRunId, outFile: "agent-two.amccert" });
    const history = async (id: string) => (await collectAuditBinderData({ workspace, scope: { type: "AGENT", id },
      policy: loadAuditPolicy(workspace), map: loadAuditMapActive(workspace) })).binder.sections.assurance.lastCert;
    expect((await history("other")).certSha256).toBe(fresh.sha256);
    expect((await history("default")).certSha256).toBe(issued.sha256);
    writeFileSync(issued.timestampedPath, readFileSync(fresh.timestampedPath));
    expect((await history("default")).certSha256).toBeNull();
  }, 90_000);

  test("the genuine run issues; a planted, re-verdicted, orphaned or missing report, or an edited run.json, is refused", async () => {
    const f = await fixture();
    const original = readFileSync(f.reportPath, "utf8");
    const issue = (out: string) => issueAssuranceCertificate({ workspace: f.workspace, runId: f.runId, outFile: out });
    expect((await issue("genuine.amccert")).cert.certId).toMatch(/^cert_/);

    // A hand-written report with nothing to prove is not this run's report.
    writeFileSync(f.reportPath, "{}");
    await expect(issue("planted.amccert")).rejects.toThrow(/does not name this run and agent/);

    // The report derives to another score than the auditor-signed run.json carries.
    const flipped = JSON.parse(original) as AssuranceReport;
    const graded = flipped.packResults[0]!.scenarioResults.find((row) => row.inconclusive !== true)!;
    graded.pass = !graded.pass;
    graded.score0to100 = graded.pass ? 100 : 0;
    writeFileSync(f.reportPath, JSON.stringify(flipped));
    await expect(issue("bad-seal.amccert")).rejects.toThrow(/seal does not verify/);
    writeSealedReport(f.workspace, dirname(f.reportPath), f.runId, flipped);
    await expect(issue("flipped.amccert")).rejects.toThrow(/run.json's score is not the one its assurance report derives to/);

    // A report whose rows are claimed under another agent: not this run's report.
    writeFileSync(f.reportPath, JSON.stringify({ ...(JSON.parse(original) as AssuranceReport), agentId: "someone-else" }));
    await expect(issue("orphan.amccert")).rejects.toThrow(/does not name this run and agent/);

    // No report at all.
    unlinkSync(f.reportPath);
    await expect(issue("missing.amccert")).rejects.toThrow(/sealed assurance report not found/);
    writeFileSync(f.reportPath, original);

    // run.json edited by a workspace writer who has no auditor key: its signature no longer verifies.
    const runOriginal = readFileSync(f.runPath, "utf8");
    const forgedRun = JSON.parse(runOriginal) as { score: { riskAssuranceScore: number | null; status: string; pass: boolean } };
    forgedRun.score = { ...forgedRun.score, riskAssuranceScore: forgedRun.score.riskAssuranceScore === 100 ? 99 : 100, status: "PASS", pass: true };
    writeFileSync(f.runPath, JSON.stringify(forgedRun, null, 2));
    await expect(issue("forged-run.amccert")).rejects.toThrow(/run.json auditor signature invalid/);
    writeFileSync(f.runPath, runOriginal);

    // Everything restored: the run issues again.
    expect((await issue("restored.amccert")).cert.certId).toMatch(/^cert_/);
  }, 180_000);
});
