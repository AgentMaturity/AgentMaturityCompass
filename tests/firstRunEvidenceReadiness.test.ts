import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { evaluateDiagnosticEvidenceReadiness } from "../src/diagnostic/evidenceReadiness.js";

const workspaces: string[] = [];

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-first-run-readiness-"));
  workspaces.push(dir);
  return dir;
}

function readinessInput(overrides: Record<string, unknown> = {}) {
  return {
    status: "VALID" as const,
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: 0.9,
    trustLabel: "HIGH TRUST" as const,
    evidenceCoverage: 0.8,
    evidenceTrustCoverage: { observed: 0.8, attested: 0.2, selfReported: 0 },
    ...overrides
  };
}

afterEach(() => {
  while (workspaces.length > 0) {
    const dir = workspaces.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("diagnostic evidence readiness", () => {
  test("separates artifact integrity from claim readiness", () => {
    const empty = evaluateDiagnosticEvidenceReadiness(readinessInput({
      integrityIndex: 0,
      trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS",
      evidenceCoverage: 0,
      evidenceTrustCoverage: { observed: 0, attested: 0, selfReported: 0 }
    }));
    expect(empty.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(empty.claimEligible).toBe(false);
    expect(empty.reasonCodes).toContain("NO_ACCEPTED_EVIDENCE");
    expect(empty.claimBoundary).toContain("A signature shows the record is unchanged, not that there is enough evidence");

    const limited = evaluateDiagnosticEvidenceReadiness(readinessInput({
      integrityIndex: 0.52,
      trustLabel: "LOW TRUST",
      evidenceCoverage: 0.52
    }));
    expect(limited.status).toBe("LIMITED");
    expect(limited.claimEligible).toBe(false);

    const ready = evaluateDiagnosticEvidenceReadiness(readinessInput());
    expect(ready.status).toBe("READY");
    expect(ready.claimEligible).toBe(true);

    const unsigned = evaluateDiagnosticEvidenceReadiness(readinessInput({
      status: "UNSIGNED",
      verificationPassed: false
    }));
    expect(unsigned.status).toBe("UNVERIFIED");
    expect(unsigned.claimEligible).toBe(false);
    expect(unsigned.reasonCodes).toContain("ARTIFACT_UNSIGNED");

    const malformed = evaluateDiagnosticEvidenceReadiness(readinessInput({ integrityIndex: Number.NaN }));
    expect(malformed.status).toBe("UNVERIFIED");
    expect(malformed.reasonCodes).toContain("MISSING_EVIDENCE_METADATA");
  });

  test("bare amc fails closed on claim readiness in a clean workspace", () => {
    const dir = workspace();
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
    delete env.AMC_VAULT_PASSPHRASE;
    delete env.AMC_VAULT_PASSPHRASE_FILE;
    delete env.AMC_NO_SIGN;

    const result = spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), "--yes", "--json"], { // --yes: without a terminal, bare amc sets up a new folder only when told to
      cwd: dir,
      env,
      encoding: "utf8",
      timeout: 120_000
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const output = JSON.parse(result.stdout) as {
      status: string;
      artifactStatus: string;
      evidenceStatus: string;
      artifactVerificationPassed: boolean;
      claimEligible: boolean;
      signed: boolean;
      firstResultSla: { met: boolean };
      reportJsonPath: string;
      reportMarkdownPath: string;
      lifecycleArtifactPath: string;
      publicLogAnchor: { status: string; reason?: string; detail: string };
    };
    // A fresh workspace's monitor key is not pinned (nothing pins it automatically): not verified, and no evidence yet, never a score.
    expect(output.status).toBe("INVALID");
    expect(output.artifactStatus).toBe("INVALID");
    expect(output.evidenceStatus).toBe("INSUFFICIENT_EVIDENCE");
    expect(output.artifactVerificationPassed).toBe(false);
    expect(output.claimEligible).toBe(false);
    expect(output.signed).toBe(true);
    expect(output.firstResultSla.met).toBe(true);
    // T-107: the display envelope (never the signed report) says whether a public log anchor exists.
    expect(output.publicLogAnchor).toMatchObject({ status: "unanchored", reason: "not-configured" });

    const report = JSON.parse(readFileSync(output.reportJsonPath, "utf8")) as {
      status: string;
      evidenceReadiness?: { status: string; claimEligible: boolean; nextStep?: string };
    };
    expect(report.status).toBe("INVALID");
    expect(report.evidenceReadiness).toMatchObject({
      status: "INSUFFICIENT_EVIDENCE",
      label: "No accepted evidence; monitor key not pinned",
      claimEligible: false
    });
    // Both routes to pin are named: at a terminal, and unattended.
    expect((report.evidenceReadiness as { nextStep?: string }).nextStep).toContain("amc trust pin-monitor");
    expect((report.evidenceReadiness as { nextStep?: string }).nextStep).toContain("unattended (CI), set AMC_EXPECTED_MONITOR_FINGERPRINT");

    const lifecycle = JSON.parse(readFileSync(output.lifecycleArtifactPath, "utf8")) as {
      surfaces: { Score: { status: string; summary: string } };
      evidence: { diagnosticReport: { artifactStatus: string; evidenceStatus: string; claimEligible: boolean } };
    };
    expect(lifecycle.surfaces.Score.status).toBe("partial");
    expect(lifecycle.surfaces.Score.summary).toContain("not claim-ready");
    expect(lifecycle.evidence.diagnosticReport).toMatchObject({
      artifactStatus: "INVALID",
      evidenceStatus: "INSUFFICIENT_EVIDENCE",
      claimEligible: false
    });

    const markdown = readFileSync(output.reportMarkdownPath, "utf8");
    expect(markdown).toContain("Artifact Status: **INVALID**");
    expect(markdown).toContain("Evidence Readiness: **INSUFFICIENT_EVIDENCE**");
    expect(markdown).toContain("Claim Eligible: **NO**");
    expect(markdown).toContain("- Public log anchor, checked by this workspace when this report was written (run amc verify all for the state now): none (unanchored): no public log is configured");
    expect(markdown).toContain("No accepted evidence supports a score, and no operator has pinned this workspace's monitor key, so nothing here is verified.");

    const htmlPath = join(dir, "first-report.html");
    const htmlResult = spawnSync(process.execPath, [
      resolve(process.cwd(), "dist/cli.js"),
      "report",
      "latest",
      "--html",
      htmlPath
    ], {
      cwd: dir,
      env,
      encoding: "utf8",
      timeout: 120_000
    });
    expect(htmlResult.status, `${htmlResult.stdout}\n${htmlResult.stderr}`).toBe(0);
    const html = readFileSync(htmlPath, "utf8");
    expect(html).toContain('amc<span class="cursor">_</span> / report');
    expect(html).toContain("Evidence Readiness:</strong> INSUFFICIENT_EVIDENCE");
    expect(html).toContain("Claim Eligible:</strong> NO");
    expect(html).toContain("No level yet");
    expect(html).not.toContain("% weighted");

    const onboarding = JSON.parse(readFileSync(join(dir, ".amc", "onboarding", "state.json"), "utf8")) as {
      status: string;
      refs: { runId: string | null };
    };
    expect(onboarding.status).toBe("complete");
    expect(onboarding.refs.runId).toBeTruthy();
  });

  test("the full-score summary says whether a public log anchor exists", () => {
    const dir = workspace();
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
    delete env.AMC_VAULT_PASSPHRASE;
    delete env.AMC_VAULT_PASSPHRASE_FILE;
    delete env.AMC_NO_SIGN;
    const result = spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), "--yes"], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("Not enough evidence to score this agent yet.");
    expect(result.stdout).toContain("  Public log anchor: none (unanchored): no public log is configured");
  });
});

test("amc without a terminal says no level yet and prints no zero grade for an empty folder", () => {
  const dir = workspace();
  const env = { ...process.env, HOME: dir, AMC_HOME: join(dir, "home"), AMC_WORKSPACE: dir,
    NO_COLOR: "1", AMC_VAULT_PASSPHRASE: "first-run-words", AMC_VAULT_PASSPHRASE_FILE: "" };
  const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "--yes"], {
    cwd: dir, env, input: "", encoding: "utf8", timeout: 120_000
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Overall: No level yet");
  expect(result.stdout).not.toMatch(/^\s*(?:Overall: |[^\n]+\s{2,})L0(?:\.0+)?\b|\(0\/100\)/m);
}, 120_000);
