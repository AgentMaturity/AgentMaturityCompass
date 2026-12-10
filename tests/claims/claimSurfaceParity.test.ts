/**
 * G26: CLI, MCP, API and Studio answer the same claim for the same stored run and the same pack answers.
 * EXPECTED records the answers each surface gave on main 380e4bcdc; DIFFERENCES lists the intended changes.
 */
import type { ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { API_RESULT_ROUTES, matchResultRoute, resultEnvelope } from "../../src/api/resultRouteRegistry.js";
import { claimFields, type ClaimFields } from "../../src/claims/eligibility/render.js";
import { runClaimEnvelope } from "../../src/cli/claimOutput.js";
import { packSelfAssessmentEnvelope } from "../../src/domains/packSelfAssessment.js";
import { getPackById, INDUSTRY_PACKS, scoreIndustryPack } from "../../src/domains/industryPacks.js";
import { industryPackClaim } from "../../src/claims/claimEligibilityService.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { agentRunClaim } from "../../src/mcp/mcpClaimOutput.js";
import { getPublicMethodologyManifest } from "../../src/methodology/publicMethodology.js";
import { bindStudioResultRoute, studioStoredRunReport, withClaimBody } from "../../src/studio/studioClaimOutput.js";
import type { DiagnosticReport } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const roots: string[] = [];
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "g26-claim-surface-parity-passphrase");
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
});
afterEach(() => {
  try { for (const ws of roots.splice(0)) { lockVault(ws); rmSync(ws, { recursive: true, force: true }); } }
  finally { vi.unstubAllEnvs(); }
});

