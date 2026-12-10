import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YAML from "yaml";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { getPurposeKeyHistory } from "../src/keys/signingKeys.js";
import { inlinePlaintextOrNull } from "../src/ledger/encryption/ledgerCipher.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyReceipt } from "../src/receipts/receipt.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import * as fsExecutors from "../src/toolhub/toolhubExecutors/fs.js";
import * as validators from "../src/toolhub/toolhubValidators.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import * as writes from "../src/tools/builtin/fsWritePrimitives.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";

const agentId = "file-dispatch-agent";
let root: string, workspace: string, service: ToolHubService;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolhub-fs-dispatch-")));
  workspace = join(root, "project");
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("AMC_HOME", join(root, "home", ".amc"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "file-dispatch-fixture-only");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initApprovalPolicy(workspace);
  initBudgets(workspace, agentId);
  permitAgentActions(workspace, agentId);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  mkdirSync(join(workspace, "workspace", "output"), { recursive: true });
  service = new ToolHubService(workspace);
});

afterEach(() => {
  service?.close();
  lockVault(workspace);
  closeSqlitePool(`ledger:${resolve(workspace)}:${join(workspace, ".amc", "evidence.sqlite")}`);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function intent(toolName: string, args: Record<string, unknown>) {
  return service.createIntent({ initiator: "fixture-operator", agentId, toolName, args, requestedMode: "EXECUTE" });
}

function signedEvidence(intentId: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const keys = getPurposeKeyHistory(workspace, "receipt");
    const events = ledger.getEventsBetween(0, Date.now()).filter(row =>
      (row.event_type === "tool_action" || row.event_type === "tool_result") && JSON.parse(row.meta_json).intentId === intentId);
    expect(events.map(row => row.event_type)).toEqual(["tool_action", "tool_result"]);
    return events.map(row => {
      const { receipt } = JSON.parse(row.meta_json) as { receipt: string };
      const body = inlinePlaintextOrNull(workspace, row.id, row.payload_inline!)!;
      expect(verifyReceipt(receipt, keys)).toMatchObject({ ok: true, payload: {
        agentId, kind: row.event_type, event_hash: row.event_hash, body_sha256: sha256Hex(body), session_id: row.session_id
      } });
      return { receipt, body: JSON.parse(body) };
    });
  } finally { ledger.close(); }
}

it("executes a read through an allowed alias and signs the requested path and returned bytes", async () => {
  const name = "workspace/read-alias/reference.txt";
  const directory = join(workspace, "workspace", "output");
  writeFileSync(join(directory, "reference.txt"), "éclair");
  symlinkSync(directory, join(workspace, "workspace", "read-alias"), "junction");
  const args = { path: name, maxBytes: 2 };
  const created = await service.createIntentAsync({ initiator: "fixture-operator", agentId, toolName: "fs.read", args, requestedMode: "EXECUTE" });
  created.assertCurrent();
  const request = created.response;
  expect(request).toMatchObject({ allowed: true, effectiveMode: "EXECUTE", approvalRequired: false });
  const execution = await service.executeIntent({ intentId: request.intentId });
  const expected = { output: "é", bytes: 2 };
  expect(execution.result).toEqual(expected);
  const [action, result] = signedEvidence(request.intentId);
  expect([execution.actionReceipt, execution.resultReceipt]).toEqual([action!.receipt, result!.receipt]);
  expect(action!.body.args).toEqual(args);
  expect(result!.body).toMatchObject({ result: expected, simulated: false, success: true });
});

it.each([200_000, 40_000])("returns a %i-byte read intact and signs a compact result when its JSON exceeds the cap", async byteCount => {
  const path = "workspace/output/large.txt";
  const output = '"'.repeat(byteCount); // JSON escaping can exceed the cap even when the file does not.
  writeFileSync(join(workspace, path), output);
  const request = intent("fs.read", { path });
  const execution = await service.executeIntent({ intentId: request.intentId });
  expect(execution.result).toEqual({ output, bytes: byteCount });
  const [action, result] = signedEvidence(request.intentId);
  expect([execution.actionReceipt, execution.resultReceipt]).toEqual([action!.receipt, result!.receipt]);
  const redactedPayload = JSON.stringify({ ...result!.body, result: execution.result });
  expect(result!.body).toMatchObject({ success: true, state: "completed", result: {
    bytes: byteCount, outputOmitted: true, redactedPayloadBytes: Buffer.byteLength(redactedPayload), redactedPayloadSha256: sha256Hex(redactedPayload)
  } });
  expect(result!.body.result).not.toHaveProperty("output");
});

it("keeps the host path out of a missing read error and its signed result", async () => {
  const path = "workspace/output/missing.txt";
  const request = intent("fs.read", { path });
  const message = `ToolHub could not read ${JSON.stringify(relative(workspace, join(workspace, path)))} (ENOENT).`;
  await expect(service.executeIntent({ intentId: request.intentId })).rejects.toMatchObject({ code: "ENOENT", message });
  const [, result] = signedEvidence(request.intentId);
  expect(result!.body).toMatchObject({ success: false, reasonCode: "definite_failure", result: { error: message } });
  expect(JSON.stringify(result!.body)).not.toContain(JSON.stringify(workspace).slice(1, -1));
});

it("signs the exact approved write request and result and writes the UTF-8 bytes", async () => {
  const args = { path: "workspace/output/created.txt", content: "é\n" };
  const created = await service.createIntentAsync({ initiator: "fixture-operator", agentId, toolName: "fs.write", args, requestedMode: "EXECUTE" });
  created.assertCurrent();
  const request = created.response;
  expect(request).toMatchObject({ allowed: true, effectiveMode: "EXECUTE", approvalRequired: true });
  const approvalId = request.approvalRequestId!;
  expect(service.listPendingIntents()).toContainEqual(expect.objectContaining({ intentId: request.intentId, approvalRequestId: approvalId }));
  decideApprovalForIntent({ workspace, agentId, approvalId, decision: "APPROVED", mode: "EXECUTE",
    reviewerAuthentication: "authenticated", reason: "fixture write", userId: "fixture-owner", username: "fixture-owner", userRoles: ["OWNER"] });
  const execution = await service.executeIntent({ intentId: request.intentId, approvalRequestId: approvalId });
  const target = join(workspace, args.path);
  const expected = { output: `WROTE ${target}`, bytes: 3 };
  expect(execution.result).toEqual(expected);
  expect(readFileSync(target)).toEqual(Buffer.from(args.content));
  expect(service.getExecution(execution.executionId)?.result).toEqual(expected);
  expect(service.listRecentExecutions().map(record => record.executionId)).toContain(execution.executionId);
  const [action, result] = signedEvidence(request.intentId);
  expect([execution.actionReceipt, execution.resultReceipt]).toEqual([action!.receipt, result!.receipt]);
  expect(action!.body).toMatchObject({ approvalId, args });
  expect(result!.body).toMatchObject({ approvalId, result: expected, simulated: false, success: true });
});

it.each(["fs.read", "fs.write"] as const)("signs an unjournaled %s failure and rethrows the original error", async tool => {
  // Isolate the unjournaled path under a signed fixture policy.
  const policy = defaultApprovalPolicy();
  policy.approvalPolicy.actionClasses.WRITE_LOW!.requiredApprovals = 0;
  initApprovalPolicy(workspace, policy);
  const args = { path: "workspace/output/existing.txt", ...(tool === "fs.write" ? { content: "planned" } : {}) };
  writeFileSync(join(workspace, args.path), "unchanged");
  const request = intent(tool, args);
  expect(request).toMatchObject({ allowed: true, effectiveMode: "EXECUTE", approvalRequired: false });
  const error = new Error(tool === "fs.read" ? "fixture read refusal" : "fixture ambiguous write");
  const spy = vi.spyOn(fsExecutors, tool === "fs.read" ? "executeFsRead" : "executeFsWrite").mockImplementationOnce(() => { throw error; });
  await expect(service.executeIntent({ intentId: request.intentId })).rejects.toBe(error);
  expect(spy).toHaveBeenCalledOnce();
  const [, result] = signedEvidence(request.intentId);
  expect(result!.body).toMatchObject(tool === "fs.read"
    ? { success: false, state: "completed", effect: "not_applied", reasonCode: "definite_failure", result: { error: error.message } }
    : { success: null, state: "outcome_unknown", effect: null, reasonCode: "body_threw_ambiguous", result: { error: error.message } });
});

it.each(["different root", "outside root"])("refuses an inconsistent physical binding (%s) before dispatch", async scenario => {
  const path = "workspace/reference.txt";
  const request = intent("fs.read", { path });
  const full = join(workspace, path);
  vi.spyOn(validators, "pathAllowedByPatterns").mockReturnValueOnce({
    ok: true, resolvedPath: full, checkedPath: scenario === "different root" ? full : join(root, "home", "fixture"),
    checkedRoot: scenario === "different root" ? join(workspace, "workspace", "output") : workspace
  });
  const executor = vi.spyOn(fsExecutors, "executeFsRead").mockReturnValueOnce({ output: "fixture", bytes: 7 });
  const result = await service.executeIntent({ intentId: request.intentId });
  expect(result).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
  expect(executor).not.toHaveBeenCalled();
});

it.each([
  { label: "absent", code: undefined },
  { label: "valid", code: "EACCES" },
  { label: "invalid", code: "EACCES\nprivate" }
])("audits an identity lookup refusal with only its safe code ($label)", async ({ code }) => {
  const path = "workspace/reference.txt";
  const request = intent("fs.read", { path });
  vi.spyOn(writes, "pinnedWorkspaceRoot").mockImplementationOnce(() => {
    throw Object.assign(new Error(`could not inspect ${join(root, "private")}`), { code });
  });
  const result = await service.executeIntent({ intentId: request.intentId });
  expect(result).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
  const message = code === "EACCES" ? "Could not verify the ToolHub file identity (EACCES)." : "Could not verify the ToolHub file identity.";
  expect(result.reasons).toContain(message);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const audit = ledger.getEventsBetween(0, Date.now()).filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json))
      .find(row => row.intentId === request.intentId && row.auditType === "TOOLHUB_BYPASS_ATTEMPTED");
    expect(audit?.message).toBe(message);
  } finally { ledger.close(); }
});

