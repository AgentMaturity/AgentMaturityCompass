import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { issuanceChecks, issuanceContext, verifyLedgerForIssuance } from "../src/ledger/issuanceVerification.js";
import { ledgerIssuanceVerdict, MONITOR_PIN_STEP } from "../src/ledger/ledgerIssuanceVerdict.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const roots: string[] = [];
let workspace = "";

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "amc-issuance-"));
  roots.push(root);
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "issuance-verification-fixture");
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => {
  removeLayer();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("issuers verify the live store under the operator's trust context", () => {
  it("a brand-new workspace whose monitor key nobody pinned gets no verified verdict, and the refusal names the pin step", () => {
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.ok).toBe(false);
    expect(verdict.notClean).toBe("monitor-key-not-pinned");
    expect(verdict.errors.join("\n")).toContain(MONITOR_PIN_STEP.slice(0, 60));
  });

  it("the same workspace issues once the operator pins its monitor key", () => {
    pinWorkspaceMonitor(workspace);
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.errors).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  it("a pin recorded for another key (a replaced monitor key) refuses", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join("\n")).toContain("does not match the expected");
  });

  it("workspace self-trust never counts as a pin", () => {
    const self = ledgerIssuanceVerdict(verifyLedgerIntegrity(workspace, { headAnchor: true, trust: workspaceSelfTrust(workspace) }));
    expect(self.ok).toBe(false);
    expect(self.notClean).toBe("monitor-key-not-pinned");
  });
});

describe("the issuance setting (M2-2)", () => {
  const config = (body: string) => writeFileSync(join(workspace, ".amc", "amc.config.yaml"), body);

  it("defaults to no strict checks", () => {
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: false, requireSealCheck: false });
  });

  it("the workspace config can require both; requiring needs no signature", () => {
    config("issuance:\n  requireHeadAnchor: true\n  requireSealCheck: true\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("an unparsable issuance block requires both", () => {
    config("issuance:\n  requireHeadAnchor: maybe\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("a config whose signature no longer verifies cannot lower the requirement", () => {
    writeFileSync(join(workspace, ".amc", "amc.config.yaml.sig"), "{\"not\":\"a signature\"}");
    config("issuance:\n  requireHeadAnchor: false\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("the organisation floor requires a check the workspace does not", () => {
    installLayer({ issuance: { requireSealCheck: true } });
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: false, requireSealCheck: true });
  });

  it("a required head anchor this machine cannot check refuses, named; a matched one issues", () => {
    pinWorkspaceMonitor(workspace);
    const strict = { ...issuanceContext(workspace), checks: { requireHeadAnchor: true } };
    expect(verifyLedgerForIssuance(workspace, strict).ok).toBe(true);
    vi.stubEnv("AMC_HOME", join(workspace, "..", "another-machine")); // a machine with no record of where this evidence ended
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(workspace, "..", "another-machine", "checkpoints"));
    const verdict = verifyLedgerForIssuance(workspace, strict);
    expect(verdict.headAnchor?.checked).toBe(false);
    expect(verdict.notClean).toBe("head-anchor-unavailable");
    expect(verifyLedgerForIssuance(workspace, { ...strict, checks: {} }).ok).toBe(true);
  });
});
