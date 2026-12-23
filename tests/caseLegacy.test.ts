import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { readCaseFile } from "../packages/verifier/src/caseReader.js";
import { auditBinderExportForApi, auditBinderVerifyForApi } from "../src/audit/auditApi.js";
import { createStagedAuditTar } from "../src/audit/binderArtifactMembers.js";
import { caseCode } from "../src/audit/caseCode.js";
import { ensureDefaultFleetAgent, loadAgentConfig, saveAgentConfig } from "../src/fleet/registry.js";
import { extractValidatedTarGzipArchive } from "../src/security/safeTarArchive.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

test("the agent privacy rule covers all full report metadata", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "case-scope-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureDefaultFleetAgent(workspace);
  const scopeId = "private-agent-id";
  saveAgentConfig(workspace, { ...loadAgentConfig(workspace, "default"), id: scopeId });
  const { outFile: file } = await auditBinderExportForApi({ workspace, scopeType: "AGENT", scopeId });
  expect(gunzipSync(readFileSync(file)).includes(scopeId)).toBe(false);
  expect(auditBinderVerifyForApi({ workspace, file, trust: workspaceKeyTrust(workspace) }).ok).toBe(true);
}, 60000);

test("both readers require an unambiguous signed document and consistent signer details", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "case-v1-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const { outFile: file, signature } = await auditBinderExportForApi({ workspace });
  const trust = workspaceKeyTrust(workspace);
  const destination = mkdtempSync(join(tmpdir(), "case-copy-"));
  extractValidatedTarGzipArchive({ file, destination, label: "fixture",
    limits: { maxEntries: 2048, maxCompressedBytes: 2 ** 25, maxTotalBytes: 2 ** 25, maxEntryBytes: 2 ** 25, maxPathBytes: 1024 } });
  for (const [name, before, after] of [
    ["binder.json", "{", '{"binderId":"unexpected",'],
    ["binder.json", "{", '{"unreviewed":"words",'],
    ["signer.pub", "PUBLIC", "WRONG"],
    ["binder.sig", '"signedTs":' + signature.signedTs, '"signedTs":' + (signature.signedTs + 1)]
  ] as const) {
    const path = join(destination, "amc-audit", name);
    const original = readFileSync(path, "utf8");
    expect(original).toContain(before);
    writeFileSync(path, original.replace(before, after));
    createStagedAuditTar(destination, file);
    const bytes = readFileSync(file);
    const code = caseCode(createHash("sha256").update(bytes).digest());
    expect(auditBinderVerifyForApi({ workspace, file, trust }).report.integrity.status).toBe("fail");
    expect((await readCaseFile(new Blob([Uint8Array.from(bytes)]), code)).checked).toBeUndefined();
    writeFileSync(path, original);
  }
}, 60000);
