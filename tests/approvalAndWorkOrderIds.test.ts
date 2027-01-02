import { copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createApprovalRequest, loadApproval } from "../src/approvals/approvalStore.js";
import { createApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { loadApprovalConsumed, loadApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import {
  createWorkOrder, latestActiveWorkOrder, listWorkOrders, loadWorkOrder, verifyWorkOrder, WorkOrderBindingError
} from "../src/workorders/workorderEngine.js";
import { enc, idLeadingTo, storeIdFixture } from "./helpers/storeIdFixture.js";

// An approval or work order is read from the folder of the agent that was asked for, and it must name that agent and
// that id itself. The ids that lead elsewhere are built from real folders, so this file holds none that could be pasted.
const fixture = storeIdFixture();
afterEach(() => fixture.cleanUp());

const order = (workspace: string, agentId: string) => createWorkOrder({
  workspace, agentId, title: `Order of ${agentId}`, description: "Read one file.", riskTier: "low",
  requestedMode: "SIMULATE", allowedActionClasses: ["READ_ONLY"]
});
const withoutExtension = (file: string) => file.slice(0, -".json".length);
function copyRecord(from: string, to: string): void {
  copyFileSync(from, to);
  copyFileSync(`${from}.sig`, `${to}.sig`);
}
const hash = "a".repeat(64);
const older = (workspace: string, agentId: string) => createApprovalRequest({
  workspace, agentId, intentId: "intent-1", toolName: "fs.write", actionClass: "WRITE_LOW", requestedMode: "EXECUTE",
  effectiveMode: "EXECUTE", riskTier: "low", boundHashes: { intentHash: hash, policyHash: hash, toolsHash: hash }
});

describe("work orders", () => {
  test("the ticket, tool and read routes take a work order of the agent they name, by its own id", async () => {
    const f = await fixture.studio();
    const own = order(f.workspace, "default"), other = order(f.workspace, "other");
    const issue = (workOrderId: string) => f.post("/api/v1/tickets/issue", { workOrderId, action: "READ_ONLY", agentId: "default" });
    const issued = await issue(own.workOrder.workOrderId);
    expect(issued.status, issued.text).toBe(201);

    const leading = idLeadingTo(dirname(own.filePath), withoutExtension(other.filePath));
    const refused = await issue(leading);
    expect(refused.status, refused.text).toBe(400);
    expect(JSON.parse(refused.text)).toMatchObject({ ok: false, code: "BAD_INPUT" });

    const lease = issueLeaseForCli({ workspace: f.workspace, agentId: "default", ttl: "60m", scopes: "toolhub:intent", routes: "/openai",
      models: "*", rpm: 60, tpm: 1000, maxCostUsdPerDay: null }).token;
    const intent = await fetch(`${f.url}/toolhub/intent`, { method: "POST", headers: { "content-type": "application/json", "x-amc-lease": lease },
      body: JSON.stringify({ agentId: "default", workOrderId: leading, toolName: "fs.read", args: { path: "./README.md" } }) });
    expect([intent.status, await intent.json()]).toEqual([400, expect.objectContaining({ code: "BAD_INPUT" })]);

    const missing = await f.get("/api/v1/workorders/wo_nothing_here");
    expect(missing.status).toBe(404);
    expect(missing.text).toContain("wo_nothing_here");
    for (const text of [refused.text, missing.text]) expect(text).not.toContain(f.workspace);
  }, 120_000);

  test("a signed work order counts only in its own agent's folder and under its own name", () => {
    const { workspace } = fixture.workspace();
    const own = order(workspace, "default"), other = order(workspace, "other");
    const folder = dirname(own.filePath);
    const otherId = other.workOrder.workOrderId, ownId = own.workOrder.workOrderId;
    copyRecord(other.filePath, join(folder, `${otherId}.json`));
    copyRecord(own.filePath, join(folder, "wo_renamed.json"));

    expect(loadWorkOrder({ workspace, agentId: "default", workOrderId: ownId }).workOrderId).toBe(ownId);
    expect(loadWorkOrder({ workspace, agentId: "other", workOrderId: otherId }).agentId).toBe("other");
    for (const [workOrderId, agentId] of [[otherId, "other"], ["wo_renamed", "default"]] as const) {
      expect(() => loadWorkOrder({ workspace, agentId: "default", workOrderId })).toThrow(new WorkOrderBindingError(agentId));
      expect(() => loadWorkOrder({ workspace, agentId: "default", workOrderId, requireValidSignature: false })).toThrow(WorkOrderBindingError);
      expect(verifyWorkOrder({ workspace, agentId: "default", workOrderId })).toMatchObject({ valid: false, reason: expect.stringContaining("another agent or another id") });
    }
    expect(verifyWorkOrder({ workspace, agentId: "default", workOrderId: ownId })).toMatchObject({ valid: true, reason: null, expired: false });
    expect(listWorkOrders({ workspace, agentId: "default" }).filter((row) => row.valid).map((row) => row.workOrderId)).toEqual([ownId]);
    expect(latestActiveWorkOrder(workspace, "default")?.workOrderId).toBe(ownId);
    expect(() => loadWorkOrder({ workspace, agentId: "default", workOrderId: idLeadingTo(folder, withoutExtension(other.filePath)) })).toThrow(/^path escapes the work orders folder/);
  }, 120_000);
});

describe("approvals", () => {
  test("an approval is read by its own id from its own agent, and a missing one is named without a server path", async () => {
    const f = await fixture.studio();
    const request = (agentId: string) => createApprovalForIntent({ workspace: f.workspace, agentId, intentId: `intent-${agentId}`, toolName: "fs.write",
      actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "low", intentPayload: { toolName: "fs.write" } }).approval.approvalRequestId;
    const own = request("default"), other = request("other");
    expect((await f.get(`/approvals/${own}`)).status).toBe(200);
    const at = (agentId: string) => loadApprovalRequestRecord({ workspace: f.workspace, agentId, approvalRequestId: agentId === "default" ? own : other });
    expect([at("default").agentId, at("other").agentId]).toEqual(["default", "other"]);

    const requests = join(f.workspace, ".amc", "agents", "default", "approvals", "requests");
    const leading = idLeadingTo(requests, join(f.workspace, ".amc", "agents", "other", "approvals", "requests", other));
    const answer = await f.get(`/approvals/${enc(leading)}`);
    expect(answer.status, answer.text).toBe(400);
    expect(answer.text).not.toContain(f.workspace);
    expect(() => loadApprovalRequestRecord({ workspace: f.workspace, agentId: "default", approvalRequestId: leading })).toThrow(/^path escapes the approval requests folder/);
    expect(() => loadApprovalConsumed({ workspace: f.workspace, agentId: "default", approvalRequestId: leading })).toThrow(/^path escapes the used approvals folder/);
    expect(() => loadApprovalRequestRecord({ workspace: f.workspace, agentId: "default", approvalRequestId: other })).toThrow(`approval request not found: ${other}`);
  }, 120_000);

  test("the single-decision approval store does the same", () => {
    const { workspace } = fixture.workspace();
    const own = older(workspace, "default"), other = older(workspace, "other");
    const folder = dirname(own.filePath), otherId = other.approval.approvalId;
    expect(loadApproval({ workspace, agentId: "default", approvalId: own.approval.approvalId }).agentId).toBe("default");
    expect(() => loadApproval({ workspace, agentId: "default", approvalId: otherId })).toThrow(`Approval not found: ${otherId}`);
    copyRecord(other.filePath, join(folder, `${otherId}.json`));
    expect(() => loadApproval({ workspace, agentId: "default", approvalId: otherId })).toThrow("invalid approval binding");
    expect(() => loadApproval({ workspace, agentId: "default", approvalId: idLeadingTo(folder, withoutExtension(other.filePath)) })).toThrow(/^path escapes the approvals folder/);
  }, 120_000);
});
