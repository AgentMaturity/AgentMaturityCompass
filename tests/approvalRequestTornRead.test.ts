import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { createApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { approvalConsumptionPaths, inspectApprovalActivityInventory, inspectApprovalChainIntegrity, listApprovalDecisions, loadApprovalRequestRecord, recordApprovalDecision, updateApprovalRequestStatus } from "../src/approvals/approvalChainStore.js";

test("the original approval digest helper name still selects the same compatibility check", async () => {
  const { decisionDigestMatchesIfPresent, decisionMatchesRequest } = await import("../src/approvals/approvalSchemas.js");
  expect(decisionMatchesRequest).toBeTypeOf("function");
  expect(decisionMatchesRequest).toBe(decisionDigestMatchesIfPresent);
});

async function duringSignatureWrite(sig: string, newSig: Buffer, check: () => void) {
  // The writer's sidecar lands while this thread is inside the read.
  const writer = new Worker(`const { parentPort } = require("node:worker_threads"); const { writeFileSync, renameSync } = require("node:fs");
    parentPort.once("message", ({ sig, bytes }) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      writeFileSync(sig + ".tmp", bytes); renameSync(sig + ".tmp", sig); parentPort.postMessage("done"); });`, { eval: true });
  try {
    await new Promise(done => writer.once("online", done));
    writer.postMessage({ sig, bytes: newSig });
    check();
  } finally { await writer.terminate(); }
}

/*
 * A status update replaces the request body, then its signature sidecar. A reader in another process (the native
 * runtime polling for its approval while Studio records the quorum) can read the new body with the old sidecar. That
 * torn pair must be read again, not reported as tampering; a mismatch that lasts is still refused.
 */
test.each(["direct", "activity"] as const)("a torn request/sidecar pair is re-read by %s and lasting mismatches are refused", async path => {
  const prior = process.env.AMC_VAULT_PASSPHRASE;
  process.env.AMC_VAULT_PASSPHRASE = "approval-torn-read-pass";
  const workspace = mkdtempSync(join(tmpdir(), "amc-approval-torn-"));
  try {
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    initApprovalPolicy(workspace);
    const { approvalRequestId } = createApprovalForIntent({ workspace, agentId: "default", intentId: "torn-read",
      toolName: "bash", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
      intentPayload: { command: "true" } }).request;
    const params = { workspace, agentId: "default", approvalRequestId };
    const vote = recordApprovalDecision({ ...params, userId: "person", username: "reviewer", roles: ["OWNER"],
      decision: "DENY", authentication: "authenticated", reason: "request needs clarification" });
    const signedVote = readFileSync(vote.sigPath);
    rmSync(vote.sigPath);
    await duringSignatureWrite(vote.sigPath, signedVote, () => {
      const check = path === "activity" ? inspectApprovalActivityInventory(params) : inspectApprovalChainIntegrity(params);
      expect(check).toMatchObject({ valid: true, reasonCodes: [] });
      expect(listApprovalDecisions(params)).toEqual([vote.decision]);
    });
    rmSync(vote.sigPath);
    const before = new Date(Date.now() - 60_000);
    utimesSync(vote.path, before, before);
    expect(inspectApprovalChainIntegrity(params)).toMatchObject({ valid: false, reasonCodes: ["DECISION_INTEGRITY_INVALID"] });
    expect(inspectApprovalActivityInventory(params)).toMatchObject({ valid: false, reasonCodes: ["DECISION_INTEGRITY_INVALID"] });
    writeFileSync(vote.sigPath, signedVote);
    const sig = `${approvalConsumptionPaths({ workspace, agentId: "default", approvalRequestId }).request}.sig`;
    const oldSig = readFileSync(sig);
    updateApprovalRequestStatus({ workspace, agentId: "default", approvalRequestId, status: "CANCELLED" });
    const newSig = readFileSync(sig);
    writeFileSync(sig, oldSig);
    expect(() => loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId })).toThrow("digest mismatch");
    // A mismatch on a body written long ago is tampering, not a write in progress: refused without the wait, so a
    // tampered request cannot stall every reader for the retry budget.
    const body = approvalConsumptionPaths({ workspace, agentId: "default", approvalRequestId }).request;
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(body, longAgo, longAgo);
    const started = Date.now();
    expect(() => loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId })).toThrow("digest mismatch");
    expect(Date.now() - started).toBeLessThan(200);
    utimesSync(body, new Date(), new Date());

    await duringSignatureWrite(sig, newSig, () => {
      if (path === "activity") {
        const inventory = inspectApprovalActivityInventory({ workspace, agentId: "default" });
        expect(inventory).toMatchObject({ valid: true, requests: [{ approvalRequestId, status: "CANCELLED" }] });
      } else {
        expect(loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId }).status).toBe("CANCELLED");
      }
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    if (prior === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = prior;
  }
}, 60_000);
