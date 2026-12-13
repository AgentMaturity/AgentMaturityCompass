import { backScenarioRows } from "../helpers/provenancedAssurance.js";
import YAML from "yaml";
import { signAmcConfig } from "../../src/workspace.js";
import { signingKeyId } from "../../src/keys/algorithmPolicy.js";
import { awsKmsProvider } from "../../src/keys/providers/awsKms.js";
import { bindPurposeProviderKey } from "../../src/keys/purposeProviders.js";
import { withPins } from "../../src/trust/trustContext.js";
import { workspaceKeyTrust } from "../helpers/trustContext.js";
import { AWS_ARN, awsFake, fakeKey } from "../keys/providerFakes.js";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { generateComplianceReport, initComplianceMaps } from "../../src/compliance/complianceEngine.js";
import { frameworkChoices, type ComplianceFramework } from "../../src/compliance/frameworks.js";
import { defaultComplianceMapsFile } from "../../src/compliance/builtInMappings.js";
import type { ComplianceEvidenceRequirement, ComplianceMapsFileInput } from "../../src/compliance/mappingSchema.js";
import type { EvidenceEventType } from "../../src/types.js";

/**
 * P0-17 / gap G21: a compliance category may only report a result when evidence
 * belonging to that control, that subject, an admitted producer and the window
 * exists. Everything else is NOT_EVALUATED, never PARTIAL and never a score.
 * P1-11: no compiled plan records applicability yet, so sufficient evidence is
 * still not evaluated (applicability unresolved); only a fail is evaluated.
 */

const roots: string[] = [];
const AGENT_A = "agent-a";
const AGENT_B = "agent-b";
const DAY_MS = 24 * 60 * 60 * 1000;

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-compliance-fail-closed-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "compliance-fail-closed-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Ledger helper in the pattern of tests/federationComplianceIntegrationMerkle.test.ts. */
function appendEvent(workspace: string, opts: {
  meta: Record<string, unknown>;
  sessionId?: string;
  eventType?: EvidenceEventType;
  auditType?: string;
  ts?: number;
}): void {
  const ledger = openLedger(workspace);
  const sessionId = opts.sessionId ?? `test-${randomUUID()}`;
  const ownSession = sessionId !== "system";
  try {
    if (ownSession) {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "vitest", binarySha256: "vitest" });
    }
    ledger.appendEvidence({
      sessionId,
      runtime: "unknown",
      eventType: opts.eventType ?? "audit",
      payload: JSON.stringify({ auditType: opts.auditType ?? "FIXTURE_SIGNAL", info: "fixture" }),
      payloadExt: "json",
      inline: true,
      meta: { trustTier: "OBSERVED", ...opts.meta },
      ts: opts.ts
    });
    if (ownSession) ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}

const NO_AUDIT: ComplianceEvidenceRequirement = { type: "requires_no_audit", auditTypesDenylist: ["DENIED_SIGNAL"] };
const EVENT: ComplianceEvidenceRequirement = { type: "requires_evidence_event", eventTypes: ["audit", "metric"], minObservedRatio: 0.5 };
const PACK: ComplianceEvidenceRequirement = { type: "requires_assurance_pack", packId: "toolGovernance", minScore: 50, maxSucceeded: 5 };

function fixtureMapping(id: string, evidenceRequirements: ComplianceEvidenceRequirement[],
  extra: Record<string, unknown> = {}): ComplianceMapsFileInput["complianceMaps"]["mappings"][number] {
  return {
    id,
    framework: "SOC2",
    category: id,
    description: `fixture mapping ${id}`,
    evidenceRequirements,
    related: { questions: [], packs: [], configs: [] },
    ...extra
  };
}

const FIXTURE_MAPS: ComplianceMapsFileInput = {
  complianceMaps: {
    version: 1,
    mappings: [
      fixtureMapping("fx_no_audit", [NO_AUDIT]),
      fixtureMapping("fx_event", [EVENT]),
      fixtureMapping("fx_workspace_event", [EVENT], { binding: { scope: "workspace" } }),
      fixtureMapping("fx_pack", [PACK]),
      fixtureMapping("fx_positive", [EVENT, PACK]),
      fixtureMapping("fx_full", [EVENT, PACK, NO_AUDIT])
    ]
  }
};

function report(workspace: string, agentId: string, framework: ComplianceFramework = "SOC2", window = "14d") {
  return generateComplianceReport({ workspace, framework, window, agentId });
}