function workspaceFixture(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-g26-parity-"));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

type Fixture = "current-sealed" | "current-unsealed" | "current-tampered" | "legacy-sealed" | "legacy-unsealed";
const FIXTURES: readonly Fixture[] = ["current-sealed", "current-unsealed", "current-tampered", "legacy-sealed", "legacy-unsealed"];

function storeRun(workspace: string, fixture: Fixture): DiagnosticReport {
  const now = Date.now();
  const version = fixture.startsWith("legacy") ? "1.1.1" : "1.2.0";
  const report: DiagnosticReport = {
    agentId: "default", runId: `g26-${fixture}`, ts: now, windowStartTs: now - 60_000, windowEndTs: now,
    status: "VALID", verificationPassed: true, trustBoundaryViolated: false, trustBoundaryMessage: null,
    integrityIndex: 0.92, trustLabel: "HIGH TRUST", targetProfileId: null,
    layerScores: [{ layerName: "Resilience", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 }],
    questionScores: [], inflationAttempts: [], unsupportedClaimCount: 0, contradictionCount: 0,
    correlationRatio: 1, invalidReceiptsCount: 0, correlationWarnings: [], evidenceCoverage: 1,
    evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
    targetDiff: [], prioritizedUpgradeActions: [], evidenceToCollectNext: [],
    methodology: { ...getPublicMethodologyManifest(), amcVersion: version },
    runSealSig: "", reportJsonSha256: ""
  };
  if (!fixture.endsWith("unsealed")) {
    report.reportJsonSha256 = sha256Hex(canonicalize(report));
    const ledger = openLedger(workspace);
    try { report.runSealSig = ledger.signRunHash(report.reportJsonSha256); } finally { ledger.close(); }
  }
  if (fixture === "current-tampered") report.integrityIndex = 0.95;
  const dir = getAgentPaths(workspace, report.agentId).runsDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${report.runId}.json`), JSON.stringify(report), "utf8");
  return JSON.parse(readFileSync(join(dir, `${report.runId}.json`), "utf8")) as DiagnosticReport;
}

const fakeRes = (): ServerResponse => ({}) as ServerResponse;

/** The claim each surface attaches to one stored run. */
function surfaceClaims(workspace: string, report: DiagnosticReport): Record<"cli" | "mcp" | "api" | "studio", ClaimFields> {
  const apiRoute = matchResultRoute(API_RESULT_ROUTES, "GET", `/api/v1/score/run/${report.runId}`);
  expect(apiRoute?.source).toBe("diagnostic_report");
  const res = fakeRes();
  bindStudioResultRoute(res, "GET", `/runs/${report.runId}/report`, workspace);
  const studio = studioStoredRunReport(res, workspace, report.runId, { isAdmin: true, agentId: null });
  const body = withClaimBody(res, studio.status, studio.body) as ClaimFields;
  return {
    cli: claimFields(runClaimEnvelope(report, workspace)),
    mcp: claimFields(agentRunClaim(workspace, report.agentId, report.runId)),
    api: claimFields(resultEnvelope(apiRoute!, report, workspace)),
    studio: { claimKind: body.claimKind, statusDimensions: body.statusDimensions, claimLabel: body.claimLabel }
  };
}

const shape = (fields: ClaimFields) => ({ claimKind: fields.claimKind, ...fields.statusDimensions, claimLabel: fields.claimLabel });

/** The CLI's answer on main 380e4bcdc (MCP and Studio gave the same; see DIFFERENCES for the API). */
const EXPECTED: Record<Fixture, ReturnType<typeof shape>> = {
  "current-sealed": {
    "claimKind": "observed",
    "applicability": {
      "state": "applicable"
    },
    "evidence": "sufficient",
    "result": "pass",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Observed · Result: pass · Evidence: sufficient · Enforcement: none · Review: pending · Applicability: applicable"
  },
  "current-unsealed": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "applicable"
    },
    "evidence": "untrusted",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Self-reported · Result: not evaluated (the signature does not verify) · Evidence: untrusted · Enforcement: none · Review: pending · Applicability: applicable"
  },
  "current-tampered": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "applicable"
    },
    "evidence": "untrusted",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Self-reported · Result: not evaluated (the signature does not verify) · Evidence: untrusted · Enforcement: none · Review: pending · Applicability: applicable"
  },
  "legacy-sealed": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "applicable"
    },
    "evidence": "incomplete",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Legacy (1.x), self-reported (notice AMC-LEGACY-2026-001 v1) · Result: not evaluated · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable"
  },
  "legacy-unsealed": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "applicable"
    },
    "evidence": "incomplete",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Legacy (1.x), self-reported (notice AMC-LEGACY-2026-001 v1) · Result: not evaluated · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: applicable"
  }
};

/**
 * Intended differences from main: the API labelled an unsealed, tampered or unsealed legacy run as an unbound result
 * (evidence incomplete, no legacy notice) while the CLI, MCP and Studio gave the stored-run claim. All four now give
 * the stored-run claim; the claim kind (self_reported) and result (not_evaluated) are unchanged on every surface.
 */
const DIFFERENCES: Partial<Record<Fixture, string[]>> = {
  "current-unsealed": ["api"], "current-tampered": ["api"], "legacy-unsealed": ["api"]
};

const PACK_EXPECTED = {
  "18": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "unresolved",
      "reason": "no applicability decision recorded"
    },
    "evidence": "incomplete",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Self-reported · Result: not evaluated (self-reported answers or records cannot satisfy a regulated control) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: unresolved"
  },
  "17": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "unresolved",
      "reason": "no applicability decision recorded"
    },
    "evidence": "incomplete",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Self-reported · Result: not evaluated (no applicability decision is recorded) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: unresolved"
  },
  "0": {
    "claimKind": "self_reported",
    "applicability": {
      "state": "unresolved",
      "reason": "no applicability decision recorded"
    },
    "evidence": "incomplete",
    "result": "not_evaluated",
    "enforcement": {
      "state": "none"
    },
    "review": "pending",
    "claimLabel": "Claim: Self-reported · Result: not evaluated (no applicability decision is recorded) · Evidence: incomplete · Enforcement: none · Review: pending · Applicability: unresolved"
  }
};


describe("claim surface parity (G26)", () => {
  test.each(FIXTURES)("a %s stored run", (fixture) => {
    const workspace = workspaceFixture();
    const claims = surfaceClaims(workspace, storeRun(workspace, fixture));
    for (const [surface, fields] of Object.entries(claims)) expect(shape(fields), surface).toEqual(EXPECTED[fixture]);
    expect(Object.keys(DIFFERENCES).every((name) => FIXTURES.includes(name as Fixture))).toBe(true);
  });

  test("every surface takes stored-run and pack claims from the one service", () => {
    const surfaces = ["src/cli/claimOutput.ts", "src/cli-domain-product-commands.ts", "src/mcp/mcpClaimOutput.ts",
      "src/mcp/amcMcpServer.ts", "src/mcp/industryPackTools.ts", "src/api/resultRouteRegistry.ts",
      "src/studio/studioClaimOutput.ts", "src/studio/studioServer.ts"];
    for (const file of surfaces) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/packSelfAssessmentEnvelope\(|sealVerified: sealedRunReportVerifies/);
      expect(/scoreIndustryPack\(/.test(source), file).toBe(false);
    }
  });

  test("pack answers", () => {
    const pack = getPackById(Object.keys(INDUSTRY_PACKS).sort()[0]!)!;
    expect(pack).toBeTruthy();
    const all = Object.fromEntries(pack.questions.map((q) => [q.id, 4]));
    const partial = Object.fromEntries(pack.questions.slice(1).map((q) => [q.id, 4]));
    for (const responses of [all, partial, {}]) {
      const { result, claim } = industryPackClaim(pack, responses, 0);
      expect(result).toEqual(scoreIndustryPack(pack.id, responses));
      expect(claim).toEqual(packSelfAssessmentEnvelope(pack, responses, 0));
      const count = String(Object.keys(responses).length) as keyof typeof PACK_EXPECTED;
      expect(shape(claimFields(claim))).toEqual(PACK_EXPECTED[count]);
    }
  });
});