it("preserves the signed path rules, result receipts and output for simulated file calls", async () => {
  const config = validators.loadToolsConfig(workspace);
  const denied = "./workspace/output/private.txt";
  const allowedTools = config.tools.allowedTools.map(tool => tool.name === "fs.read"
    ? { ...tool, deny: { ...tool.deny, paths: [...(tool.deny?.paths ?? []), denied] } } : tool);
  const prepared = await validators.prepareToolsConfigPair(workspace, Buffer.from(YAML.stringify({ tools: { ...config.tools, allowedTools } })));
  prepared.assertCurrent();
  prepared.publish();
  expect(validators.listAllowedTools(workspace)).toEqual(allowedTools);
  const path = "workspace/output/note.txt", full = join(workspace, path);
  for (const [name, args, output] of [
    ["fs.read", { path, maxBytes: 2 }, `SIMULATE fs.read ${full} (maxBytes=2)`],
    ["fs.write", { path, content: "é" }, `SIMULATE fs.write ${full} (2 bytes)`]
  ] as const) {
    const request = service.createIntent({ initiator: "fixture-operator", agentId, toolName: name, args, requestedMode: "SIMULATE" });
    expect(service.intentAgentId(request.intentId)).toBe(agentId);
    expect(service.intent(request.intentId)?.request.args).toEqual(args);
    const execution = await service.executeIntent({ intentId: request.intentId });
    expect(execution.result).toEqual({ output, bytes: 0 });
    expect(signedEvidence(request.intentId)[1]?.receipt).toBe(execution.resultReceipt);
  }
  const refused = await service.executeIntent({ intentId: intent("fs.read", { path: denied }).intentId });
  expect(refused.result.auditType).toBe("TOOLHUB_BYPASS_ATTEMPTED");
  expect(refused.reasons).toContain(`path '${denied}' blocked by denylist`);
  expect(existsSync(full)).toBe(false);
  prepared.assertCurrent();
});

