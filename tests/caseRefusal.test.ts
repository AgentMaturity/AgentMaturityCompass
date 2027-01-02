import { readCaseFile } from "../scripts/browser-case-reader.mjs";
import { caseCode } from "../src/audit/caseCode.js";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import {
  auditBinderCreateForApi,
  auditBinderExportForApi,
  auditBinderVerifyForApi,
  auditBindersForApi,
  auditRequestCreateForApi,
  auditRequestApproveForApi,
  auditRequestFulfillForApi
} from "../src/audit/auditApi.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { verifyAuditWorkspace } from "../src/audit/binderVerifier.js";
import { createStagedAuditTar } from "../src/audit/binderArtifactMembers.js";
import * as tar from "../src/security/safeTarArchive.js";
import * as redaction from "../src/audit/binderRedaction.js";
import { studioInputError } from "../src/studio/studioInputErrors.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { loadTrustContext } from "../src/trust/trustContext.js";

test("the offline checker distinguishes a mistyped sign from an incomplete case code", async () => {
  const code = caseCode(new Uint8Array(32));
  const file = new Blob([]);
  for (const typo of [code.replace("AAAA", "AA1A"), code.slice(0, -1) + "B"]) {
    expect((await readCaseFile(file, typo)).message).toBe("One sign in this code is not right. Compare it with the paper again.");
  }
  expect((await readCaseFile(file, code.slice(0, -5))).message).toBe("Paste all thirteen groups of the AMC2 code.");
});

function setup(): string {
  const workspace = mkdtempSync(join(tmpdir(), "case-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

test("existing v1, v1 without envelope, and requested v2 pass their original checks", async () => {
  const ws = setup();
  const first = await auditBinderExportForApi({ workspace: ws });
  const dir = mkdtempSync(join(tmpdir(), "old-"));
  tar.extractValidatedTarGzipArchive({
    file: first.outFile,
    destination: dir,
    label: "fixture",
    limits: { maxEntries: 2048, maxCompressedBytes: 2 ** 25, maxTotalBytes: 2 ** 25, maxEntryBytes: 2 ** 25, maxPathBytes: 1024 }
  });
  const sig = join(dir, "amc-audit/binder.sig");
  const legacy = { ...first.signature };
  delete legacy.envelope;
  writeFileSync(sig, JSON.stringify(legacy));
  const old = join(first.outFile + ".old.amcaudit");
  createStagedAuditTar(dir, old);
  function approvedRequest(ws: string, requestedItems: string[], scopeType = "WORKSPACE", scopeId = "workspace") {
    const request = auditRequestCreateForApi({
      workspace: ws,
      scopeType,
      scopeId,
      requestedItems,
      requesterUserId: "auditor-user"
    });
    const approval = auditRequestApproveForApi({
      workspace: ws,
      requestId: request.request.requestId,
      actorUserId: "owner-1",
      actorUsername: "owner-1",
      actorRoles: ["OWNER"],
      reason: "owner approved",
      actorAuthentication: "authenticated"
    });

    decideApprovalForIntent({
      reviewerAuthentication: "authenticated",
      workspace: ws,
      agentId: "default",
      approvalId: approval.approvalRequestId,
      decision: "APPROVED",
      mode: "EXECUTE",
      reason: "auditor quorum",
      userId: "auditor-2",
      username: "auditor-2",
      userRoles: ["AUDITOR"]
    });

    return request.request.requestId;
  }
  const requestId = approvedRequest(ws, ["control:ACCESS_CONTROL.SSO_SCIM"]);
  const last = await auditRequestFulfillForApi({ workspace: ws, requestId });
  for (const file of [first.outFile, old, last.export.outFile]) {
    const result = auditBinderVerifyForApi({ workspace: ws, file, trust: workspaceKeyTrust(ws) });
    expect(result.ok).toBe(true);
    const bytes = readFileSync(file);
    const code = caseCode(createHash("sha256").update(bytes).digest());
    const offline = await readCaseFile(new Blob([Uint8Array.from(bytes)]), code);
    expect(offline.message).toContain("Nothing in this file was changed");
    expect(offline.checked?.papers).toEqual([]);
    expect("binder" in result && result.binder).not.toHaveProperty("caseFile");
  }
}, 60000);

test("private findings give safe refusals before cache and export", async () => {
  const workspace = setup();
  const scan = redaction.scanBinderForPii({ name: "name@example.invalid" });
  const mock = vi.spyOn(redaction, "scanBinderForPii").mockReturnValue(scan);
  try {
    for (const run of [auditBinderCreateForApi, auditBinderExportForApi]) {
      const failure = await run({ workspace }).then(
        () => null,
        (error: unknown) => studioInputError("", error)
      );
      expect(failure).toMatchObject({ status: 409, body: { code: "BINDER_PRIVATE_TEXT", parts: ["core"], types: ["EMAIL"] } });
      expect(JSON.stringify(failure)).not.toContain("example");
    }
    expect(auditBindersForApi(workspace).exports).toEqual([]);
  } finally {
    mock.mockRestore();
  }
}, 60000);

test("untrusted local seal and warm inventory remain independent of file names", async () => {
  const workspace = setup();
  const { outFile: file } = await auditBinderExportForApi({ workspace });
  const verify = () => auditBinderVerifyForApi({ workspace, file, trust: loadTrustContext() });
  expect(verify()).toMatchObject({ ok: false, ownKey: true, report: { integrity: { status: "pass" } } });
  const probe = vi.spyOn(tar, "readTarGzipFiles");
  try {
    for (let i = 0; i < 2; i++) {
      expect(verifyAuditWorkspace({ workspace }).ok).toBe(true);
      expect(auditBindersForApi(workspace).exports).toHaveLength(1);
    }
    expect(probe).toHaveBeenCalledTimes(1);
    writeFileSync(file, Buffer.alloc(readFileSync(file).length));
    expect(auditBindersForApi(workspace).unreadable).toHaveLength(1);
    expect(verify()).toMatchObject({ ok: false, ownKey: false });
  } finally {
    probe.mockRestore();
  }
}, 60000);
