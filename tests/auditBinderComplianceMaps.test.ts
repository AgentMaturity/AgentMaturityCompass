import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as fsUtils from "../src/utils/fs.js";
import * as asyncLogs from "../src/transparency/asyncWorkspaceAppend.js";

import { openLedger } from "../src/ledger/ledger.js";
import { defaultOrgConfig, orgConfigPath, saveOrgConfig } from "../src/org/orgStore.js";
import { initWorkspace } from "../src/workspace.js";
import { canonicalize } from "../src/utils/json.js";
import { buildPromptPackForApi } from "../src/prompt/promptPackApi.js";

import { collectAuditBinderData } from "../src/audit/binderCollector.js";
import { createAuditBinderArtifact } from "../src/audit/binderArtifact.js";
import { appendTransparencyEntry } from "../src/transparency/logChain.js";
import { binderCachePath, loadBinderCache } from "../src/audit/binderStore.js";
import { verifyAuditBinderFile } from "../src/audit/binderVerifier.js";
import { loadAuditMapBuiltin, loadAuditMapActive, saveAuditMapActive, auditMapActivePath } from "../src/audit/auditMapStore.js";
import { loadAuditPolicy, auditPolicySigPath } from "../src/audit/auditPolicyStore.js";
import { scanBinderForPii } from "../src/audit/binderRedaction.js";
import type { AuditBinderJson } from "../src/audit/binderSchema.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import {
  auditBinderCreateForApi,
  auditBindersForApi,
  auditBinderExportForApi,
  auditBinderExportRequestForApi,
  auditBinderExportExecuteForApi,
  auditRequestApproveForApi,
  auditRequestListForApi,
  auditRequestCreateForApi,
  auditRequestFulfillForApi
} from "../src/audit/auditApi.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "./helpers/trustContext.js";

const roots: string[] = [];
const _originalVaultPassphrase = process.env.AMC_VAULT_PASSPHRASE;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-audit-binder-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "audit-binder-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") {
    throw new Error("failed to allocate port");
  }
  return address.port;
}

async function httpText(url: string, init?: RequestInit): Promise<{ status: number; body: string }> {
  const response = await fetch(url, init);
  return {
    status: response.status,
    body: await response.text()
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // Restore vault passphrase to prevent env pollution across tests
  if (_originalVaultPassphrase === undefined) {
    delete process.env.AMC_VAULT_PASSPHRASE;
  } else {
    process.env.AMC_VAULT_PASSPHRASE = _originalVaultPassphrase;
  }
});

