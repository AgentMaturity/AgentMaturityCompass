import { auditPolicyApplyForApi, auditPolicyForApi } from "../src/audit/auditApi.js";
import { ensureDefaultFleetAgent, loadAgentConfig, saveAgentConfig } from "../src/fleet/registry.js";
import { readCaseFile } from "../packages/verifier/src/caseReader.js";
import { gzipSync, gunzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { initWorkspace } from "../src/workspace.js";
import { previewCase, sealCase } from "../src/audit/caseReview.js";
import { verifyAuditBinderFile } from "../src/audit/binderVerifier.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { readTarGzipFiles } from "../src/security/safeTarArchive.js";

const actor = { id: "owner-1", name: "Mira" };
const selection = {
  scopeType: "AGENT",
  scopeId: "default",
  reader: { kind: "board", name: "Board" },
  omit: ["job"],
  externalShare: false
} as const;
function setup(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-papers-"));
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  ensureDefaultFleetAgent(workspace);
  return workspace;
}
test("only reviewed bytes can leave and omissions are visible", async () => {
  const workspace = setup();
  const { policy } = auditPolicyForApi(workspace);
  policy.auditPolicy.privacy.allowFreeTextFields = ["preparedBy.name"];
  auditPolicyApplyForApi({ workspace, policy });
  const preview = await previewCase(workspace, actor, selection);
  expect(existsSync(preview.outFile)).toBe(false);
  expect(preview.papers.find((p) => p.kind === "job")).toMatchObject({ state: "omitted", omittedBy: actor, rows: [] });
  expect(preview.papers.at(-1)?.rows).toContainEqual(
    expect.objectContaining({ facts: { kind: "job", reason: "omitted", by: actor } })
  );
  const confirm = { reviewId: preview.reviewId, digest: preview.digest, externalShare: false };
  await expect(sealCase(workspace, actor, { ...confirm, digest: "0".repeat(64) }, {})).rejects.toMatchObject({
    code: "BINDER_CHANGED"
  });
  const result = await sealCase(workspace, actor, confirm, {});
  expect(verifyAuditBinderFile({ workspace, file: result.outFile, trust: workspaceKeyTrust(workspace) }).ok).toBe(true);
  const files = readTarGzipFiles(readFileSync(result.outFile), "case", {
    maxEntries: 2048,
    maxCompressedBytes: 2 ** 25,
    maxTotalBytes: 2 ** 25,
    maxPathBytes: 1024,
    maxEntryBytes: 2 ** 25
  });
  const raw = readFileSync(result.outFile);
  const read = (bytes: Buffer) => readCaseFile(new Blob([Uint8Array.from(bytes)]), result.checkCode);
  expect((await read(raw)).checked?.papers).toEqual(preview.papers);
  const tar = gunzipSync(raw);
  expect((await read(gzipSync(tar, { level: 0 }))).message).toContain("does not fit");
  const at = tar.indexOf(Buffer.from(preview.files.find((f) => f.path === "papers/job.json")!.contentBase64, "base64"));
  expect(at).toBeGreaterThan(0);
  tar[at] = 0;
  expect((await read(gzipSync(tar))).message).toContain("job paper");
  expect(files.size).toBe(preview.files.length + 1);
  for (const item of preview.files)
    expect(files.get("amc-audit/" + item.path)?.bytes.toString("base64")).toBe(item.contentBase64);
  await expect(sealCase(workspace, actor, confirm, {})).rejects.toMatchObject({ code: "BINDER_CHANGED" });
}, 60000);
test("invalid scope, omissions and private readers are refused", async () => {
  const workspace = setup();
  for (const extra of [{ omit: ["missing"] }, { omit: ["job", "job"] }, { scopeId: "nonexistent" }, { hidden: true }])
    await expect(previewCase(workspace, actor, { ...selection, ...extra })).rejects.toThrow();
  await expect(
    previewCase(workspace, actor, { ...selection, reader: { kind: "board", name: "office@example.invalid" } })
  ).rejects.toMatchObject({ code: "BINDER_PRIVATE_TEXT", types: ["EMAIL"] });
}, 60000);

test("closed reporting periods keep the actual preparation date and do not replace the latest report", async () => {
  const workspace = setup();
  const midnight = Date.parse("2026-03-08T00:00:00-05:00");
  for (const bounds of [
    { fromTs: 0 },
    { throughTs: 0 },
    { fromTs: 2, throughTs: 1 },
    { fromTs: -1, throughTs: 0 },
    { fromTs: 0, throughTs: Date.now() + 86400000 }
  ])
    await expect(previewCase(workspace, actor, { ...selection, ...bounds })).rejects.toThrow();
  const p = await previewCase(workspace, actor, { ...selection, fromTs: midnight, throughTs: midnight });
  expect(p.binder.caseFile).toMatchObject({ fromTs: midnight, throughTs: midnight });
  expect(p.binder.generatedTs).toBeGreaterThan(midnight);
  const result = await sealCase(workspace, actor, { reviewId: p.reviewId, digest: p.digest, externalShare: false }, {});
  expect(result.cachePath).toBeNull();
}, 60000);

test("a signed policy controls public names and other agents stay out of the file", async () => {
  const workspace = setup();
  const config = loadAgentConfig(workspace, "default");
  saveAgentConfig(workspace, { ...config, id: "outside", agentName: "Other agent" });
  saveAgentConfig(workspace, { ...config, agentName: "Selected agent" });
  const first = await previewCase(workspace, actor, selection);
  expect(first.binder.caseFile?.preparedBy).toEqual({ id: actor.id, name: "Name withheld" });
  const texts = first.files.map((row) => Buffer.from(row.contentBase64, "base64").toString()).join("\n");
  expect(texts).not.toContain("Selected agent");
  expect(texts).not.toContain("Other agent");
  expect(first.papers[0]?.rows).toHaveLength(1);
  const { policy } = auditPolicyForApi(workspace);
  policy.auditPolicy.privacy.allowFreeTextFields = ["agent.name"];
  auditPolicyApplyForApi({ workspace, policy });
  const confirm = { reviewId: first.reviewId, digest: first.digest, externalShare: false };
  await expect(sealCase(workspace, actor, confirm, {})).rejects.toMatchObject({ cause: { code: "BINDER_CHANGED" } });
  expect(existsSync(first.outFile)).toBe(false);
  const second = await previewCase(workspace, actor, selection);
  expect(second.papers[0]?.rows[0]?.facts).toMatchObject({ name: "Selected agent" });
  expect(JSON.stringify(second.papers)).not.toContain("Other agent");
  saveAgentConfig(workspace, { ...config, agentName: "hidden@example.invalid" });
  await expect(previewCase(workspace, actor, selection)).rejects.toMatchObject({ code: "BINDER_PRIVATE_TEXT", parts: ["agent"] });
  const omitted = await previewCase(workspace, actor, { ...selection, omit: ["agent"] });
  expect(omitted.files.every((row) => !Buffer.from(row.contentBase64, "base64").includes("hidden@example.invalid"))).toBe(true);
}, 60000);
