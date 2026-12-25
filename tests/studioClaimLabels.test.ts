import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage, request as httpRequest, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { envelopeForStoredRun } from "../src/claims/eligibility/adapters/results.js";
import { claimFields } from "../src/claims/eligibility/render.js";
import { claimKindSchema, statusDimensionsSchema } from "../src/claims/eligibility/index.js";
import { getPublicKeyHistory } from "../src/crypto/keys.js";
import { evaluateDiagnosticEvidenceReadiness } from "../src/diagnostic/evidenceReadiness.js";
import { sealedRunReportVerifies } from "../src/diagnostic/reportSeal.js";
import { getIndustryPackEntitlement, INDUSTRY_PACKS_FREE_MESSAGE } from "../src/domains/industryPackEntitlement.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { openLedger } from "../src/ledger/ledger.js";
import { getPublicMethodologyManifest } from "../src/methodology/publicMethodology.js";
import { bindStudioResultRoute, ENTITLEMENT_NOTE, studioStoredRunReport, withClaimBody } from "../src/studio/studioClaimOutput.js";
import { studioInputError } from "../src/studio/studioInputErrors.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueAgentToken } from "../src/studio/studioState.js";
import type { DiagnosticReport } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { testIndustryPackLicence, type TestIndustryPackLicence } from "./helpers/industryPackLicence.js";

const ADMIN = "p0-23-owned-studio-claim-admin";
const roots: string[] = [];
const licences: TestIndustryPackLicence[] = [];
const servers: Array<Awaited<ReturnType<typeof startStudioApiServer>>> = [];

beforeEach(() => {
  expect([22, 24], "Studio claim fixtures require a qualified Node major").toContain(Number(process.versions.node.split(".")[0]));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "p0-23-owned-studio-claim-passphrase");
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
  vi.stubEnv("AMC_A4_PREVIEW", "0");
  for (const prefix of ["AMC_INDUSTRY_PACKS", "AMC_DOMAIN_PACKS"]) {
    for (const suffix of ["LICENSE_KEY", "LICENSE_PUBLIC_KEY", "LICENSE_PRIVATE_KEY", "LICENSE_SECRET", "ACTIVE", "CHECKOUT_URL", "VERIFY_URL"]) {
      vi.stubEnv(`${prefix}_${suffix}`, undefined);
    }
  }
  for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "AZURE_OPENAI_API_KEY"]) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(async () => {
  const errors: unknown[] = [];
  for (const server of servers.splice(0).reverse()) {
    try { await server.close(); } catch (error) { errors.push(error); }
  }
  for (const workspace of roots.splice(0)) {
    try {
      lockVault(workspace);
      rmSync(workspace, { recursive: true, force: true });
    } catch (error) { errors.push(error); }
  }
  for (const licence of licences.splice(0)) licence.cleanup();
  vi.unstubAllEnvs();
  if (errors.length > 0) throw new AggregateError(errors, "Studio claim fixture cleanup failed");
});

function captureEvidence(name: string, value: unknown): void {
  if (!process.env.P023_STUDIO_CLAIM_EVIDENCE_DIR) return;
  mkdirSync(process.env.P023_STUDIO_CLAIM_EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(process.env.P023_STUDIO_CLAIM_EVIDENCE_DIR, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}

function workspaceFixture(): string {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-p0-23-studio-claims-")));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  return workspace;
}

async function studioFixture() {
  const workspace = workspaceFixture();
  const server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: ADMIN });
  servers.push(server);
  expect(new URL(server.url).hostname).toBe("127.0.0.1");
  return { workspace, server };
}
type Fixture = Awaited<ReturnType<typeof studioFixture>>;
interface Response { status: number; contentType: string; body: string; json: Record<string, any> }

