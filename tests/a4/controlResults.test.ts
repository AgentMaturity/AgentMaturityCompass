import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { conformanceView, controlResultsNow, recordControlResults } from "../../src/a4/a4Conformance.js";
import type { A4ReadinessState } from "../../src/a4/a4Readiness.js";
import { compilePlan } from "../../src/catalog/compiler/compile.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { operatorTrustHome } from "../helpers/trustContext.js";
import { setMode } from "../../src/mode/mode.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { AS_OF, createCompilerFixture } from "../catalog/compiler/helpers.js";

const now = Date.parse(AS_OF), projectId = "a4p_" + "a".repeat(32);
let workspace: string, fixture: ReturnType<typeof createCompilerFixture>;
beforeEach(() => {
  fixture = createCompilerFixture();
  workspace = mkdtempSync(join(tmpdir(), "amc-control-review-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-control-review");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  fixture.cleanup();
  rmSync(workspace, { recursive: true, force: true });
});

function review() {
  const { catalog, profile } = fixture;
  const plan = compilePlan({ catalog, profile, asOf: AS_OF });
  const conformance = recordControlResults({ workspace, projectId, workspaceId: profile.deployment.workspaceId, agentId: "default",
    plan, catalog, windowStartTs: now - 3600000, now });
  const revision = { revision_no: 1, stage: "adapt", spec_digest: "1".repeat(64),
    spec_json: JSON.stringify({ plan, review: { conformance } }) };
  const state: A4ReadinessState = {
    project: { revision_no: 1 } as A4ReadinessState["project"],
    revisions: [revision as A4ReadinessState["revisions"][number]],
    chain: [], members: [], gates: [], decisions: [], refs: [], effects: []
  };
  return { conformance, state, statement: () => conformanceView(workspace, state, "adapt", now, () => []) };
}

test("agent mode refuses to sign an Adapt review before creating its results directory", () => {
  setMode(workspace, "agent");
  expect(review).toThrow("The control results could not be signed");
  expect(existsSync(join(workspace, "a4-projects", projectId, "control-results"))).toBe(false);
});

test("the Adapt statement shows the signed control counts and every reviewed control", () => {
  const { conformance, statement } = review();
  expect(conformance.verified).toBe(true);
  expect(conformance.controls.length).toBeGreaterThan(0);
  const shown = statement();
  expect(shown.counts).toEqual(conformance.counts);
  expect(shown.controls.map(c => c.controlId)).toEqual(conformance.controls.map(c => c.controlId));
});

test.each([
  ["missing", "CONTROL_RESULTS_MISSING"], ["changed", "CONTROL_RESULTS_CHANGED"],
  ["incomplete signature", "CONTROL_RESULTS_SIGNATURE_INVALID"],
  ["unsigned", "CONTROL_RESULTS_UNSIGNED"], ["unreadable signature", "CONTROL_RESULTS_SIGNATURE_INVALID"]
])("the Adapt statement explains why the control results cannot be verified (%s)", (kind, reason) => {
  const { conformance, state, statement } = review();
  expect(controlResultsNow(workspace, state)).toEqual({ status: "verified", reason: null });
  const path = join(workspace, conformance.resultsPath);
  if (kind === "missing") renameSync(path, path + ".saved");
  if (kind === "changed") writeFileSync(path, "[]");
  if (kind === "unsigned") renameSync(path + ".sig", path + ".saved");
  if (kind === "incomplete signature") writeFileSync(path + ".sig", "{}");
  if (kind === "unreadable signature") writeFileSync(path + ".sig", "{");
  expect(controlResultsNow(workspace, state)).toEqual({ status: "failed", reason });
  const shown = statement();
  expect(shown.controls.length).toBeGreaterThan(0);
  for (const control of shown.controls) expect(control).toMatchObject({ evidence: "untrusted", result: "not_evaluated", notEvaluatedReason: reason });
});

test("a trust list that pins only the monitor leaves the Adapt signer unconfirmed", () => {
  const { state, statement } = review();
  const home = operatorTrustHome([{ publicKeyPem: getPublicKeyPem(workspace, "monitor"), purposes: ["ledger-row"] }]);
  vi.stubEnv("AMC_HOME", home);
  try {
    expect(controlResultsNow(workspace, state)).toEqual({ status: "not_evaluated", reason: "ISSUER_NOT_PINNED" });
    expect(statement().controls).toContainEqual(expect.objectContaining({ result: "not_evaluated", notEvaluatedReason: "ISSUER_NOT_PINNED" }));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test.each(["aspire", "activate"] as const)("the %s statement does not borrow another stage's control counts", stage => {
  const { state } = review();
  const shown = conformanceView(workspace, state, stage, now, () => []);
  expect(shown.planDigest).toBeNull();
  expect(shown.controls).toEqual([]);
  expect(shown.counts).toEqual({ pass: 0, fail: 0, not_applicable: 0, not_evaluated: 0, unresolved: 0 });
});

test("before the first revision no control results are available", () => {
  const { state } = review();
  const empty = { ...state, revisions: [] };
  expect(controlResultsNow(workspace, empty)).toBeNull();
  expect(conformanceView(workspace, empty, "adapt", now, () => []).claimBoundary).toContain("No compiled plan");
});
