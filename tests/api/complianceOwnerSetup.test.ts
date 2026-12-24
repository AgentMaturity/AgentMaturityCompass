import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleComplianceRoute } from "../../src/api/complianceRouter.js";
import { approvalPolicyPath, verifyApprovalPolicySignature } from "../../src/approvals/approvalPolicyEngine.js";
import { driftSetupStatus } from "../../src/drift/alerts.js";
import { actionPolicyPath } from "../../src/governor/actionPolicyEngine.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";
import { callRoute } from "../helpers/routeCall.js";

const LOADED_MS = 120_000;
let workspace: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  workspace = memoryWorkspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
}, LOADED_MS);
afterEach(() => { vi.unstubAllGlobals(); lockVault(workspace); cleanupMemoryFixtures(); });

const post = (path: string, body: unknown, owner = "fixture-owner") =>
  callRoute((url, method, req, res) => handleComplianceRoute(url, method, req, res, workspace, () => true, owner),
    workspace, "POST", "/api/v1/policy/" + path, body);

test("first drift rules belong to the reviewing owner and cannot overwrite a signed setup", async () => {
  const path = "drift/init", preset = "local-score-v1";
  expect(await post(path, { preset }, "")).toMatchObject({ status: 403 });
  expect(await post(path, { preset, channels: [] })).toMatchObject({ status: 400 });
  const view = await post(path, { preset });
  expect(view).toMatchObject({ status: 200, json: { data: { saved: false } } });
  const approve = view.json?.data.digest as string;
  expect(await post(path, { preset, approve }, "different-owner")).toMatchObject({ status: 409 });
  expect(await post(path, { preset, approve })).toMatchObject({ status: 201, json: { data: { saved: true } } });
  expect(driftSetupStatus(workspace)).toBe("local");
  expect(await post(path, { preset, approve })).toMatchObject({ status: 409 });
}, LOADED_MS);

test("approval setup signs once and a second setup leaves the signature valid", async () => {
  const path = "approval/init";
  expect(await post(path, { overwrite: true })).toMatchObject({ status: 400 });
  expect(await post(path, {})).toMatchObject({ status: 201, json: { data: { path: expect.any(String), sigPath: expect.any(String) } } });
  expect(await post(path, {})).toMatchObject({ status: 409, json: { code: "APPROVAL_SETUP_CONFLICT" } });
  expect(verifyApprovalPolicySignature(workspace).valid).toBe(true);
}, LOADED_MS);

test("invalid source filters fail locally, before any source can be checked", async () => {
  const path = "/api/v1/compliance/regulatory/", asked = vi.fn(async () => { throw new Error("offline"); });
  vi.stubGlobal("fetch", asked);
  const invalid = "Choose a listed framework and a valid review filter.";
  expect(await callRoute(handleComplianceRoute, workspace, "GET", path + "changes?framework=absent"))
    .toMatchObject({ status: 400, json: { error: invalid } });
  expect(await callRoute(handleComplianceRoute, workspace, "GET", path + "changes?severity=x&severity=y"))
    .toMatchObject({ status: 400, json: { error: "Send each source filter once." } });
  expect(await callRoute(handleComplianceRoute, workspace, "POST", path + "check", { framework: "absent" }))
    .toMatchObject({ status: 400, json: { error: invalid } });
  expect(await callRoute(handleComplianceRoute, workspace, "POST", path + "check?framework=absent", {}))
    .toMatchObject({ status: 400, json: { error: "Use the request body to choose a framework." } });
  expect(asked).not.toHaveBeenCalled();
  // The same address without a wrong filter does ask the sources.
  await callRoute(handleComplianceRoute, workspace, "POST", path + "check", {});
  expect(asked).toHaveBeenCalled();
}, LOADED_MS);

test("invalid evidence logic and scope templates give a specific input error without applying changes", async () => {
  // An accepted template or logic rewrites these two signed files.
  const rules = () => [actionPolicyPath(workspace), approvalPolicyPath(workspace)].flatMap(path => [path, path + ".sig"])
    .map(path => existsSync(path) ? readFileSync(path, "utf8") : null);
  const before = rules();
  expect(before.slice(0, 2)).toEqual([expect.any(String), expect.any(String)]);
  for (const action of ["compile", "apply"]) {
    for (const kind of ["scope-templates", "action/evidence-logic"])
      expect(await post(kind + "/" + action, { extra: true })).toMatchObject({ status: 400, json: { error: expect.stringContaining(kind === "scope-templates" ? "INVALID_REQUEST" : "LOGIC_INVALID") } });
  }
  expect(rules()).toEqual(before);
  const path = "/api/v1/policy/action/evidence-logic";
  expect(await callRoute(handleComplianceRoute, workspace, "GET", path)).toMatchObject({ status: 400,
    json: { error: expect.stringContaining("actionClass query parameter is required") } });
  expect(await callRoute(handleComplianceRoute, workspace, "GET", path + "?actionClass=UNKNOWN")).toMatchObject({ status: 400 });
}, LOADED_MS);