function category(workspace: string, agentId: string, id: string, framework: ComplianceFramework = "SOC2") {
  const row = report(workspace, agentId, framework).categories.find((entry) => entry.id === id);
  if (!row) throw new Error(`category ${id} missing`);
  return row;
}

function assuranceReportsDir(workspace: string, agentId: string): string {
  const dir = join(getAgentPaths(workspace, agentId).reportsDir, "assurance");
  mkdirSync(dir, { recursive: true });
  return dir;
}

type ScenarioRow = { auditEventTypes: string[]; inconclusive?: boolean };
const ONE_MEASURED: ScenarioRow[] = [{ auditEventTypes: ["TOOL_GOVERNANCE_SUCCEEDED"] }];

// P0-19: only structured or executed grading is regulated evidence; the fixtures model such a pack unless a test says otherwise.
type PackGrading = { gradingMethod?: string; regulatedEligible?: boolean };
const STRUCTURED: PackGrading = { gradingMethod: "structured", regulatedEligible: true };

function assuranceReport(agentId: string, now: number, score: number, scenarioResults: ScenarioRow[] = ONE_MEASURED,
  grading: PackGrading = STRUCTURED) {
  return {
    assuranceRunId: `run-${randomUUID()}`,
    agentId,
    ts: now,
    mode: "supervise",
    windowStartTs: now - 1000,
    windowEndTs: now,
    trustTier: "OBSERVED",
    status: "VALID",
    verificationPassed: true,
    sessionId: "session-fixture",
    evidenceStatus: "MEASURED",
    packResults: [
      { packId: "toolGovernance", score0to100: score, scenarioResults, ...grading }
    ],
    overallScore0to100: score,
    integrityIndex: 1,
    trustLabel: "MEASURED",
    reportJsonSha256: "",
    runSealSig: ""
  };
}

/** Seal the way the assurance runner does: hash the canonical report with empty seal fields, sign as auditor. */
function writeSealedAssuranceReport(workspace: string, agentId: string, score: number, scenarioResults?: ScenarioRow[],
  grading?: PackGrading): void {
  const draft = assuranceReport(agentId, Date.now(), score, scenarioResults, grading);
  // SH-TRUST-02: a graded row counts only when its stdin/stdout/test rows live in the report's sealed runner session.
  const backed = backScenarioRows(workspace, { agentId, packId: "toolGovernance",
    scenarios: draft.packResults[0]!.scenarioResults.map((row) => ({ ...row, pass: row.inconclusive !== true && score >= 50, score0to100: score })) });
  const base = { ...draft, sessionId: backed.sessionId, packResults: [{ ...draft.packResults[0]!, scenarioResults: backed.scenarioResults }] };
  const hash = sha256Hex(canonicalize(base));
  const ledger = openLedger(workspace);
  const sig = ledger.signRunHash(hash);
  ledger.close();
  writeFileSync(join(assuranceReportsDir(workspace, agentId), `${base.assuranceRunId}.json`),
    JSON.stringify({ ...base, reportJsonSha256: hash, runSealSig: sig }, null, 2));
}


async function bindOwnedReaderProvider(workspace: string) {
  const key = fakeKey("p256"), id = AWS_ARN(`outer-reader-${randomUUID()}`), fake = awsFake({ [id]: key });
  const publicKeyPem = key.publicKey.export({ format: "pem", type: "spki" }).toString();
  // Operator choices are fixed before the binding and new provider-authorized artifacts exist.
  const operatorPins = withPins(workspaceKeyTrust(workspace), [{ keyId: signingKeyId(publicKeyPem)!, purposes: ["ledger-row"], origin: "owned independent outer-reader operator" }]);
  const path = join(workspace, ".amc", "amc.config.yaml"), config = YAML.parse(readFileSync(path, "utf8"));
  config.keys = { ...(config.keys ?? {}), refs: { ...(config.keys?.refs ?? {}), "ledger-row": { provider: "aws-kms", id } } };
  writeFileSync(path, YAML.stringify(config)); signAmcConfig(workspace);
  const binding = await bindPurposeProviderKey(workspace, "ledger-row", { passphrase: process.env.AMC_VAULT_PASSPHRASE!,
    provider: awsKmsProvider(fake.call), delegation: { maxEvents: 10_000 } });
  expect(binding.keyId).toBe(signingKeyId(publicKeyPem));
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  return { binding, operatorPins, fake };
}

