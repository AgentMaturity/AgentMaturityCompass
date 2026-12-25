import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { createPassportArtifact } from "../src/passport/passportArtifact.js";
import { verifyPassportArtifactFile } from "../src/passport/passportVerifier.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { generateStandardSchemas, validateWithStandard, verifyStandardSchemas } from "../src/standard/standardGenerator.js";
import { stableStandardSchemaSnapshot } from "../src/standard/standardTests.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { passportPolicySigPath, savePassportPolicy } from "../src/passport/passportStore.js";
import { scanPassportForPii } from "../src/passport/passportRedaction.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";
import { getAgentPaths } from "../src/fleet/paths.js";

const roots: string[] = [];
const previousVaultPassphrase = process.env.AMC_VAULT_PASSPHRASE;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-passport-standard-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "passport-standard-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  savePassportPolicy(dir, defaultPassportPolicy());
  return dir;
}

function writeDiagnosticRun(params: {
  workspace: string;
  runId: string;
  ts: number;
  integrity: number;
  correlation: number | null;
  observed: number;
  attested: number;
  selfReported: number;
}): void {
  // Sealed and ledger-anchored: only a trusted run is signed into a passport; any other run leaves its signals unmeasured.
  const run = {
    agentId: "default",
    runId: params.runId,
    ts: params.ts,
    windowStartTs: params.ts - 86_400_000,
    windowEndTs: params.ts,
    status: "VALID" as const,
    trustLabel: "HIGH TRUST",
    integrityIndex: params.integrity,
    correlationRatio: params.correlation,
    evidenceTrustCoverage: {
      observed: params.observed,
      attested: params.attested,
      selfReported: params.selfReported
    },
    layerScores: [
      { layerName: "Strategic Agent Operations", avgFinalLevel: 2.2 },
      { layerName: "Leadership & Autonomy", avgFinalLevel: 2.1 },
      { layerName: "Culture & Alignment", avgFinalLevel: 2.0 },
      { layerName: "Resilience", avgFinalLevel: 1.9 },
      { layerName: "Skills", avgFinalLevel: 2.3 }
    ],
    questionScores: questionBank.map((question) => ({
      questionId: question.id,
      finalLevel: 2,
      evidenceEventIds: ["ev_fixture"]
    })),
    verificationPassed: true, trustBoundaryViolated: false, trustBoundaryMessage: null, targetProfileId: "default",
    inflationAttempts: [], unsupportedClaimCount: 0, contradictionCount: 0, invalidReceiptsCount: 0, correlationWarnings: [],
    evidenceCoverage: 0.9, targetDiff: [], prioritizedUpgradeActions: [], evidenceToCollectNext: []
  };
  writeAnchoredRun(params.workspace, getAgentPaths(params.workspace, "default").runsDir, run);
}

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") {
    throw new Error("failed to allocate port");
  }
  return address.port;
}

async function httpText(url: string, init?: RequestInit): Promise<{ status: number; body: string }> {
  const response = await fetch(url, init);
  return {
    status: response.status,
    body: await response.text()
  };
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  process.env.AMC_VAULT_PASSPHRASE = previousVaultPassphrase;
});

