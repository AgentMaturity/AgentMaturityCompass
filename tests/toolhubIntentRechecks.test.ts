import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YAML from "yaml";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import { signingKeyId } from "../src/keys/algorithmPolicy.js";
import { revokeKey, rotatePurposeKeys } from "../src/keys/purposeKeys.js";
import { getSigningPublicKeyPem } from "../src/keys/signingKeys.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { captureStudioToolhubIntentAuthority } from "../src/studio/toolhubIntentAuthority.js";
import { ToolHubService, type ToolIntentRequest } from "../src/toolhub/toolhubServer.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let workspace: string, service: ToolHubService, input: ToolIntentRequest;
const agentId = "default";
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-toolhub-current-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  service = new ToolHubService(workspace);
  input = { initiator: "operator", agentId, toolName: "process.spawn", args: { binary: "node", argv: ["-v"] }, requestedMode: "EXECUTE" };
});

afterEach(() => {
  service?.close();
  lockVault(workspace);
  closeSqlitePool(`ledger:${resolve(workspace)}:${join(workspace, ".amc", "evidence.sqlite")}`);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

async function duringIntent(change: () => void, error: RegExp): Promise<void> {
  let calls = 0;
  await expect(service.createIntentAsync(input, { beforePublish() {
    if (++calls === 2) change();
  } })).rejects.toThrow(error);
  expect(calls).toBe(2);
}

it("parses unchanged signed policies at most once across repeated intent checks", async () => {
  const parse = vi.spyOn(YAML, "parse");
  await duringIntent(() => { throw new Error("stop after repeated checks"); }, /stop after repeated checks/);
  for (const name of ["tools", "action-policy", "budgets"]) {
    const original = readFileSync(join(workspace, ".amc", name + ".yaml"), "utf8");
    expect(parse.mock.calls.filter(([source]) => source === original).length, name).toBeLessThanOrEqual(1);
  }
});

it("inspects policy, tools, budget and freezes once per gate, not once per check inside the gate", async () => {
  const inspect = vi.spyOn(service as unknown as { inspectIntentContext(input: ToolIntentRequest): unknown }, "inspectIntentContext");
  let asked = 0;
  const { response } = await service.createIntentAsync(input, { beforePublish() { asked++; } });
  expect(response.approvalRequired).toBe(true);
  expect(asked).toBeGreaterThan(20);
  // One first look, then one per gate.
  expect(inspect.mock.calls.length).toBeLessThanOrEqual(asked + 1);
});

it("refuses a changed public key between checks", async () => {
  await duringIntent(() => {
    writeFileSync(join(workspace, ".amc/keys/config-signature.pub"), getSigningPublicKeyPem(workspace, "ledger-row"));
  }, /key set|keyset|eligibility changed|not bound/i);
});

it("rechecks revocation of an admitted historical policy signer with unchanged policy bytes", async () => {
  const old = signingKeyId(getSigningPublicKeyPem(workspace, "config-signature"))!;
  rotatePurposeKeys({ workspace, purposes: ["config-signature", "artifact-seal", "revocation-list"] });
  expect(loadVerifiedToolsConfigSnapshot(workspace).signatureValid).toBe(true);
  await duringIntent(() => { revokeKey(workspace, "config-signature", old, "key-compromise"); }, /eligibility changed/);
  expect(loadVerifiedToolsConfigSnapshot(workspace).signatureValid).toBe(false);
});

it("refuses a changed Studio workspace on the same authenticated request", async () => {
  const options = { workspace, token: randomUUID() };
  const req = new IncomingMessage(new Socket());
  req.method = "POST";
  req.url = "/toolhub/intent";
  req.headers["x-amc-admin-token"] = options.token;
  req.headers["x-amc-lease"] = issueLeaseForCli({ workspace, agentId, ttl: "60m", scopes: "toolhub:intent",
    routes: "/openai", models: "*", rpm: 100, tpm: 100_000, maxCostUsdPerDay: null }).token;
  const actor = captureStudioToolhubIntentAuthority(req, options, agentId, { isAdmin: true, agentId: null, userId: "bootstrap-admin" });
  let calls = 0;
  await expect(service.createIntentAsync(input, { beforePublish() {
    if (++calls === 2) options.workspace = join(workspace, "another");
    actor();
  } })).rejects.toThrow(/request authority changed/);
  expect(calls).toBe(2);
});

it("refuses a change of requested mode", async () => {
  await duringIntent(() => { input.requestedMode = "SIMULATE"; }, /input or no-sign choice changed/);
});

it("refuses a change to unsigned mode", async () => {
  await duringIntent(() => { vi.stubEnv("AMC_NO_SIGN", "1"); }, /input or no-sign choice changed/);
});

it("refuses a new signed freeze before publication", async () => {
  await duringIntent(() => {
    createFreezeIncident({ workspace, agentId, ruleId: "incident", previousRunId: "first", currentRunId: "second",
      deltas: { overallDrop: 1, correlationDrop: 0, integrityDrop: 0, maxLayerDrop: 0 },
      actionClasses: ["WRITE_HIGH"], reason: "stop pending investigation" });
  }, /eligibility changed/);
});

it("refuses a same-length sidecar edit in place during the request", async () => {
  await duringIntent(() => {
    const path = join(workspace, ".amc/tools.yaml.sig");
    const original = readFileSync(path);
    original[0] = 32;
    writeFileSync(path, original);
  }, /original approval input bytes or read classification changed/);
});

it("does not expose a shared mutable copy of verified policy data", () => {
  const first = loadVerifiedToolsConfigSnapshot(workspace).config!;
  const second = loadVerifiedToolsConfigSnapshot(workspace).config!;
  const count = second.tools.allowedTools.length;
  expect(count > 0).toBe(true);
  first.tools.allowedTools.length = 0;
  second.tools.allowedTools.length = 0;
  expect(loadVerifiedToolsConfigSnapshot(workspace).config!.tools.allowedTools.length).toBe(count);
});
