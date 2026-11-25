import { copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { collectValidationArtifacts } from "../src/compliance/validationArtifacts.js";
import { signAmcConfig } from "../src/config/amcConfigSignature.js";
import { publishDiagnosticReport } from "../src/diagnostic/runReportPublication.js";
import * as signingKeys from "../src/keys/signingKeys.js";
import { verifyAuditorSignatureBytes } from "../src/org/orgSignatureBytes.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as liveSeals from "../src/session/liveSessionSealVerification.js";
import type { DiagnosticReport } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, layer, removeLayer, writeLayerFile } from "./helpers/managedLayer.js";
import { tamperReport, writeAnchoredRun } from "./helpers/sealedRun.js";

const workspaces: string[] = [];
afterEach(() => {
  removeLayer();
  vi.unstubAllEnvs();
  for (const workspace of workspaces.splice(0)) rmSync(workspace, { recursive: true, force: true });
});

function newWorkspace() {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-validation-artifacts-")));
  workspaces.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

function collect(workspace: string, since = 0) {
  return collectValidationArtifacts({ workspace, agentId: "default", since, now: Date.now() });
}

function configuredAgent(workspace: string) {
  const file = join(workspace, ".amc/amc.config.yaml");
  writeFileSync(file, "agents:\n  - id: default\n    provider: local-route\nproviders:\n  - id: local-route\n    type: openai-compatible\n    model: test-model\n");
  const sig = signAmcConfig(workspace);
  return { file, sig };
}

function writeDiagnostic(workspace: string, id: string, options: { agentId?: string; ts?: number; anchor?: boolean; violated?: boolean } = {}) {
  const agentId = options.agentId ?? "default", ts = options.ts ?? Date.now() - 1000;
  return writeAnchoredRun(workspace, getAgentPaths(workspace, agentId).runsDir, {
    runId: id, agentId, ts, windowStartTs: ts - 500, windowEndTs: ts, status: options.violated === true ? "INVALID" : "VALID",
    verificationPassed: options.violated !== true, trustBoundaryViolated: options.violated ?? false
  }, { anchor: options.anchor });
}

const references = (result: ReturnType<typeof collectValidationArtifacts>) => result.verified.map(row => row.reference);

describe("validation evidence from workspace artifacts", () => {
  it("binds exact signed configuration, declared model, organisation floor and retention settings", () => {
    const workspace = newWorkspace();
    const { file } = configuredAgent(workspace);
    installLayer({ signing: { required: true } });
    const result = references(collect(workspace));
    const configHash = sha256Hex(readFileSync(file));
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "signed-config", digestSha256: configHash, outcome: "support" }),
      expect.objectContaining({ kind: "model-inventory", digestSha256: configHash, outcome: "support", facts: expect.objectContaining({ provider: "local-route", model: "test-model" }) }),
      expect.objectContaining({ kind: "floor", id: "acme-eng", digestSha256: sha256Hex(readFileSync(join(layer.dir!, "managed-policy.json"))), outcome: "support" }),
      expect.objectContaining({ kind: "retention", digestSha256: sha256Hex(readFileSync(join(workspace, ".amc/ops-policy.yaml"))), outcome: "support", facts: expect.objectContaining({ prunePayloadsAfterDays: 14, regimeComparison: "not evidenced" }) }),
      expect.objectContaining({ kind: "installed-version", outcome: "context" })
    ]));
    expect(result.map(row => row.kind)).not.toContain("release-verification");
  });

  it("uses the original retention verifier by default and refuses the same bytes if explicitly labelled as a shared notary", () => {
    const workspace = newWorkspace();
    const body = readFileSync(join(workspace, ".amc/ops-policy.yaml"));
    const signature = readFileSync(join(workspace, ".amc/ops-policy.yaml.sig"));
    const signed = JSON.parse(signature.toString("utf-8"));
    const local = { workspacePurposeOnly: true };
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, signature)).toEqual({ valid: true, reason: null });
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, signature, local)).toEqual({ valid: true, reason: null });
    const oldSidecar = Buffer.from(JSON.stringify({ ...signed, envelope: undefined }));
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, oldSidecar, local)).toEqual({ valid: true, reason: null });
    const relabelled = Buffer.from(JSON.stringify({
      ...signed, envelope: { ...signed.envelope, signer: { ...signed.envelope.signer, type: "NOTARY" } }
    }));
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, relabelled, local)).toEqual({
      valid: false, reason: "signature uses a shared notary authority"
    });
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, relabelled).valid).toBe(false);
    expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, Buffer.from("bad"), local).valid).toBe(false);
    // Exercise the existing compatibility route without starting a notary's listener.
    const current = signingKeys.readHistory;
    const key = signingKeys.getSigningPublicKeyPem(workspace, "config-signature");
    const history = {
      entries: [{ source: "imported", publicKeyPem: key }, { source: "notary", publicKeyPem: key }]
    } as unknown as NonNullable<ReturnType<typeof current>>;
    const historyReader = vi.spyOn(signingKeys, "readHistory")
      .mockImplementation((root, subject, pem) => subject === "auditor" ? history : current(root, subject, pem));
    try {
      expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, signature).valid).toBe(true);
      expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, relabelled).valid).toBe(true);
      expect(verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, relabelled, local).valid).toBe(false);
    } finally {
      historyReader.mockRestore();
    }
  });

  it("refuses changed bytes for config, floor, and retention on the next build", () => {
    const workspace = newWorkspace();
    const config = configuredAgent(workspace);
    const floor = installLayer({ signing: { required: true } });
    writeLayerFile("managed-policy.json", { ...floor, policy: { ...(floor.policy as object), policyId: "edited" } });
    writeFileSync(config.file, `${readFileSync(config.file, "utf8")}# edited\n`);
    const retention = join(workspace, ".amc/ops-policy.yaml");
    writeFileSync(retention, `${readFileSync(retention, "utf8")}# edited\n`);
    const result = collect(workspace);
    expect(result.unverifiable.map(row => row.kind)).toEqual(expect.arrayContaining(["signed-config", "floor", "retention"]));
    expect(references(result).map(row => row.kind)).toEqual(["installed-version"]);
  });

  it("requires a fresh diagnostic seal and matching ledger anchor", () => {
    const workspace = newWorkspace();
    const sealed = writeDiagnostic(workspace, "run-sealed");
    writeDiagnostic(workspace, "run-unanchored", { anchor: false });
    const digest = JSON.parse(readFileSync(sealed, "utf8")).reportJsonSha256;
    expect(references(collect(workspace))).toContainEqual(expect.objectContaining({ kind: "diagnostic", id: "run-sealed", digestSha256: digest, outcome: "support" }));
    tamperReport(sealed, report => { report.windowStartTs = 1; report.verificationPassed = true; });
    const result = collect(workspace);
    expect(result.unverifiable).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "diagnostic", id: "run-sealed" }),
      expect.objectContaining({ kind: "diagnostic", id: "run-unanchored" })
    ]));
    expect(references(result).map(row => row.kind)).not.toContain("diagnostic");
  });

  it("excludes another agent, another workspace, and reports before --since", () => {
    const workspace = newWorkspace(), foreignWorkspace = newWorkspace();
    const foreign = writeDiagnostic(foreignWorkspace, "run-foreign");
    const other = writeDiagnostic(workspace, "run-other-agent", { agentId: "other" });
    const old = Date.now() - 5000;
    writeDiagnostic(workspace, "run-older", { ts: old });
    const destination = getAgentPaths(workspace, "default").runsDir;
    for (const file of [foreign, other]) copyFileSync(file, join(destination, basename(file)));
    const result = collect(workspace, old + 1);
    expect(result.unverifiable).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "diagnostic", id: "run-foreign" }),
      expect.objectContaining({ kind: "diagnostic", id: "run-other-agent" })
    ]));
    expect(references(result).map(row => row.kind)).not.toContain("diagnostic");
  });

  it("refuses workspace artifacts when this machine has no committed authority for the key set", () => {
    const workspace = newWorkspace();
    configuredAgent(workspace);
    writeDiagnostic(workspace, "run-from-elsewhere");
    vi.stubEnv("AMC_HOME", join(workspace, "unbound-amc-home"));
    const result = collect(workspace);
    expect(references(result).map(row => row.kind)).toEqual(["installed-version"]);
    expect(result.unverifiable.map(row => row.kind)).toEqual(expect.arrayContaining(["signed-config", "retention", "diagnostic"]));
  });

  it("refuses linked diagnostics and oversized configuration", () => {
    const workspace = newWorkspace();
    const config = configuredAgent(workspace);
    writeDiagnostic(workspace, "run-safe");
    const file = writeDiagnostic(workspace, "run-linked"), moved = join(workspace, basename(file));
    renameSync(file, moved);
    symlinkSync(moved, file);
    const diagnostics = collect(workspace);
    expect(diagnostics.unverifiable).toContainEqual(expect.objectContaining({ kind: "diagnostic", id: "run-linked" }));
    expect(references(diagnostics).map(row => row.id)).toContain("run-safe");
    writeFileSync(config.file, Buffer.alloc(1024 * 1024 + 1, 65));
    expect(collect(workspace).unverifiable).toContainEqual(expect.objectContaining({ kind: "signed-config" }));
  });

  it("retains the publisher's signed diagnostic violation after removing the report", async () => {
    const workspace = newWorkspace();
    const ledger = openLedger(workspace);
    const runsDir = getAgentPaths(workspace, "default").runsDir;
    const ts = Date.now() - 1000;
    const body = { runId: "run-violation", agentId: "default", ts, windowStartTs: ts - 500, windowEndTs: ts, status: "INVALID",
      verificationPassed: false, trustBoundaryViolated: true, runSealSig: "", reportJsonSha256: "" } as DiagnosticReport;
    const publication = { workspace, ledger, body, noSign: false, unsignedStore: false, runsDir, reportsDir: runsDir,
      targetProfileId: null, options: { synchronousSeal: true }, priorEffects: [], assertOriginal() {}, render: () => "# Diagnostic fixture\n" };
    try {
      await publishDiagnosticReport(publication);
      await publishDiagnosticReport({ ...publication, body: { ...body, runId: "run-normal", status: "VALID",
        verificationPassed: true, trustBoundaryViolated: false } });
      await publishDiagnosticReport({ ...publication, noSign: true, unsignedStore: true, body: { ...body, runId: "run-unsigned" } });
      expect(ledger.db.prepare("SELECT session_id FROM sessions WHERE session_id LIKE 'diagnostic-verdict-%'").pluck().all())
        .toEqual(["diagnostic-verdict-run-violation"]);
    } finally { ledger.close(); }
    const original = references(collect(workspace)).filter(row => row.id === body.runId);
    expect(original).toEqual([expect.objectContaining({ kind: "diagnostic", outcome: "violation" })]);
    rmSync(join(runsDir, `${body.runId}.json`));
    expect(references(collect(workspace)).filter(row => row.id === body.runId)).toEqual(original);
    const seal = vi.spyOn(liveSeals, "verifyLiveSessionSeal").mockReturnValue(false);
    try {
      const rejected = collect(workspace);
      expect(seal).toHaveBeenCalledWith(expect.objectContaining({ session_id: "diagnostic-verdict-run-violation" }),
        expect.stringMatching(/^[a-f0-9]{64}$/), expect.any(Array), { workspace, backend: "sqlite" });
      expect(references(rejected).map(row => row.id)).not.toContain(body.runId);
      expect(rejected.unverifiable).toContainEqual(expect.objectContaining({ kind: "diagnostic", id: body.runId }));
    } finally { seal.mockRestore(); }
    expect(references(collectValidationArtifacts({ workspace, agentId: "other", since: 0, now: Date.now() })).map(row => row.id)).not.toContain(body.runId);
  });

  it("reports a missing legacy diagnostic as unverifiable without interpreting the unsigned index status", () => {
    const workspace = newWorkspace();
    rmSync(writeDiagnostic(workspace, "legacy-violation", { violated: true }));
    const result = collect(workspace);
    expect(references(result).map(row => row.id)).not.toContain("legacy-violation");
    expect(result.unverifiable).toContainEqual(expect.objectContaining({ kind: "diagnostic", id: "legacy-violation" }));
  });
});