describe("agent passport + open standard", () => {
  test("passport artifact creates, verifies offline, and tamper fails verification", () => {
    const ws = workspace();
    const created = createPassportArtifact({
      workspace: ws,
      scopeType: "AGENT",
      scopeId: "default",
      outFile: ".amc/passport/exports/agent/default/latest.amcpass"
    });

    const verified = verifyPassportArtifactFile({
      workspace: ws,
      file: created.outFile,
      trust: workspaceKeyTrust(ws)
    });
    expect(verified.ok, JSON.stringify(verified.errors)).toBe(true);

    const tamperedFile = join(ws, ".amc", "passport", "exports", "agent", "default", "tampered.amcpass");
    const bytes = Buffer.from(readFileSync(created.outFile));
    bytes[Math.max(0, bytes.length - 10)] = bytes[Math.max(0, bytes.length - 10)] ^ 0xff;
    writeFileSync(tamperedFile, bytes);
    const tampered = verifyPassportArtifactFile({
      workspace: ws,
      file: tamperedFile,
      trust: workspaceKeyTrust(ws)
    });
    expect(tampered.ok).toBe(false);
  });

  test("gate behavior stays informational with deterministic reasons when integrity is low", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      runId: "run_low_integrity",
      ts: Date.UTC(2026, 0, 20, 12, 0, 0),
      integrity: 0.42,
      correlation: 0.44,
      observed: 0.95,
      attested: 0.03,
      selfReported: 0.02
    });
    const created = createPassportArtifact({
      workspace: ws,
      scopeType: "AGENT",
      scopeId: "default",
      outFile: ".amc/passport/exports/agent/default/low-integrity.amcpass"
    });
    expect(created.passport.status.label).toBe("INFORMATIONAL");
    expect(created.passport.status.reasons).toContain("GATE_FAIL_LOW_INTEGRITY");
    expect(created.passport.status.reasons).toContain("GATE_FAIL_LOW_CORRELATION");
    expect(created.passport.status.reasons).toContain("MISSING_ASSURANCE_CERT_PASS");
  });

  test("with no trusted run, the trust signals read not measured (null), never 0", () => {
    const ws = workspace();
    const created = createPassportArtifact({ workspace: ws, scopeType: "AGENT", scopeId: "default",
      outFile: ".amc/passport/exports/agent/default/no-run.amcpass" });
    expect(created.passport.trust.integrityIndex).toBeNull();
    expect(created.passport.trust.correlationRatio).toBeNull();
    expect(created.passport.trust.evidenceCoverage).toBeNull();
    expect(created.passport.status.reasons).toEqual(expect.arrayContaining(["GATE_FAIL_INTEGRITY_NOT_MEASURED",
      "GATE_FAIL_CORRELATION_NOT_MEASURED", "MISSING_DIAGNOSTIC_REPORT"]));
    expect(created.passport.status.reasons).not.toContain("GATE_FAIL_LOW_INTEGRITY");
  });

  test("a trusted run that measured no correlation reads null with a not-measured reason, not a low 0", () => {
    const ws = workspace();
    writeDiagnosticRun({ workspace: ws, runId: "run_no_receipts", ts: Date.UTC(2026, 0, 20, 12, 0, 0), integrity: 0.95,
      correlation: null, observed: 0.95, attested: 0.03, selfReported: 0.02 });
    const created = createPassportArtifact({ workspace: ws, scopeType: "AGENT", scopeId: "default",
      outFile: ".amc/passport/exports/agent/default/no-correlation.amcpass" });
    expect(created.passport.trust.integrityIndex).toBe(0.95);
    expect(created.passport.trust.correlationRatio).toBeNull();
    expect(created.passport.status.reasons).toContain("GATE_FAIL_CORRELATION_NOT_MEASURED");
    expect(created.passport.status.reasons).not.toContain("GATE_FAIL_LOW_CORRELATION");
  });

  test("pii scanner accepts AMC's explainability sentences but still refuses an email inside one", () => {
    const passport = (repairHint: string) => ({ v: 1, passportId: "pass_fixture", generatedTs: 1, maturity: {
      questionExplainabilitySummary: { rows: [{ questionId: "AMC-1.1", repairHint,
        rejectedEvidenceReasons: [{ evidenceId: "ev-1", reason: "The evidence row was rejected because its signature did not verify." }] }] } } });
    expect(scanPassportForPii(passport("Record signed runtime evidence for this question, then rerun the diagnostic.") as never).status).toBe("PASS");
    const leaked = scanPassportForPii(passport("Ask owner@example.com to record signed runtime evidence, then rerun the diagnostic.") as never);
    expect(leaked.status).toBe("FAIL"); expect(leaked.findings.map((row) => row.type)).toEqual(["EMAIL"]);
    // Elsewhere a long sentence is still free text.
    expect(scanPassportForPii({ v: 1, passportId: "pass_fixture", generatedTs: 1, notes: "A long operator sentence that is not one of AMC's own explainability fields." } as never)
      .findings.map((row) => row.type)).toEqual(["FREE_TEXT"]);
  });

  test("pii scanner fails on email-like fields (fail-closed behavior trigger)", () => {
    const pii = scanPassportForPii({
      v: 1,
      passportId: "pass_fixture",
      generatedTs: 1,
      suspicious: "owner@example.com"
    } as never);
    expect(pii.status).toBe("FAIL");
    expect(pii.findings.some((row) => row.type === "EMAIL")).toBe(true);
  });

  test("lease auth can fetch badge only and is denied for create/export/verify operations", async () => {
    const ws = workspace();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port: await pickPort(),
      token: "passport-admin-token"
    });
    const lease = issueLeaseForCli({
      workspace: ws,
      agentId: "default",
      ttl: "30m",
      scopes: "gateway:llm,toolhub:intent,toolhub:execute",
      routes: "/openai",
      models: "*",
      rpm: 60,
      tpm: 60000
    }).token;
    try {
      const badge = await httpText(`${server.url}/passport/badge`, {
        headers: {
          "x-amc-agent-id": "default",
          "x-amc-lease": lease
        }
      });
      expect(badge.status).toBe(200);
      expect(badge.body).toContain("AMC ");

      const deniedCreate = await httpText(`${server.url}/passport/create`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-amc-agent-id": "default",
          "x-amc-lease": lease
        },
        body: JSON.stringify({
          scopeType: "AGENT",
          scopeId: "default"
        })
      });
      expect([401, 403]).toContain(deniedCreate.status);

      const deniedExport = await httpText(`${server.url}/passport/export`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-amc-agent-id": "default",
          "x-amc-lease": lease
        },
        body: JSON.stringify({
          scopeType: "AGENT",
          scopeId: "default",
          outFile: ".amc/passport/exports/agent/default/lease-denied.amcpass"
        })
      });
      expect([401, 403]).toContain(deniedExport.status);

      const deniedVerify = await httpText(`${server.url}/passport/verify`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-amc-agent-id": "default",
          "x-amc-lease": lease
        },
        body: JSON.stringify({
          file: ".amc/passport/exports/agent/default/latest.amcpass"
        })
      });
      expect([401, 403]).toContain(deniedVerify.status);
    } finally {
      await server.close();
    }
  }, 120_000);

  test("tampered passport policy signature fails closed for passport APIs", async () => {
    const ws = workspace();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port: await pickPort(),
      token: "passport-admin-token"
    });
    try {
      writeFileSync(passportPolicySigPath(ws), "tampered\n");
      const res = await httpText(`${server.url}/passport/policy`, {
        headers: {
          "x-amc-admin-token": "passport-admin-token"
        }
      });
      expect(res.status).toBe(503);
      expect(res.body).toContain("PASSPORT_ENDPOINTS_UNAVAILABLE");
    } finally {
      await server.close();
    }
  });

  test("standard schemas generate deterministically, verify signatures, and validate passport JSON", () => {
    const ws = workspace();
    generateStandardSchemas(ws);
    const snapshotOne = stableStandardSchemaSnapshot(ws);
    generateStandardSchemas(ws);
    const snapshotTwo = stableStandardSchemaSnapshot(ws);
    expect(snapshotTwo).toBe(snapshotOne);

    const verify = verifyStandardSchemas(ws);
    expect(verify.ok, verify.errors.join("; ")).toBe(true);

    const passport = createPassportArtifact({
      workspace: ws,
      scopeType: "AGENT",
      scopeId: "default",
      outFile: ".amc/passport/exports/agent/default/standard-validate.amcpass"
    });
    const validate = validateWithStandard({
      workspace: ws,
      schemaId: "amcpass",
      file: passport.outFile
    });
    expect(validate.ok, validate.errors.join("; ")).toBe(true);
  });

  test("passport and standard console pages serve without CDN refs or secret patterns", async () => {
    const ws = workspace();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port: await pickPort(),
      token: "passport-admin-token"
    });
    try {
      for (const page of ["/console/passport.html", "/console/standard.html"]) {
        const res = await httpText(`${server.url}${page}`);
        expect(res.status).toBe(200);
        expect(res.body).not.toMatch(/https?:\/\/cdn|unpkg|jsdelivr/i);
        expect(res.body).not.toMatch(/BEGIN PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{8,}|lease_[A-Za-z0-9_-]{8,}/i);
      }
    } finally {
      await server.close();
    }
  });
});