it("keeps non-file SIMULATE dispatch independent of the checked file binding", async () => {
  for (const [name, args, expected] of [
    ["git.status", {}, { stdout: "SIMULATE git status --porcelain", code: 0 }],
    ["http.fetch", { url: "https://api.github.com/", method: "POST", body: "ok", headers: { accept: "text/plain" } },
      { body: "SIMULATE http.fetch POST https://api.github.com/", status: 200 }]
  ] as const) {
    const request = service.createIntent({ initiator: "fixture-operator", agentId, toolName: name, args, requestedMode: "SIMULATE" });
    const execution = await service.executeIntent({ intentId: request.intentId });
    expect(execution.effectiveMode).toBe("SIMULATE");
    expect(execution.result).toMatchObject(expected);
  }
});

it("HL-06 round 2: with contentGuard on, an approved EXECUTE fs.write whose content is an array holding a key is refused and writes nothing", async () => {
  const write = async (file: string) => {
    const args = { path: `workspace/output/${file}`, content: ["k = \"AKIA" + "IOSFODNN7EXAMPLE\";"] };
    const created = await service.createIntentAsync({ initiator: "fixture-operator", agentId, toolName: "fs.write", args, requestedMode: "EXECUTE" });
    created.assertCurrent();
    const request = created.response;
    if (!request.allowed) return { request, landed: existsSync(join(workspace, args.path)) };
    decideApprovalForIntent({ workspace, agentId, approvalId: request.approvalRequestId!, decision: "APPROVED", mode: "EXECUTE",
      reviewerAuthentication: "authenticated", reason: "fixture write", userId: "fixture-owner", username: "fixture-owner", userRoles: ["OWNER"] });
    await service.executeIntent({ intentId: request.intentId, approvalRequestId: request.approvalRequestId! });
    return { request, landed: existsSync(join(workspace, args.path)) };
  };
  const tools = validators.loadToolsConfig(workspace).tools;
  validators.initToolsConfig(workspace, { tools: { ...tools, version: 3 } });
  const control = await write("control.ts");
  expect(control.landed, "the control: guard off, EXECUTE writes String(content)").toBe(true);
  validators.initToolsConfig(workspace, { tools: { ...tools, version: 3, contentGuard: { secrets: "refuse" } } });
  const refused = await write("keyed.ts");
  expect(refused.landed).toBe(false);
  expect(refused.request.allowed).toBe(false);
  expect(JSON.stringify(refused.request)).toContain("write-content: The new content holds what looks like a secret (aws_key, line 1 of the content)");
});