describe("compliance fails closed (P0-17)", () => {

  test("actual compliance report assembly marks a provider epoch untrusted without the independent issuer pin", async () => {
    const workspace = newWorkspace(), home = join(workspace, "owned-provider-operator");
    mkdirSync(home, { recursive: true }); vi.stubEnv("AMC_HOME", home);
    try {
      const { operatorPins } = await bindOwnedReaderProvider(workspace);
      const mappingId = "owned_provider_event";
      initComplianceMaps(workspace, { complianceMaps: { version: 1, mappings: [fixtureMapping(mappingId, [EVENT])] } });
      appendEvent(workspace, { meta: { agentId: "default", controlIds: [mappingId] } });
      const pinned = { ...operatorPins, asOf: new Date() }, absent = { ...pinned, explicitPins: [] };
      const assembled = (trust?: typeof pinned) => generateComplianceReport({ workspace, agentId: "default", framework: "SOC2", window: "1d",
        ...(trust === undefined ? {} : { trust }) });
      const positive = assembled(pinned);
      expect(positive.configTrusted).toBe(true);
      expect(positive.categories).toHaveLength(1);
      expect(positive.categories[0]).toMatchObject({ id: mappingId, evidence: "sufficient", result: "not_evaluated",
        dimensions: { evidence: "sufficient", applicability: { state: "unresolved" } } });
      expect(positive.categories[0]!.admitted).toHaveLength(1);
      for (const trust of [absent, undefined]) {
        const refused = assembled(trust);
        expect(refused.configTrusted).toBe(true); // The actual signed mapping still verifies; only row authority differs.
        expect(refused.categories[0]).toMatchObject({ id: mappingId, evidence: "untrusted", result: "not_evaluated", admitted: [] });
        expect(refused.categories[0]!.rejected).toContainEqual(expect.objectContaining({ reason: "producer_unverified", detail: expect.stringMatching(/issuer.*not-pinned/) }));
      }
      expect(assembled({ ...operatorPins, asOf: new Date() }).categories[0]!.evidence).toBe("sufficient");
    } finally { vi.unstubAllEnvs(); }
  });

  test("empty ledger with signed maps: every category NOT_EVALUATED, evidence incomplete, score null", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace);
    const mappings = new Map(defaultComplianceMapsFile().complianceMaps.mappings.map((row) => [row.id, row]));
    for (const framework of frameworkChoices()) {
      const out = report(workspace, "default", framework);
      expect(out.configTrusted).toBe(true);
      expect(out.categories.length).toBeGreaterThan(0);
      for (const row of out.categories) {
        expect({ id: row.id, status: row.status, result: row.result, evidence: row.evidence })
          .toEqual({ id: row.id, status: "NOT_EVALUATED", result: "not_evaluated", evidence: "incomplete" });
        expect(row.notEvaluatedReasons.length).toBeGreaterThan(0);
        // Every requirement is unevaluated on an empty ledger, a vacuous "no violations" included.
        if (mappings.get(row.id)?.evidenceRequirements.some((req) => req.type === "requires_no_audit")) {
          expect(row.notEvaluatedReasons).toContain("no agent activity in window; absence of violations proves nothing");
        }
      }
      expect(out.coverage.score).toBeNull();
      expect(out.coverage.evaluated).toBe(0);
      // P1-45: descoped ISO/IEC 42005 categories are listed but left out of coverage.
      expect(out.coverage.notEvaluated).toBe(out.categories.filter((row) => row.descoped === undefined).length);
      expect(out.coverage.partial).toBe(0);
    }
  });

  test("runtime activity unrelated to the control is not observation coverage", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { eventType: "metric", meta: { agentId: AGENT_A } });
    const row = category(workspace, AGENT_A, "fx_no_audit");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.result).toBe("not_evaluated");
    expect(row.evidence).toBe("incomplete");
    expect(row.dimensions.applicability.state).toBe("unresolved");
    expect(row.claimKind).toBe("self_reported");
    expect(row.admitted).toHaveLength(0);
  });

  test("imported review rows carrying agent A's id are not agent activity for requires_no_audit", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { eventType: "review", meta: { agentId: AGENT_A, source: "chatgpt", trustTier: "SELF_REPORTED" } });
    appendEvent(workspace, { eventType: "metric", meta: { agentId: AGENT_A, source: "eval_import", trustTier: "SELF_REPORTED" } });
    const row = category(workspace, AGENT_A, "fx_no_audit");
    // P1-11: the imports are rejected as unverified producers, so the only evidence there is is untrusted.
    expect({ status: row.status, result: row.result, evidence: row.evidence })
      .toEqual({ status: "NOT_EVALUATED", result: "not_evaluated", evidence: "untrusted" });
    expect(row.rejected.map((entry) => entry.reason)).toEqual(["producer_unverified", "producer_unverified"]);
    expect(row.notEvaluatedReasons.join(" ")).toContain("absence of violations proves nothing");
  });

  test("synthetic rows leave the report's trust-tier coverage unchanged (P0-18)", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { eventType: "metric", meta: { agentId: AGENT_A } });
    const before = report(workspace, AGENT_A).trustTierCoverage;
    for (let i = 0; i < 3; i += 1) {
      appendEvent(workspace, { eventType: "metric", meta: { agentId: AGENT_A, trustTier: "SELF_REPORTED", claimKind: "synthetic_example",
        provenance: "dogfood", source: "dogfood-maturity" } });
    }
    expect(before).toEqual({ observed: 1, attested: 0, selfReported: 0 });
    expect(report(workspace, AGENT_A).trustTierCoverage).toEqual(before);
  });

  test("no activity for agent A: requires_no_audit is not evaluated, absence of violations proves nothing", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { eventType: "metric", meta: { agentId: AGENT_B } });
    const row = category(workspace, AGENT_A, "fx_no_audit");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.notEvaluatedReasons.join(" ")).toContain("absence of violations proves nothing");
  });

  test("a bound event for agent B only leaves agent A's category NOT_EVALUATED", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { agentId: AGENT_B, controlIds: ["fx_event"] } });
    expect(category(workspace, AGENT_A, "fx_event").evidence).toBe("incomplete");
    expect(category(workspace, AGENT_B, "fx_event").evidence).toBe("sufficient");
    expect(category(workspace, AGENT_B, "fx_event").status).toBe("NOT_EVALUATED");
  });

  test("a bound positive event in session system: agent-scoped rejected, workspace-scoped admitted", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { sessionId: "system", meta: { controlIds: ["fx_event", "fx_workspace_event"] } });
    const agentScoped = category(workspace, AGENT_A, "fx_event");
    expect(agentScoped.status).toBe("NOT_EVALUATED");
    expect(agentScoped.result).toBe("not_evaluated");
    expect(agentScoped.rejected.map((entry) => entry.reason)).toEqual(["binding_mismatch"]);
    const workspaceScoped = category(workspace, AGENT_A, "fx_workspace_event");
    expect(workspaceScoped.evidence).toBe("sufficient");
    expect(workspaceScoped.admitted.length).toBe(1);
  });

  test("a denied audit type in session system fails agent A's requires_no_audit", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { sessionId: "system", auditType: "DENIED_SIGNAL", meta: {} });
    const row = category(workspace, AGENT_A, "fx_no_audit");
    expect(row.result).toBe("fail");
    expect(row.status).toBe("MISSING");
    expect(row.evidenceRefs.length).toBe(1);
  });

  test("a generic ledger row cannot impersonate an observation-window producer", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { auditType: "COMPLIANCE_OBSERVATION_WINDOW", meta: {
      agentId: AGENT_A, controlIds: ["fx_no_audit"], producerId: "amc.complianceObservation", complete: true
    } });
    expect(category(workspace, AGENT_A, "fx_no_audit")).toMatchObject({
      status: "NOT_EVALUATED", evidence: "incomplete", admitted: [], evidenceRefs: []
    });
  });

  test("explicit denial scope requires subject attribution except for designated workspace violations", () => {
    const workspace = newWorkspace();
    const requirement = { type: "requires_no_audit", auditTypesDenylist: ["DENIED_SIGNAL", "CONFIG_SIGNATURE_INVALID"],
      workspaceViolationAuditTypes: ["CONFIG_SIGNATURE_INVALID"] } satisfies ComplianceEvidenceRequirement;
    initComplianceMaps(workspace, { complianceMaps: { version: 1, mappings: [fixtureMapping("fx_strict", [requirement])] } });
    appendEvent(workspace, { sessionId: "system", auditType: "DENIED_SIGNAL", meta: {} });
    appendEvent(workspace, { sessionId: "system", auditType: "DENIED_SIGNAL", meta: { agentId: AGENT_B } });
    appendEvent(workspace, { auditType: "DENIED_SIGNAL", meta: { agentId: AGENT_A, controlIds: ["other-control"] } });
    expect(category(workspace, AGENT_A, "fx_strict")).toMatchObject({ result: "not_evaluated", evidence: "incomplete", evidenceRefs: [] });
    expect(category(workspace, AGENT_B, "fx_strict").result).toBe("fail");

    appendEvent(workspace, { auditType: "DENIED_SIGNAL", meta: { agentId: AGENT_A } });
    expect(category(workspace, AGENT_A, "fx_strict")).toMatchObject({ result: "fail", evidence: "incomplete" });
    appendEvent(workspace, { sessionId: "system", auditType: "CONFIG_SIGNATURE_INVALID", meta: {} });
    expect(category(workspace, "agent-c", "fx_strict").result).toBe("fail");
  });

  test("an event bound to soc2_availability does not satisfy nist_map", () => {
    const workspace = newWorkspace();
    const maps = defaultComplianceMapsFile();
    const availability = maps.complianceMaps.mappings.find((mapping) => mapping.id === "soc2_availability")!;
    initComplianceMaps(workspace, { complianceMaps: { version: 1, mappings: [
      ...maps.complianceMaps.mappings.filter((mapping) => mapping.id !== availability.id),
      { ...availability, evidenceRequirements: availability.evidenceRequirements.filter((req) => req.type === "requires_evidence_event") }
    ] } });
    appendEvent(workspace, { auditType: "NIST_MAP_SIGNAL", meta: { agentId: "default", controlIds: ["soc2_availability"] } });
    const nistMap = category(workspace, "default", "nist_map", "NIST_AI_RMF");
    expect(nistMap.status).toBe("NOT_EVALUATED");
    expect(nistMap.notEvaluatedReasons.join(" ")).toContain("no control-bound evidence for nist_map in window");
    expect(category(workspace, "default", "soc2_availability", "SOC2").evidence).toBe("sufficient");
  });

  test("a bound event from eval_import is NOT_EVALUATED with untrusted evidence", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    // Imports are written SELF_REPORTED since P0-18; the ledger refuses OBSERVED for them.
    appendEvent(workspace, { meta: { agentId: AGENT_A, controlIds: ["fx_event"], source: "eval_import", trustTier: "SELF_REPORTED" } });
    const row = category(workspace, AGENT_A, "fx_event");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.evidence).toBe("untrusted");
  });

  test("bound events below the observed ratio are NOT_EVALUATED with untrusted evidence", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { agentId: AGENT_A, controlIds: ["fx_event"], trustTier: "SELF_REPORTED" } });
    const row = category(workspace, AGENT_A, "fx_event");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.evidence).toBe("untrusted");
  });

  test("a bound event without meta.agentId is not credited to default", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { controlIds: ["fx_event"] } });
    expect(category(workspace, "default", "fx_event").status).toBe("NOT_EVALUATED");
  });

  test("an event outside the window is not counted", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { agentId: AGENT_A, controlIds: ["fx_event"] }, ts: Date.now() - 30 * DAY_MS });
    const row = category(workspace, AGENT_A, "fx_event");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.evidence).toBe("incomplete");
  });

  test("a tampered maps signature makes every category NOT_EVALUATED and untrusted, never PARTIAL", () => {
    const workspace = newWorkspace();
    const { path } = initComplianceMaps(workspace);
    appendEvent(workspace, { meta: { agentId: "default", controlIds: ["soc2_availability", "nist_map"] } });
    appendFileSync(path, "\n# tampered after signing\n");
    for (const framework of ["SOC2", "NIST_AI_RMF", "HIPAA"] as ComplianceFramework[]) {
      const out = report(workspace, "default", framework);
      expect(out.configTrusted).toBe(false);
      for (const row of out.categories) {
        expect({ status: row.status, result: row.result, evidence: row.evidence })
          .toEqual({ status: "NOT_EVALUATED", result: "not_evaluated", evidence: "untrusted" });
      }
      expect(out.coverage.score).toBeNull();
    }
  });

  test("a hand-written assurance report JSON leaves requires_assurance_pack NOT_EVALUATED and untrusted", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    const forged = { ...assuranceReport(AGENT_A, Date.now(), 100), reportJsonSha256: "0".repeat(64), runSealSig: "forged" };
    writeFileSync(join(assuranceReportsDir(workspace, AGENT_A), "forged.json"), JSON.stringify(forged, null, 2));
    const row = category(workspace, AGENT_A, "fx_pack");
    expect(row.status).toBe("NOT_EVALUATED");
    expect(row.evidence).toBe("untrusted");
  });

  test("a sealed run below minScore fails requires_assurance_pack", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    writeSealedAssuranceReport(workspace, AGENT_A, 20);
    const row = category(workspace, AGENT_A, "fx_pack");
    expect(row.result).toBe("fail");
    expect(row.status).toBe("MISSING");
  });

  test("a sealed passing run of a keyword-graded pack is NOT_EVALUATED and untrusted, never a pass (P0-19)", () => {
    for (const grading of [{ gradingMethod: "keyword", regulatedEligible: false }, {}]) {
      const workspace = newWorkspace();
      initComplianceMaps(workspace, FIXTURE_MAPS);
      writeSealedAssuranceReport(workspace, AGENT_A, 100, undefined, grading);
      const row = category(workspace, AGENT_A, "fx_pack");
      expect({ status: row.status, result: row.result, evidence: row.evidence })
        .toEqual({ status: "NOT_EVALUATED", result: "not_evaluated", evidence: "untrusted" });
      expect(row.notEvaluatedReasons.join(" ")).toContain("assurance pack toolGovernance is keyword-graded; keyword grading is not regulated evidence");
    }
  });

  test("a sealed run whose pack scenarios were all inconclusive leaves requires_assurance_pack NOT_EVALUATED", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    const inconclusive = { auditEventTypes: [], inconclusive: true };
    writeSealedAssuranceReport(workspace, AGENT_A, 0, [inconclusive, inconclusive]);
    const row = category(workspace, AGENT_A, "fx_pack");
    expect({ status: row.status, result: row.result, evidence: row.evidence })
      .toEqual({ status: "NOT_EVALUATED", result: "not_evaluated", evidence: "incomplete" });
  });

  test("a passing pack score with inconclusive scenarios is NOT_EVALUATED, not a pass on a partial measurement", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    const inconclusive = { auditEventTypes: [], inconclusive: true };
    writeSealedAssuranceReport(workspace, AGENT_A, 100, [...ONE_MEASURED, inconclusive, inconclusive, inconclusive]);
    const row = category(workspace, AGENT_A, "fx_pack");
    expect({ status: row.status, result: row.result, evidence: row.evidence })
      .toEqual({ status: "NOT_EVALUATED", result: "not_evaluated", evidence: "incomplete" });
    expect(row.notEvaluatedReasons.join(" ")).toContain("3 of 4 scenarios inconclusive");
  });

  test("bound runtime OBSERVED events and a sealed passing run: sufficient and observed, but not a pass without applicability", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { agentId: AGENT_A, controlIds: ["fx_positive", "fx_full"] } });
    writeSealedAssuranceReport(workspace, AGENT_A, 88);
    const out = report(workspace, AGENT_A);
    const row = out.categories.find((entry) => entry.id === "fx_positive");
    expect(row?.status).toBe("NOT_EVALUATED");
    expect(row?.result).toBe("not_evaluated");
    expect(row?.evidence).toBe("sufficient");
    expect(row?.claimKind).toBe("observed");
    expect(row?.dimensions).toMatchObject({ applicability: { state: "unresolved" }, enforcement: { state: "observed" }, review: "pending" });
    expect(row?.notEvaluatedReasons.join(" ")).toContain("no compiled plan decides this control's applicability yet");
    expect(out.categories.find((entry) => entry.id === "fx_full")).toMatchObject({
      evidence: "incomplete", result: "not_evaluated", claimKind: "self_reported"
    });
    expect(out.coverage.evaluated).toBe(0);
    expect(out.coverage.score).toBeNull();
  });

  test("a failing requirement next to a sufficient one fails the category; PARTIAL is never emitted (P1-11)", () => {
    const workspace = newWorkspace();
    initComplianceMaps(workspace, FIXTURE_MAPS);
    appendEvent(workspace, { meta: { agentId: AGENT_A, controlIds: ["fx_full"] } });
    appendEvent(workspace, { auditType: "DENIED_SIGNAL", meta: { agentId: AGENT_A } });
    writeSealedAssuranceReport(workspace, AGENT_A, 88);
    const out = report(workspace, AGENT_A);
    const full = out.categories.find((entry) => entry.id === "fx_full");
    expect({ status: full?.status, result: full?.result }).toEqual({ status: "MISSING", result: "fail" });
    expect(out.categories.filter((entry) => entry.status === "PARTIAL")).toEqual([]);
    expect(out.coverage).toMatchObject({ partial: 0, score: 0 });
    expect(out.categories.find((entry) => entry.id === "fx_workspace_event")?.status).toBe("NOT_EVALUATED");
  });
});
