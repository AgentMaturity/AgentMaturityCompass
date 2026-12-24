import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { fixtureSessionCookie } from "./helpers/ownerFactor.js";
import { approvalPolicyPath, defaultApprovalPolicy, initApprovalPolicy, loadVerifiedApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";
import { setMode } from "../src/mode/mode.js";

const workspace = mkdtempSync(join(tmpdir(), "house-approval-"));
const path = "/api/v1/policy/approval/edit";
let api: Awaited<ReturnType<typeof startStudioApiServer>>, headers: Record<string,string>;
beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const password = randomUUID();
  initUsersConfig({ workspace, username: "ada", password });
  initApprovalPolicy(workspace);
  api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  const cookie = await fixtureSessionCookie(workspace, api.url, "ada", password);
  const me = await (await fetch(api.url + "/auth/me", { headers: { cookie } })).json() as { nativeCsrfToken: string };
  headers = { cookie, origin: new URL(api.url).origin, "content-type": "application/json", "x-amc-native-intent": "task-workspace-v1",
    "x-amc-native-csrf": me.nativeCsrfToken };
}, 60000);
afterAll(async () => { await api?.close(); vi.unstubAllEnvs(); });
async function edit(body: unknown) {
  const response = await fetch(api.url + path, { method: "POST", body: JSON.stringify(body), headers });
  return { status: response.status, ...await response.json() as { data?: { previewDigest: string; weaker: string[] }; code?: string } };
}

test("an owner changes no rule while AMC runs for agents, and reads what to do", async () => {
  const { digest: expectedDigest } = loadVerifiedApprovalPolicy(workspace);
  const change = { actionClass: "DEPLOY", requiredApprovals: 2, rolesAllowed: ["APPROVER"], ttlMinutes: 30, expectedDigest };
  const { data } = await edit(change);
  const refused = { status: 403, code: "AGENT_MODE", error: "AMC is running for agents. Open it in owner mode." };
  setMode(workspace, "agent");
  try {
    expect(await edit(change)).toMatchObject(refused);
    expect(await edit({ ...change, confirmDigest: data!.previewDigest, confirmWeaker: true })).toMatchObject(refused);
  } finally {
    setMode(workspace, "owner");
  }
  expect(loadVerifiedApprovalPolicy(workspace).digest).toBe(expectedDigest);
}, 60000);

test("an owner previews one class, cannot weaken a quorum, and must confirm the exact change", async () => {
  const { policy, digest: expectedDigest } = loadVerifiedApprovalPolicy(workspace);
  const change = { actionClass: "DEPLOY", requiredApprovals: 2, rolesAllowed: ["APPROVER"], ttlMinutes: 30, expectedDigest };
  for (const actionClass of ACTION_CLASSES) {
    const requiredApprovals = policy!.approvalPolicy.actionClasses[actionClass]!.requiredApprovals;
    if (requiredApprovals) expect(await edit({ ...change, actionClass, requiredApprovals: requiredApprovals - 1 }))
      .toMatchObject({ status: 409, code: "APPROVAL_FLOOR" });
  }
  expect((await edit({ ...change, requireDistinctUsers: false })).status).toBe(400);
  expect((await edit({ ...change, rolesAllowed: ["AGENT"] })).status).toBe(400);
  expect(await edit({ ...change, actionClass: "SECURITY" })).toMatchObject({ code: "APPROVAL_FLOOR" });
  const preview = await edit(change);
  expect(preview.status).toBe(200);
  expect(preview.data!.weaker.join(" ")).toContain("30");
  const save = { ...change, confirmDigest: preview.data!.previewDigest };
  expect(await edit(save)).toMatchObject({ status: 409, code: "CONFIRM_WEAKER" });
  expect(await edit({ ...save, ttlMinutes: 31, confirmWeaker: true })).toMatchObject({ status: 409, code: "RULES_CHANGED" });
  expect(loadVerifiedApprovalPolicy(workspace).digest).toBe(expectedDigest);
  expect(await edit({ ...save, confirmWeaker: true })).toMatchObject({ status: 200, data: { applied: true, auditEventId: expect.any(String) } });
  const after = loadVerifiedApprovalPolicy(workspace);
  expect(after.policy!.approvalPolicy.actionClasses.DEPLOY).toEqual({ ...policy!.approvalPolicy.actionClasses.DEPLOY,
    ttlMinutes: 30, rolesAllowed: ["APPROVER"] });
  expect(await edit({ ...save, confirmWeaker: true })).toMatchObject({ status: 409, code: "RULES_CHANGED" });
  const low = { ...change, actionClass: "WRITE_LOW", ttlMinutes: 30, expectedDigest: after.digest };
  const next = await edit(low);
  expect(next.status).toBe(200);
  expect(await edit({ ...low, confirmDigest: next.data!.previewDigest })).toMatchObject({ status: 200 });
  const updated = loadVerifiedApprovalPolicy(workspace);
  expect(updated.policy!.approvalPolicy.actionClasses.WRITE_LOW!.requireDistinctUsers).toBe(true);
  expect(await edit({ ...low, expectedDigest: updated.digest, requiredApprovals: 1 })).toMatchObject({ code: "APPROVAL_FLOOR" });
  appendFileSync(approvalPolicyPath(workspace), "\n");
  expect(await edit({ ...low, expectedDigest: updated.digest })).toMatchObject({ status: 409, code: "RULES_CHANGED" });
}, 60000);

test("another number for bigger changes ends the rule that one yes is enough for a command", async () => {
  const policy = defaultApprovalPolicy(), rule = policy.approvalPolicy.actionClasses.WRITE_HIGH!;
  initApprovalPolicy(workspace, { approvalPolicy: { ...policy.approvalPolicy, actionClasses: { ...policy.approvalPolicy.actionClasses, WRITE_HIGH: { ...rule, ownYesFor: ["bash"] } } } });
  for (const requiredApprovals of [2, 3]) {
    const { digest: expectedDigest } = loadVerifiedApprovalPolicy(workspace);
    const change = { actionClass: "WRITE_HIGH", requiredApprovals, rolesAllowed: rule.rolesAllowed, ttlMinutes: rule.ttlMinutes - requiredApprovals, expectedDigest };
    const preview = await edit(change);
    expect(await edit({ ...change, confirmDigest: preview.data!.previewDigest, confirmWeaker: true })).toMatchObject({ status: 200, data: { applied: true } });
    expect(loadVerifiedApprovalPolicy(workspace).policy!.approvalPolicy.actionClasses.WRITE_HIGH!.ownYesFor).toEqual(requiredApprovals === 2 ? ["bash"] : undefined);
  }
}, 60000);