// Actual HTTP is restricted to this fixture's loopback origin; there is no external transport.
function get(fixture: Fixture, path: string, evidenceName: string, token: string | null = ADMIN, agentToken?: string): Promise<Response> {
  const target = new URL(path, fixture.server.url);
  expect(target.origin).toBe(fixture.server.url);
  expect(target.hostname).toBe("127.0.0.1");
  return new Promise((resolve, reject) => {
    const req = httpRequest(target, {
      method: "GET", headers: { Connection: "close", ...(token === null ? {} : { "x-amc-admin-token": token }),
        ...(agentToken === undefined ? {} : { "x-amc-agent-token": agentToken }) },
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      response.on("error", reject);
      response.on("end", () => {
        try {
          const body = Buffer.concat(chunks).toString("utf8");
          const result = { status: response.statusCode ?? 0, contentType: String(response.headers["content-type"] ?? ""),
            body, json: JSON.parse(body) as Response["json"] };
          captureEvidence(evidenceName, { method: "GET", path,
            credentialType: agentToken !== undefined ? "agent" : token === null ? "none" : "admin", ...result });
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error("Studio claim loopback request timed out")));
    req.on("error", reject);
    req.end();
  });
}

function storeRun(workspace: string, params: { runId: string; version: string; seal: boolean; storedReadiness: boolean }, agentId = "default"): DiagnosticReport {
  const now = Date.now();
  const report: DiagnosticReport = {
    agentId, runId: params.runId, ts: now, windowStartTs: now - 60_000, windowEndTs: now,
    status: "VALID", verificationPassed: true, trustBoundaryViolated: false, trustBoundaryMessage: null,
    integrityIndex: 0.92, trustLabel: "HIGH TRUST", targetProfileId: null,
    layerScores: [{ layerName: "Resilience", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 }],
    questionScores: [], inflationAttempts: [], unsupportedClaimCount: 0, contradictionCount: 0,
    correlationRatio: 1, invalidReceiptsCount: 0, correlationWarnings: [], evidenceCoverage: 1,
    evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
    targetDiff: [], prioritizedUpgradeActions: [], evidenceToCollectNext: [],
    methodology: { ...getPublicMethodologyManifest(), amcVersion: params.version },
    runSealSig: "", reportJsonSha256: "",
  };
  // Current diagnostic writers store this before signing; historical reports may omit it.
  if (params.storedReadiness) report.evidenceReadiness = evaluateDiagnosticEvidenceReadiness(report);
  if (params.seal) {
    report.reportJsonSha256 = sha256Hex(canonicalize(report));
    const ledger = openLedger(workspace);
    try { report.runSealSig = ledger.signRunHash(report.reportJsonSha256); }
    finally { ledger.close(); }
  }
  const file = join(getAgentPaths(workspace, report.agentId).runsDir, `${report.runId}.json`);
  mkdirSync(getAgentPaths(workspace, report.agentId).runsDir, { recursive: true });
  writeFileSync(file, JSON.stringify(report), "utf8");
  const stored = JSON.parse(readFileSync(file, "utf8")) as DiagnosticReport;
  expect(sealedRunReportVerifies(workspace, stored as unknown as Record<string, unknown>)).toBe(params.seal);
  captureEvidence(`${params.runId}-stored`, { report: stored, auditorPublicKeyHistory: getPublicKeyHistory(workspace, "auditor"), sealVerified: params.seal });
  return stored;
}

function requireReport(response: Response, report: DiagnosticReport): void {
  expect(response.status, response.body).toBe(200);
  expect(response.contentType).toContain("application/json");
  const { claimKind: _, statusDimensions: __, claimLabel: ___, evidenceReadiness, ...returned } = response.json;
  const { evidenceReadiness: storedReadiness, ...stored } = report;
  expect(returned).toEqual(stored);
  expect(evidenceReadiness).toEqual(evaluateDiagnosticEvidenceReadiness(report));
  if (storedReadiness) expect(evidenceReadiness).toEqual(storedReadiness);
  expect(response.json).not.toHaveProperty("error");
  expect(claimKindSchema.safeParse(response.json.claimKind).success).toBe(true);
  expect(statusDimensionsSchema.safeParse(response.json.statusDimensions).success).toBe(true);
}

function requireError(response: Response): void {
  expect(response.contentType).toContain("application/json");
  expect(response.json.error).toBeTypeOf("string");
  for (const key of ["claimKind", "statusDimensions", "claimLabel", "runId", "runSealSig"]) expect(response.json).not.toHaveProperty(key);
}

/** A legacy licence whose key the trust list pins, so it verifies here; not needed, since Industry Packs are free. */
function legacyLicence(workspace: string): void {
  const licence = testIndustryPackLicence();
  licences.push(licence);
  for (const [key, value] of Object.entries(licence.env)) vi.stubEnv(key, value);
  expect(getIndustryPackEntitlement(workspace)).toMatchObject({ active: true, source: "free", licenseVerificationConfigured: true });
}

describe("Studio stored-run response without a listener", () => {
  test.each([
    [false, 404, "run report not found"],
    [true, 409, "The stored run report could not be read safely."],
  ])("returns a path-free refusal without result claims when a stored run cannot be read (%s)", (isDirectory, status, errorMessage) => {
    const workspace = workspaceFixture();
    const res = new ServerResponse(new IncomingMessage(new Socket()));
    const runId = "studio-unavailable-run";
    const pathname = `/runs/${runId}/report`;
    bindStudioResultRoute(res, "GET", pathname, workspace);
    if (isDirectory) mkdirSync(join(getAgentPaths(workspace).runsDir, `${runId}.json`), { recursive: true });

    let result: { status: number; body: unknown } | null;
    try {
      result = studioStoredRunReport(res, workspace, runId, { isAdmin: true, agentId: null });
    } catch (error) {
      result = studioInputError(pathname, error);
    }
    expect(result).toEqual({ status, body: { error: errorMessage } });
    if (!result) throw new Error("Missing Studio response");
    expect(withClaimBody(res, result.status, result.body)).toEqual({ error: errorMessage });
  });

  test("a named agent's report retains its claim and scope", () => {
    const workspace = workspaceFixture();
    const report = storeRun(workspace, { runId: "studio-named-agent-run", version: "1.2.0", seal: false, storedReadiness: true }, "helper-1");
    const res = new ServerResponse(new IncomingMessage(new Socket()));
    const pathname = `/runs/${report.runId}/report`;
    bindStudioResultRoute(res, "GET", pathname, workspace);

    const named = studioStoredRunReport(res, workspace, report.runId, { isAdmin: false, agentId: "helper-1" }, "helper-1");
    expect(named.status).toBe(200);
    expect(withClaimBody(res, named.status, named.body)).toMatchObject({ agentId: "helper-1", claimKind: "self_reported" });
    expect(studioStoredRunReport(res, workspace, report.runId, { isAdmin: false, agentId: "default" }, "helper-1")).toEqual({
      status: 403, body: { error: "scope does not include this agent" },
    });
  });
});

describe("Studio claims over actual authenticated loopback HTTP (P0-23)", () => {
  test("a sealed legacy run retains the canonical legacy claim after Studio report decoration", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-legacy-1-1-1", version: "1.1.1", seal: true, storedReadiness: false });
    const expected = claimFields(envelopeForStoredRun(report, { sealVerified: true, now: Date.now() }));
    expect(expected.claimKind).toBe("self_reported");
    expect(expected.statusDimensions.result).toBe("not_evaluated");
    expect(expected.claimLabel).toMatch(/^Claim: Legacy \(1\.x\), self-reported/);
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json).toMatchObject(expected);
  });

  test("a current sealed run with stored readiness retains its observed claim", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-current-sealed", version: "1.2.0", seal: true, storedReadiness: true });
    const expected = claimFields(envelopeForStoredRun(report, { sealVerified: true, now: Date.now() }));
    expect(expected.claimKind).toBe("observed");
    expect(expected.statusDimensions.result).toBe("pass");
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json).toMatchObject(expected);
  });

  test("a legacy version cannot become observed even when its stored readiness also verifies", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-legacy-with-readiness", version: "1.1.1", seal: true, storedReadiness: true });
    const expected = claimFields(envelopeForStoredRun(report, { sealVerified: true, now: Date.now() }));
    expect(expected.claimKind).toBe("self_reported");
    expect(expected.statusDimensions.result).toBe("not_evaluated");
    expect(expected.claimLabel).toMatch(/^Claim: Legacy \(1\.x\), self-reported/);
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json).toMatchObject(expected);
  });

  test("adding display readiness does not invalidate a current report's valid stored seal", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-current-no-readiness", version: "1.2.0", seal: true, storedReadiness: false });
    const expected = claimFields(envelopeForStoredRun(report, { sealVerified: true, now: Date.now() }));
    expect(expected.claimKind).toBe("observed");
    expect(expected.statusDimensions.result).toBe("pass");
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json).toMatchObject(expected);
  });

  test("an unsealed current report cannot promote its own observed metadata", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-current-unsealed", version: "1.2.0", seal: false, storedReadiness: true });
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json.claimKind).toBe("self_reported");
    expect(response.json.statusDimensions.result).toBe("not_evaluated");
    expect(response.json.claimLabel).toMatch(/^Claim: Self-reported/);
  });

  test("a tampered current report cannot inherit its prior valid seal", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-current-tampered", version: "1.2.0", seal: true, storedReadiness: true });
    report.integrityIndex = 0.95;
    writeFileSync(join(getAgentPaths(fixture.workspace, report.agentId).runsDir, `${report.runId}.json`), JSON.stringify(report));
    expect(sealedRunReportVerifies(fixture.workspace, report as unknown as Record<string, unknown>)).toBe(false);
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireReport(response, report);
    expect(response.json.claimKind).toBe("self_reported");
    expect(response.json.statusDimensions.result).toBe("not_evaluated");
    expect(response.json.claimLabel).toMatch(/^Claim: Self-reported/);
  });

  test.each([null, "invalid-owned-studio-token"])("refuses report access with admin credential %s", async token => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-auth-control", version: "1.2.0", seal: true, storedReadiness: true });
    const response = await get(fixture, `/runs/${report.runId}/report`, token === null ? "studio-auth-missing" : "studio-auth-invalid", token);
    requireError(response);
    expect(response.status).toBe(401);
    expect(response.json).toEqual({ error: "missing or invalid token" });
  });

  test("a missing stored run returns 404 without a fabricated result claim", async () => {
    const fixture = await studioFixture();
    const response = await get(fixture, "/runs/studio-missing-run/report", "studio-missing-run");
    requireError(response);
    expect(response.status, response.body).toBe(404);
  });

  test("malformed stored JSON keeps its sanitized 400 instead of becoming a missing run", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-malformed-run", version: "1.2.0", seal: true, storedReadiness: true });
    writeFileSync(join(getAgentPaths(fixture.workspace, report.agentId).runsDir, `${report.runId}.json`), "{invalid JSON");
    const response = await get(fixture, `/runs/${report.runId}/report`, report.runId);
    requireError(response);
    expect(response.status).toBe(400);
    expect(response.json).toEqual({ error: "invalid JSON body" });
  });

  test.each(["default", "p023-other-agent"])("preserves stored-report scope for a real %s bearer token", async agentId => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-agent-scope", version: "1.2.0", seal: true, storedReadiness: true });
    const token = issueAgentToken(fixture.workspace, agentId).token;
    const response = await get(fixture, `/runs/${report.runId}/report`, `studio-scope-${agentId}`, null, token);
    if (agentId === report.agentId) {
      requireReport(response, report);
    } else {
      requireError(response);
      expect(response.status).toBe(403);
      expect(response.json).toEqual({ error: "scope does not include this agent" });
    }
  });

  // 2026-11-19: the report read looked only in the workspace's current agent's records, so My agent could not show
  // another agent's run. ?agentId= now names the agent; only an id in its normal form is used, and scope still applies.
  test("reads another agent's stored run when the request names that agent, within the same scope", async () => {
    const fixture = await studioFixture();
    const report = { ...storeRun(fixture.workspace, { runId: "studio-helper-run", version: "1.2.0", seal: false, storedReadiness: true }), agentId: "helper-1" };
    rmSync(join(getAgentPaths(fixture.workspace, "default").runsDir, `${report.runId}.json`));
    mkdirSync(getAgentPaths(fixture.workspace, "helper-1").runsDir, { recursive: true });
    writeFileSync(join(getAgentPaths(fixture.workspace, "helper-1").runsDir, `${report.runId}.json`), JSON.stringify(report));
    const byId = await get(fixture, `/runs/${report.runId}/report`, "studio-helper-by-id");
    expect(byId.status).toBe(200);
    expect(byId.json.agentId).toBe("helper-1");
    expect((await get(fixture, `/runs/${report.runId}/report?agentId=default`, "studio-helper-default")).status).toBe(404);
    const named = await get(fixture, `/runs/${report.runId}/report?agentId=helper-1`, "studio-helper-named");
    expect(named.status, named.body).toBe(200);
    expect(named.json.agentId).toBe("helper-1");
    for (const bad of ["../default", "Helper-1", "helper 1", ""]) {
      const refused = await get(fixture, `/runs/${report.runId}/report?agentId=${encodeURIComponent(bad)}`, "studio-helper-bad");
      expect(refused.status, bad).toBe(400);
      expect(refused.json).toEqual({ error: "invalid agent id" });
    }
    const other = await get(fixture, `/runs/${report.runId}/report?agentId=helper-1`, "studio-helper-scope", null, issueAgentToken(fixture.workspace, "default").token);
    expect(other.status).toBe(403);
  });

  // Review 2026-11-19: the read fell back to the shared legacy folder, and trusted the agent written in the file, so the
  // page for one agent could show another agent's run. A run whose agent differs from the one named answers 404.
  test("answers 404 when the stored run belongs to an agent other than the one named", async () => {
    const fixture = await studioFixture();
    const report = storeRun(fixture.workspace, { runId: "studio-mismatch-run", version: "1.2.0", seal: false, storedReadiness: true });
    rmSync(join(getAgentPaths(fixture.workspace, "default").runsDir, `${report.runId}.json`));
    mkdirSync(join(fixture.workspace, ".amc", "runs"), { recursive: true });
    writeFileSync(join(fixture.workspace, ".amc", "runs", `${report.runId}.json`), JSON.stringify(report));
    mkdirSync(getAgentPaths(fixture.workspace, "helper-2").runsDir, { recursive: true });
    writeFileSync(join(getAgentPaths(fixture.workspace, "helper-2").runsDir, `${report.runId}.json`), JSON.stringify(report));
    const scoped = issueAgentToken(fixture.workspace, "default").token;
    expect((await get(fixture, `/runs/${report.runId}/report?agentId=helper-2`, "studio-mismatch-folder", null, scoped)).status).toBe(404);
    expect((await get(fixture, `/runs/${report.runId}/report?agentId=helper-1`, "studio-mismatch-legacy")).status).toBe(404);
    expect((await get(fixture, `/runs/${report.runId}/report?agentId=default`, "studio-mismatch-own")).status).toBe(200);
  });

  test.each(["../studio-private-run", "..\\studio-private-run", "\u0000studio-private-run"])(
    "refuses a decoded run ID outside the exact file-name contract: %j", async runId => {
      const fixture = await studioFixture();
      const report = storeRun(fixture.workspace, { runId: "studio-contained-run", version: "1.2.0", seal: true, storedReadiness: true });
      const privateFile = join(getAgentPaths(fixture.workspace, report.agentId).rootDir, "studio-private-run.json");
      const original = JSON.stringify(report);
      writeFileSync(privateFile, original);
      const response = await get(fixture, `/runs/${encodeURIComponent(runId)}/report`, `studio-invalid-id-${encodeURIComponent(runId)}`);
      requireError(response);
      expect(response.status).toBe(400);
      expect(response.json).toEqual({ error: "invalid run id" });
      expect(readFileSync(privateFile, "utf8")).toBe(original);
    }
  );

  test("an unknown authenticated Studio route keeps its 404 error contract", async () => {
    const response = await get(await studioFixture(), "/p0-23-unknown-owned-route", "studio-unknown-route");
    requireError(response);
    expect(response.status).toBe(404);
    expect(response.json).toEqual({ error: "not found" });
  });

  test("Industry Packs are free: catalog and pack content need no licence, and a legacy licence changes no pack claim or note", async () => {
    const fixture = await studioFixture();
    expect(ENTITLEMENT_NOTE).toBe("Industry Packs are free; access never changes a result, a trust tier or a verification outcome.");
    const catalog = await get(fixture, "/industry-packs/list", "studio-catalog-free");
    expect(catalog.status, catalog.body).toBe(200);
    expect(catalog.json.entitlement).toMatchObject({
      active: true, source: "free", checkoutAvailable: false, checkoutUrl: null, message: INDUSTRY_PACKS_FREE_MESSAGE
    });
    expect(catalog.json.entitlementNote).toBe(ENTITLEMENT_NOTE);
    expect(catalog.json.packs.length).toBeGreaterThan(0);
    for (const pack of catalog.json.packs) {
      expect(pack.locked).toBe(false);
      expect(pack.claim.claimKind).toBe("self_reported");
      expect(pack.claim.statusDimensions.result).toBe("not_evaluated");
      expect(pack.claim.claimLabel).toMatch(/^Claim: Self-reported/);
      expect(claimKindSchema.safeParse(pack.claim.claimKind).success).toBe(true);
      expect(statusDimensionsSchema.safeParse(pack.claim.statusDimensions).success).toBe(true);
    }
    const packId = catalog.json.packs[0].packId;
    const content = await get(fixture, `/industry-packs/${encodeURIComponent(packId)}`, "studio-pack-free");
    expect(content.status, content.body).toBe(200);
    expect(content.json.pack.id).toBe(packId);
    expect(content.json.entitlement).toMatchObject({ active: true, source: "free", message: INDUSTRY_PACKS_FREE_MESSAGE });
    expect(content.json.entitlementNote).toBe(ENTITLEMENT_NOTE);
    expect(content.json.claimKind).toBe("self_reported");
    expect(content.json.statusDimensions.result).toBe("not_evaluated");
    expect(content.json.claimLabel).toMatch(/^Claim: Self-reported/);
    legacyLicence(fixture.workspace);
    const licensedCatalog = await get(fixture, "/industry-packs/list", "studio-catalog-legacy-licence");
    expect(licensedCatalog.json.packs).toEqual(catalog.json.packs);
    expect(licensedCatalog.json.entitlementNote).toBe(ENTITLEMENT_NOTE);
    const licensedContent = await get(fixture, `/industry-packs/${encodeURIComponent(packId)}`, "studio-pack-legacy-licence");
    expect({ ...licensedContent.json, entitlement: null }).toEqual({ ...content.json, entitlement: null });
  });

  test.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("refuses inherited pack ID %s, with no entitlement needed", async packId => {
    const fixture = await studioFixture();
    const response = await get(fixture, `/industry-packs/${encodeURIComponent(packId)}`, `studio-pack-inherited-${packId}`);
    requireError(response);
    expect(response.status).toBe(404);
    expect(response.json).toEqual({ error: "industry pack not found" });
  });
});
