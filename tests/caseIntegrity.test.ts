import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { readCaseFile } from "../packages/verifier/src/caseReader.js";
import { auditBinderVerifyForApi } from "../src/audit/auditApi.js";
import { auditBinderVerifyCli } from "../src/audit/auditCli.js";
import { caseCode } from "../src/audit/caseCode.js";
import { previewCase, sealCase } from "../src/audit/caseReview.js";
import { getSigningPublicKeyPem, revokeKey, rotatePurposeKeys } from "../src/keys/purposeKeys.js";
import { ed25519KeyId } from "../src/trust/index.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

const actor = { id: "owner", name: "Owner" };
const selection = {
  scopeType: "WORKSPACE", scopeId: "workspace", reader: { kind: "board", name: "Board" }, omit: [], externalShare: false
};
function setup() {
  const workspace = mkdtempSync(join(tmpdir(), "case-integrity-"));
  const passphrase = randomUUID();
  process.env.AMC_VAULT_PASSPHRASE = passphrase;
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return { workspace, passphrase };
}

async function reviewed(workspace: string) {
  const { reviewId, digest } = await previewCase(workspace, actor, selection);
  return sealCase(workspace, actor, { reviewId, digest, externalShare: false }, {});
}

test("a rotated signer stays recognizable and a compromised key is refused even with a pin", async () => {
  const { workspace, passphrase } = setup();
  const { outFile: file } = await reviewed(workspace);
  const trust = workspaceKeyTrust(workspace);
  const old = ed25519KeyId(getSigningPublicKeyPem(workspace, "artifact-seal"))!;
  rotatePurposeKeys({ workspace, purposes: ["artifact-seal", "revocation-list", "config-signature"], passphrase });
  expect(auditBinderVerifyForApi({ workspace, file, trust })).toMatchObject({ ok: true, ownKey: true });
  revokeKey(workspace, "artifact-seal", old, "key-compromise");
  for (const verify of [auditBinderVerifyForApi, auditBinderVerifyCli]) {
    expect(verify({ workspace, file, trust })).toMatchObject({
      ok: false, report: { integrity: { status: "pass" }, issuerAdmission: { status: "fail", signatures: [
        { signature: "binder.sig", status: "distrusted" },
        { signature: "proofs/merkle.root.sig", status: "distrusted" }
      ] } }
    });
  }
}, 90000);

test("private paths stay out of previews", async () => {
  const { workspace } = setup();
  for (const name of ["File=/Users/someone/private", "/private/tmp/notes", "~/work/notes"]) {
    await expect(previewCase(workspace, actor, { ...selection, reader: { kind: "board", name } }))
      .rejects.toMatchObject({ code: "BINDER_PRIVATE_TEXT", types: ["FILE_PATH"] });
  }
}, 60000);

test("all readers require a single complete ordered archive and matching seal times", async () => {
  const { workspace } = setup();
  const { outFile: file, signature } = await reviewed(workspace);
  const trust = workspaceKeyTrust(workspace);
  const tar = gunzipSync(readFileSync(file));
  const size = (at: number) => 512 + 512 * Math.ceil(parseInt(tar.toString("ascii", at + 124, at + 136), 8) / 512);
  const n = size(0), end = n + size(n);
  const timestamp = Buffer.from(tar);
  const at = timestamp.indexOf('"signedTs":' + signature.signedTs);
  expect(at).toBeGreaterThan(0);
  timestamp.write('"signedTs":' + (signature.signedTs + 1), at);
  for (const changed of [
    timestamp,
    Buffer.concat([tar.subarray(n, end), tar.subarray(0, n), tar.subarray(end)]),
    Buffer.concat([tar, tar.subarray(0, n), Buffer.alloc(1024)]),
    Buffer.concat([tar.subarray(0, n), tar]),
    tar.subarray(n)
  ]) {
    const bytes = gzipSync(changed);
    writeFileSync(file, bytes);
    const code = caseCode(createHash("sha256").update(bytes).digest());
    expect((await readCaseFile(new Blob([Uint8Array.from(bytes)]), code)).checked).toBeUndefined();
    expect(auditBinderVerifyForApi({ workspace, file, trust }).report.integrity.status).toBe("fail");
    expect(auditBinderVerifyCli({ workspace, file, trust }).ok).toBe(false);
  }
}, 90000);

test("the offline checker sends a 50 MiB file to the terminal without reading it", async () => {
  const file = new Blob([new ArrayBuffer(50 * 1024 * 1024)]);
  expect(await readCaseFile(file, caseCode(new Uint8Array(32)))).toEqual({
    message: "AMC cannot check this file here. Use the terminal checker."
  });
});