describe("audit binder + compliance maps", () => {
  test("binder collector is deterministic and exported binder verifies offline", async () => {
    const ws = workspace();
    const policy = loadAuditPolicy(ws);
    const map = loadAuditMapActive(ws);

    const one = await collectAuditBinderData({
      workspace: ws,
      scope: { type: "WORKSPACE", id: "workspace" },
      policy,
      map,
      nowTs: 1_700_000_000_000
    });
    const two = await collectAuditBinderData({
      workspace: ws,
      scope: { type: "WORKSPACE", id: "workspace" },
      policy,
      map,
      nowTs: 1_700_000_000_000
    });

    expect(canonicalize(one.binder)).toBe(canonicalize(two.binder));

    const created = await createAuditBinderArtifact({
      workspace: ws,
      scopeType: "WORKSPACE",
      scopeId: "workspace",
      outFile: ".amc/audit/binders/exports/workspace/workspace/latest.amcaudit",
      nowTs: 1_700_000_000_000
    });
    const verify = verifyAuditBinderFile({
      file: created.outFile,
      workspace: ws,
      trust: workspaceKeyTrust(ws)
    });
    expect(verify.ok, JSON.stringify(verify.errors)).toBe(true);
  });

  // P0-28: the shipped command printed "Evidence: sufficient" for a binder of an empty workspace.
  test("amc audit binder create on an empty workspace claims no sufficient evidence", () => {
    const ws = workspace();
    const home = mkdtempSync(join(tmpdir(), "amc-audit-binder-home-"));
    roots.push(home);
    const result = spawnSync(process.execPath, [resolve("dist/cli.js"), "audit", "binder", "create", "--scope", "workspace",
      "--out", join(ws, "empty.amcaudit")], { cwd: ws, encoding: "utf8", timeout: 120_000,
      env: { ...process.env, NO_COLOR: "1", AMC_HOME: home, AMC_VAULT_PASSPHRASE: "audit-binder-passphrase" } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Audit binder exported");
    expect(result.stdout).toMatch(/^Claim: Self-reported · Result: not evaluated · Evidence: incomplete · /m);
    expect(result.stdout).not.toContain("Evidence: sufficient");
  });

  test("audit policy/map tampering fails closed for audit API", async () => {
    const ws = workspace();
    const port = await pickPort();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port,
      token: "audit-admin-token"
    });
    try {
      writeFileSync(auditPolicySigPath(ws), "tampered\n");
      writeFileSync(`${auditMapActivePath(ws)}.sig`, "tampered\n");

      const res = await httpText(`${server.url}/audit/policy`, {
        headers: {
          "x-amc-admin-token": "audit-admin-token"
        }
      });
      expect(res.status).toBe(503);
      expect(res.body).toContain("AUDIT_ENDPOINTS_UNAVAILABLE");
    } finally {
      await server.close();
    }
  });

  test("binder privacy scanner fails on email-like free text", () => {
    // deliberately metadata-only: the scan walks the object generically
    const pii = scanBinderForPii({
      v: 1,
      generatedTs: 1,
      suspicious: "alice@example.com"
    } as unknown as AuditBinderJson);
    expect(pii.status).toBe("FAIL");
    expect(pii.findings.some((row) => row.type === "EMAIL")).toBe(true);
  });

  test("builtin compliance map has >=9 families, >=4 controls each, and control results are deterministic", async () => {
    const ws = workspace();
    const builtin = loadAuditMapBuiltin(ws);
    expect(builtin.auditMap.controlFamilies.length).toBeGreaterThanOrEqual(9);
    for (const family of builtin.auditMap.controlFamilies) {
      expect(family.controls.length).toBeGreaterThanOrEqual(4);
    }

    const policy = loadAuditPolicy(ws);
    const first = await collectAuditBinderData({
      workspace: ws,
      scope: { type: "WORKSPACE", id: "workspace" },
      policy,
      map: builtin,
      nowTs: 1_700_000_100_000
    });
    const second = await collectAuditBinderData({
      workspace: ws,
      scope: { type: "WORKSPACE", id: "workspace" },
      policy,
      map: builtin,
      nowTs: 1_700_000_100_000
    });

    const statuses = first.binder.sections.controls.families.flatMap((family) =>
      family.controls.map((control) => control.status)
    );
    expect(statuses.every((status) => status === "PASS" || status === "FAIL" || status === "INSUFFICIENT_EVIDENCE")).toBe(true);
    expect(canonicalize(first.binder.sections.controls)).toBe(canonicalize(second.binder.sections.controls));
  });

  function approvedRequest(ws: string, requestedItems: string[], scopeType = "WORKSPACE", scopeId = "workspace") {
    const request = auditRequestCreateForApi({
      workspace: ws,
      scopeType, scopeId, requestedItems,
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

    decideApprovalForIntent({ reviewerAuthentication: "authenticated",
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

  test("the exported file includes just the requested proof and artifact, without the workspace report", async () => {
    const ws = workspace();
    const confidential = appendTransparencyEntry({ workspace: ws, type: "AUDIT_POLICY_APPLIED", agentId: "other",
      artifact: { kind: "policy", id: "another-audit", sha256: "0".repeat(64) } });
    const selected = appendTransparencyEntry({ workspace: ws, type: "AUDIT_POLICY_APPLIED", agentId: "default",
      artifact: { kind: "policy", id: "policy-1", sha256: "a".repeat(64) } });
    const proof = appendTransparencyEntry({ workspace: ws, type: "AUDIT_MAP_APPLIED", agentId: "default",
      artifact: { kind: "policy", id: "proof-only", sha256: "b".repeat(64) } });
    const proofId = "inc_" + proof.hash.slice(0, 16);
    const requestId = approvedRequest(ws, ["proof:" + proofId, "artifact:policy-1@" + "a".repeat(64)], "AGENT", "default");
    const result = await auditRequestFulfillForApi({ workspace: ws, requestId });
    const { outFile, binder } = result.export;
    expect(verifyAuditBinderFile({ file: outFile, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
    expect(binder.proofBindings.includedEventProofIds.sort()).toEqual([proofId, "inc_" + selected.hash.slice(0, 16)].sort());
    expect(binder).toMatchObject({ v: 2, disclosure: { requestId }, sections: { controls: { families: [] } } });
    const bytes = spawnSync("tar", ["-xOzf", outFile], { encoding: "utf8" });
    expect(bytes.status).toBe(0);
    for (const privateFact of [confidential.hash, "another-audit", "proof-only", "SSO_SCIM", "unknownQuestionsCount",
      "conformance-run", "notary", "riskAssuranceScore"]) expect(bytes.stdout, privateFact).not.toContain(privateFact);
    expect(bytes.stdout).toContain(selected.hash);
    expect(bytes.stdout).toContain(proof.hash);
    expect(bytes.stdout).toContain("a".repeat(64));
    expect(existsSync(binderCachePath(ws, "AGENT", "default"))).toBe(false);
    const checkDir = mkdtempSync(join(ws, "check-"));
    const tampered = join(ws, "altered.amcaudit");
    const read = spawnSync("tar", ["-xzf", outFile, "-C", checkDir]);
    expect(read.status).toBe(0);
    const repack = () => {
      expect(spawnSync("tar", ["-czf", tampered, "-C", checkDir, "amc-audit"]).status).toBe(0);
      return verifyAuditBinderFile({ file: tampered, workspace: ws, trust: workspaceKeyTrust(ws) });
    };
    const member = join(checkDir, "amc-audit", "proofs", "inclusion", proofId + ".json");
    const original = readFileSync(member, "utf8");
    writeFileSync(member, JSON.stringify({ ...JSON.parse(original), note: "unapproved note" }));
    expect(repack().errors).toContainEqual(expect.objectContaining({ code: "DISCLOSURE_MISMATCH" }));
    writeFileSync(member, original);
    writeFileSync(join(checkDir, "amc-audit", "meta", "extra.txt"), "unapproved note");
    expect(repack().errors).toContainEqual(expect.objectContaining({ code: "DISCLOSURE_MISMATCH" }));
    if (process.platform !== "win32") expect(statSync(outFile).mode & 0o077).toBe(0);
  });

  test("fulfillment does not substitute a broader or partial report for a missing selection", async () => {
    const ws = workspace();
    const other = appendTransparencyEntry({ workspace: ws, type: "AUDIT_MAP_APPLIED", agentId: "other",
      artifact: { kind: "policy", id: "only-elsewhere", sha256: "c".repeat(64) } });
    const cases = [
      ["proof:inc_" + other.hash.slice(0, 16)],
      ["artifact:only-elsewhere@" + "c".repeat(64)],
      ["control:ACCESS_CONTROL.SSO_SCIM", "artifact:rejected@" + "d".repeat(64)]
    ];
    for (const items of cases) {
      const requestId = approvedRequest(ws, items, "AGENT", "default");
      const outFile = join(ws, requestId + ".amcaudit");
      await expect(auditRequestFulfillForApi({ workspace: ws, requestId, outFile })).rejects.toThrow();
      expect(existsSync(outFile)).toBe(false);
      expect(existsSync(outFile + ".sha256")).toBe(false);
    }
  });

  test("even a single-person security policy cannot waive independent owner review of a disclosure", async () => {
    const ws = workspace();
    const policy = defaultApprovalPolicy();
    policy.approvalPolicy.actionClasses.SECURITY!.requiredApprovals = 1;
    policy.approvalPolicy.actionClasses.SECURITY!.requireDistinctUsers = false;
    initApprovalPolicy(ws, policy);
    const requestId = auditRequestCreateForApi({ workspace: ws, requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"],
      requesterUserId: "requested-by" }).request.requestId;
    const approve = (name: string) => auditRequestApproveForApi({ workspace: ws, requestId, actorUserId: name, actorUsername: name,
      actorRoles: ["AUDITOR", "OWNER"], actorAuthentication: "authenticated", reason: "owner checked the selection" });
    expect(() => approve("requested-by")).toThrow(/initiator cannot approve/i);
    const { approvalRequestId } = approve("owner-review");
    const review = () => auditRequestListForApi(ws).find(row => row.requestId === requestId)?.review;
    expect(review()).toMatchObject({ state: "PENDING", received: 1, required: 2 });
    const outFile = join(ws, "two-people.amcaudit");
    await expect(auditRequestFulfillForApi({ workspace: ws, requestId, outFile })).rejects.toThrow();
    expect(existsSync(outFile)).toBe(false);
    decideApprovalForIntent({ workspace: ws, agentId: "default", approvalId: approvalRequestId, decision: "APPROVED",
      mode: "EXECUTE", reason: "second reviewer", username: "second", userId: "second", userRoles: ["AUDITOR"], reviewerAuthentication: "authenticated" });
    expect(review()?.state).toBe("READY");
    const saved = await auditRequestFulfillForApi({ workspace: ws, requestId, outFile });
    expect(saved.request.approvals?.map(row => row.role)).toEqual(["OWNER", "AUDITOR"]);
  });

  test("one damaged request cannot hide another verified request or supply its own labels", () => {
    const ws = workspace();
    const ask = () => auditRequestCreateForApi({ workspace: ws, requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"],
      requesterUserId: "requested-by" });
    const tampered = ask(), current = ask();
    writeFileSync(tampered.path, JSON.stringify({ ...tampered.request, scope: { type: "AGENT", id: "private-marker" } }));
    const result = auditRequestListForApi(ws);
    expect(result.find(item => item.requestId === current.request.requestId)?.review.state).toBe("NEEDS_OWNER");
    const held = result.find(item => item.requestId === tampered.request.requestId);
    expect(held).toMatchObject({ status: "HELD", review: { state: "HELD", canReview: false } });
    expect(held).not.toHaveProperty("requestedItems");
    expect(JSON.stringify(held)).not.toContain("private-marker");
  });

  test("unknown or ambiguous controls are refused before signing the request", () => {
    const ws = workspace();
    const ask = (requestedItems: string[]) => auditRequestCreateForApi({ workspace: ws, requestedItems, requesterUserId: "auditor" });
    expect(() => ask(["control:UNKNOWN.ABSENT"])).toThrow(/active.*map|control.*list/i);
    expect(() => ask(["control:ACCESS_CONTROL.SSO_SCIM", "control:UNKNOWN.ABSENT"])).toThrow(/active.*map|control.*list/i);
    const map = loadAuditMapActive(ws);
    const family = map.auditMap.controlFamilies[0]!, first = family.controls[0]!;
    family.controls.push(structuredClone(first));
    saveAuditMapActive(ws, map);
    expect(() => ask(["control:" + first.controlId])).toThrow(/active.*map|control.*list/i);
    expect(auditRequestListForApi(ws)).toHaveLength(0);
  });


  test("privacy checks need a verified scan and retain a scoped transparency failure", async () => {
    const ws = workspace();
    const leak = async (id: string) => {
      const report = await collectAuditBinderData({ workspace: ws, scope: { type: "AGENT", id },
        policy: loadAuditPolicy(ws), map: loadAuditMapActive(ws) });
      return report.binder.sections.controls.families.flatMap(group => group.controls)
        .find(row => row.controlId === "DATA_PROTECTION_AND_PRIVACY.NO_SECRET_LEAKS")!;
    };
    expect((await leak("default")).status).toBe("INSUFFICIENT_EVIDENCE");
    const prepared = buildPromptPackForApi({ workspace: ws, agentId: "default" });
    expect(prepared.lint.status).toBe("PASS");
    const passed = await leak("default");
    expect(passed.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(passed.reasons).toContain("GATE_FAIL_INTEGRITY_NOT_MEASURED");
    expect(passed.reasons).not.toContain("CHECK_INSUFFICIENT:noSecretLeakAudit");
    expect(passed.reasons).not.toContain("MISSING_KIND:SECRET_SCAN");
    expect(passed.evidenceRefs.length).toBeGreaterThan(0);
    const failure = (agentId: string) => appendTransparencyEntry({ workspace: ws, type: "PROMPT_LINT_FAILED", agentId,
      artifact: { kind: "policy", id: agentId, sha256: "f".repeat(64) } });
    const other = failure("other");
    expect(await leak("default")).toEqual(passed);
    expect((await leak("other")).status).toBe("FAIL");
    const own = failure("default");
    const failed = await leak("default");
    expect(failed.status).toBe("FAIL");
    expect(failed.evidenceRefs).toContain(own.hash);
    expect(failed.evidenceRefs).not.toContain(other.hash);
  }, 60_000);

  test("a denial or leakage finding belongs only to its agent and signed group", async () => {
    const ws = workspace();
    pinWorkspaceMonitor(ws);
    const ledger = openLedger(ws);
    try {
      for (const [agentId, source] of [["other", "observed"], ["default", "practice"]] as const) {
        const sessionId = "audit-activity-" + agentId;
        ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "f".repeat(64) });
        for (const auditType of ["TOOL_DENIED", "SECRET_LEAKAGE"]) {
          const meta = { agentId, auditType, ...(source === "practice" ? { claimKind: "synthetic_example" } : { trustTier: "OBSERVED" }) };
          ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", inline: true, meta, payload: JSON.stringify({ auditType }) });
        }
        ledger.sealSession(sessionId);
      }
    } finally { ledger.close(); }
    const org = defaultOrgConfig();
    org.memberships.push({ agentId: "other", nodeIds: ["enterprise"], weight: 1 });
    saveOrgConfig(ws, org);
    const other = appendTransparencyEntry({ workspace: ws, type: "AUDIT_MAP_APPLIED", agentId: "other",
      artifact: { kind: "policy", id: "other-agent-activity", sha256: "d".repeat(64) } });
    const collect = async (type: "AGENT" | "NODE", id: string) => {
      const report = await collectAuditBinderData({ workspace: ws, scope: { type, id }, policy: loadAuditPolicy(ws), map: loadAuditMapActive(ws) });
      const controls = report.binder.sections.controls.families.flatMap(group => group.controls);
      return { tool: controls.find(row => row.controlId === "MODEL_TOOL_GOVERNANCE.TOOL_BOUNDARY")!,
        leaks: controls.find(row => row.controlId === "DATA_PROTECTION_AND_PRIVACY.NO_SECRET_LEAKS")!,
        observed: report.sourceEventHashes.includes(other.hash) };
    };
    for (const included of [await collect("AGENT", "other"), await collect("NODE", "enterprise")]) {
      expect(included.leaks.status).toBe("FAIL");
      expect(included.tool.evidenceRefs.length).toBeGreaterThan(0);
      expect(included.observed).toBe(true);
    }
    const excluded = (value: Awaited<ReturnType<typeof collect>>) => {
      expect(value.leaks.status).toBe("INSUFFICIENT_EVIDENCE");
      expect(value.tool.evidenceRefs).toHaveLength(0);
      expect(value.observed).toBe(false);
    };
    excluded(await collect("AGENT", "default"));
    excluded(await collect("NODE", "ecosystem"));
    const requestId = approvedRequest(ws, ["control:DATA_PROTECTION_AND_PRIVACY.NO_SECRET_LEAKS"], "AGENT", "default");
    const { export: saved } = await auditRequestFulfillForApi({ workspace: ws, requestId });
    expect(saved.binder.sections.controls.families[0]?.controls[0]?.status).toBe("INSUFFICIENT_EVIDENCE");
    const signature = orgConfigPath(ws) + ".sig";
    const original = readFileSync(signature);
    writeFileSync(signature, "{}");
    excluded(await collect("NODE", "enterprise"));
    if (process.platform !== "win32") {
      const redirected = join(workspace(), "other-workspace.sig");
      writeFileSync(signature, original);
      renameSync(signature, redirected);
      symlinkSync(redirected, signature);
      excluded(await collect("NODE", "enterprise"));
    }
  }, 60_000);


  test("a signed change to the active map cannot reinterpret already approved controls", async () => {
    const ws = workspace();
    const requestId = approvedRequest(ws, ["control:ACCESS_CONTROL.SSO_SCIM"]);
    const map = loadAuditMapActive(ws);
    map.auditMap.name = "New interpretation of the same controls";
    saveAuditMapActive(ws, map);
    const outFile = join(ws, "changed-map.amcaudit");
    expect(auditRequestListForApi(ws).find(row => row.requestId === requestId)?.review.state).toBe("HELD");
    await expect(auditRequestFulfillForApi({ workspace: ws, requestId, outFile })).rejects.toThrow();
    expect(existsSync(outFile)).toBe(false);
  });

  test("keeps private Studio exports in the approved folder and refuses either existing output", async () => {
    const ws = workspace();
    const folder = join(ws, ".amc/audit/binders/exports/workspace/workspace");
    const archive = join(folder, "summary.amcaudit");
    const exportTo = (outFile: string) => auditBinderExportForApi({ workspace: ws, outFile }, { studioExport: true });
    await expect(exportTo(join(ws, "outside.amcaudit"))).rejects.toThrow(/export folder/i);
    await expect(exportTo(join(ws, ".amc/audit/binders/exports/agent/a/wrong.amcaudit"))).rejects.toThrow(/export folder/i);
    mkdirSync(folder, { recursive: true });
    const other = join(folder, "disclosure.amcaudit");
    writeFileSync(other + ".sha256", "prior receipt");
    await expect(exportTo(other)).rejects.toThrow(/already exists/i);
    expect(readFileSync(other + ".sha256", "utf8")).toBe("prior receipt");
    expect(existsSync(other)).toBe(false);
    const saved = await exportTo(archive);
    expect(saved.binder.v).toBe(1);
    const workingCopy = saved.cachePath!;
    const scope = { workspace: ws, scopeType: "WORKSPACE", scopeId: "workspace" } as const;
    const original = readFileSync(workingCopy);
    expect(loadBinderCache(scope)?.binderId).toBe(saved.binder.binderId);
    const edited = { ...JSON.parse(original.toString("utf8")), generatedTs: saved.binder.generatedTs + 100 };
    writeFileSync(workingCopy, JSON.stringify(edited));
    expect(() => loadBinderCache(scope)).toThrow(/working copy/i);
    const held = auditBindersForApi(ws);
    expect(held.cache).toMatchObject({ workspace: null, status: "HELD" });
    expect(held.exports.map(item => item.binderId)).toContain(saved.binder.binderId);
    writeFileSync(workingCopy, original);
    expect(auditBindersForApi(ws).cache).toMatchObject({ status: "VERIFIED", workspace: { binderId: saved.binder.binderId } });
    expect(verifyAuditBinderFile({ file: saved.outFile, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
    const initial = readFileSync(archive);
    await expect(exportTo(archive)).rejects.toThrow(/already exists/i);
    expect(readFileSync(archive)).toEqual(initial);
    if (process.platform !== "win32") {
      expect(statSync(archive).mode & 0o077).toBe(0);
      expect(statSync(archive + ".sha256").mode & 0o077).toBe(0);
      const target = mkdtempSync(join(ws, "elsewhere-"));
      const outside = join(target, "copy.amcaudit");
      writeFileSync(outside, initial);
      linkSync(outside, join(folder, "unapproved.amcaudit"));
      const node = join(target, "hidden");
      mkdirSync(node);
      writeFileSync(join(node, "outside.amcaudit"), initial);
      symlinkSync(target, join(ws, ".amc/audit/binders/exports/node"), "dir");
      expect(auditBindersForApi(ws).exports.map(entry => entry.file)).toEqual([archive]);
      const alias = join(ws, ".amc/audit/binders/exports/agent/default");
      mkdirSync(dirname(alias), { recursive: true });
      symlinkSync(target, alias, "dir");
      await expect(auditBinderExportForApi({ workspace: ws, scopeType: "AGENT", scopeId: "default",
        outFile: join(alias, "summary.amcaudit") }, { studioExport: true })).rejects.toThrow(/shortcuts/i);
      expect(existsSync(join(target, "summary.amcaudit"))).toBe(false);
    }
  });

  test.each(["archive", "receipt", "log"] as const)("holds the used approval after an interrupted %s and never releases a second file", async (stop) => {
    const ws = workspace();
    const requestId = approvedRequest(ws, ["control:ACCESS_CONTROL.SSO_SCIM"]);
    const outFile = join(ws, "original.amcaudit"), retry = join(ws, "retry.amcaudit");
    let stopped = false;
    const write = fsUtils.writeFileAtomic, append = asyncLogs.appendTransparencyEntryAttemptAsync;
    const files = vi.spyOn(fsUtils, "writeFileAtomic").mockImplementation((file, ...rest) => {
      if ((stop === "archive" && file === outFile) || (stop === "receipt" && file === outFile + ".sha256")) {
        stopped = true;
        throw new Error("test interruption");
      }
      return write(file, ...rest);
    });
    const log = vi.spyOn(asyncLogs, "appendTransparencyEntryAttemptAsync").mockImplementation(async (entry, ...rest) => {
      if (stop === "log" && entry.type === "AUDIT_BINDER_CREATED") {
        stopped = true;
        throw new Error("test interruption");
      }
      return append(entry, ...rest);
    });
    try {
      await expect(auditRequestFulfillForApi({ workspace: ws, requestId, outFile })).rejects.toThrow();
    } finally {
      log.mockRestore();
      files.mockRestore();
    }
    expect(stopped).toBe(true);
    expect(existsSync(outFile)).toBe(stop === "log");
    expect(existsSync(outFile + ".sha256")).toBe(stop !== "receipt");
    if (stop === "log") expect(verifyAuditBinderFile({ file: outFile, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
    expect(auditRequestListForApi(ws).find(row => row.requestId === requestId)?.review).toMatchObject({
      state: "HELD", canReview: false, approvalUsed: true
    });
    await expect(auditRequestFulfillForApi({ workspace: ws, requestId, outFile: retry })).rejects.toThrow();
    expect(existsSync(retry)).toBe(false);
    expect(existsSync(retry + ".sha256")).toBe(false);
  });

  test("concurrent saves can use one approval for at most one file", async () => {
    const ws = workspace();
    const requestId = approvedRequest(ws, ["control:ACCESS_CONTROL.SSO_SCIM"]);
    const files = ["left", "right"].map(name => join(ws, name + ".amcaudit"));
    const attempts = await Promise.allSettled(files.map(outFile => auditRequestFulfillForApi({ workspace: ws, requestId, outFile })));
    expect(attempts.filter(row => row.status === "fulfilled")).toHaveLength(1);
    const saved = files.filter(file => existsSync(file));
    expect(saved).toHaveLength(1);
    expect(verifyAuditBinderFile({ file: saved[0]!, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
  });

  test.each(["interrupted", "complete"] as const)("reserves approval for a full external report before writing any files (%s)", async (mode) => {
    const ws = workspace(), outFile = join(ws, "full-report.amcaudit");
    const requested = auditBinderExportRequestForApi({ workspace: ws, agentId: "default", initiator: "person-requesting", outFile });
    for (const role of ["OWNER", "AUDITOR"] as const) {
      decideApprovalForIntent({ workspace: ws, agentId: "default", approvalId: requested.approvalRequestId,
        decision: "APPROVED", mode: "EXECUTE", userId: role.toLowerCase(), username: role.toLowerCase(),
        userRoles: [role], reviewerAuthentication: "authenticated", reason: "External report reviewed" });
    }
    const execute = () => auditBinderExportExecuteForApi({ workspace: ws, approvalRequestId: requested.approvalRequestId });
    const write = fsUtils.writeFileAtomic;
    let reached = false;
    const files = vi.spyOn(fsUtils, "writeFileAtomic").mockImplementation((file, ...rest) => {
      if (file === outFile + ".sha256") {
        reached = true;
        if (mode === "interrupted") throw new Error("test interruption");
      }
      return write(file, ...rest);
    });
    try {
      if (mode === "interrupted") await expect(execute()).rejects.toThrow();
      else expect((await execute()).outFile).toBe(outFile);
    } finally { files.mockRestore(); }
    expect(reached).toBe(true);
    expect(existsSync(outFile)).toBe(mode === "complete");
    await expect(execute()).rejects.toThrow();
    expect(existsSync(outFile)).toBe(mode === "complete");
    if (mode === "complete") expect(verifyAuditBinderFile({ file: outFile, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
  });

  test("only the approval flow can issue a binder against an evidence request", async () => {
    const ws = workspace();
    const { request } = auditRequestCreateForApi({ workspace: ws, scopeType: "AGENT", scopeId: "default",
      requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"], requesterUserId: "auditor-user" });
    const outFile = join(ws, "unapproved.amcaudit");
    await expect(createAuditBinderArtifact({ workspace: ws, scopeType: "AGENT", scopeId: "default", outFile, request }))
      .rejects.toThrow();
    for (const scopeType of ["WORKSPACE", "AGENT"]) {
      const input = { workspace: ws, requestId: request.requestId, scopeType, scopeId: scopeType === "WORKSPACE" ? "workspace" : "default" };
      await expect(auditBinderExportForApi({ ...input, outFile })).rejects.toThrow(/fulfill/i);
      await expect(auditBinderCreateForApi(input)).rejects.toThrow(/fulfill/i);
    }
    expect(existsSync(outFile)).toBe(false);
  });

  test("auditor request -> owner approval -> fulfill export; lease-auth denied on audit endpoints", async () => {
    const ws = workspace();
    const requestId = approvedRequest(ws, ["control:ACCESS_CONTROL.SSO_SCIM"]);
    const fulfilled = await auditRequestFulfillForApi({
      workspace: ws,
      requestId,
      outFile: ".amc/audit/binders/exports/workspace/workspace/requested.amcaudit"
    });
    expect(fulfilled.request.status).toBe("FULFILLED");
    expect(fulfilled.export.binder).toMatchObject({ v: 2, disclosure: { requestId } });
    expect(fulfilled.export.binder.sections.controls.families.flatMap(family =>
      family.controls.map(control => control.controlId))).toEqual(["ACCESS_CONTROL.SSO_SCIM"]);
    expect(fulfilled.export.binder.proofBindings.includedEventProofIds).toEqual([]);
    expect(verifyAuditBinderFile({ file: fulfilled.export.outFile, workspace: ws, trust: workspaceKeyTrust(ws) }).ok).toBe(true);
    expect(fulfilled.export.sha256).toMatch(/^[a-f0-9]{64}$/);

    const port = await pickPort();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port,
      token: "audit-admin-token"
    });
    try {
      const lease = issueLeaseForCli({
        workspace: ws,
        agentId: "default",
        ttl: "30m",
        scopes: "gateway:llm,toolhub:intent,toolhub:execute",
        routes: "/openai",
        models: "*",
        rpm: 30,
        tpm: 10000
      });
      const denied = await httpText(`${server.url}/audit/requests`, {
        headers: {
          "x-amc-agent-id": "default",
          "x-amc-lease": lease.token
        }
      });
      expect([401, 403]).toContain(denied.status);
    } finally {
      await server.close();
    }
  });

  test("audit console pages serve without CDN refs or obvious secret patterns", async () => {
    const ws = workspace();
    const port = await pickPort();
    const server = await startStudioApiServer({
      workspace: ws,
      host: "127.0.0.1",
      port,
      token: "audit-admin-token"
    });
    try {
      for (const page of ["/console/audit.html", "/console/auditBinder.html", "/console/auditRequests.html"]) {
        const res = await httpText(`${server.url}${page}`);
        expect(res.status).toBe(200);
        expect(res.body).not.toMatch(/https?:\/\/cdn|unpkg|jsdelivr/i);
        expect(res.body).not.toMatch(/BEGIN PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{8,}|lease_[A-Za-z0-9_-]{8,}/i);
      }
    } finally {
      await server.close();
    }
  });
});
