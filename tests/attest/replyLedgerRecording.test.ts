/// <reference types="node" />
import { rmSync } from "node:fs";
import jcs from "canonicalize";
import { afterEach, expect, test, vi } from "vitest";
import { ed25519Signer, signDsse } from "../../src/attest/dsse.js";
import { fileDigest } from "../../src/attest/fileCheck.js";
import { checkKeys, readReplyCheck, recorderScope, saveReplyCheck } from "../../src/attest/replyLedger.js";
import { MANIFEST_PAYLOAD, verifyReplyCheck } from "../../src/attest/runManifestVerification.js";
import { getSigningKey, getPublicKeyPem } from "../../src/crypto/keys.js";
import { lockVault } from "../../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";
import { checker, hash, sample } from "../helpers/replyCheckFixture.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("sealed reservations remain incomplete until the one-use checker signs the matching reply", async () => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  pinWorkspaceMonitor(workspace);
  const trust = workspaceKeyTrust(workspace);
  const rules = { exact: "draft accepted" };
  const digest = fileDigest(rules);
  const scope = recorderScope(workspace, trust, hash, digest);
  const worker = await checker.openReplyChecker(scope, rules);
  const { setup } = worker;
  try {
    const refused = "Unable to authenticate the reserved checker and its verdict.";
    expect(() => checkKeys(workspace, { ...setup, verifierKeyPem: getPublicKeyPem(workspace, "lease") })).toThrow(refused);
    expect(() => checkKeys(workspace, { ...setup, excluded: { ...setup.excluded, session: hash } })).toThrow(refused);
    saveReplyCheck(workspace, setup);
    const read = () => readReplyCheck(workspace, trust, hash, digest);
    expect(read()).toEqual({ check: { setup } });
    expect(() => readReplyCheck(workspace, trust, hash, hash)).toThrow(refused);
    const blocks = ["draft ", "accepted"];
    const run = { ...sample(setup, blocks), monitorFingerprint: scope.monitorFingerprint };
    const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
    const manifest = { kind: "amc.signed-run/v2", publicKeyPem: signer.publicKeyPem,
      envelope: signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(run)!), signer) };
    const { proof } = await worker.finish(manifest, blocks);
    saveReplyCheck(workspace, setup, { proof, manifest });
    const result = read();
    expect(result.recordedManifest).toEqual(manifest);
    expect(verifyReplyCheck({ ...run, trial: { ...run.trial!, check: result.check } }, signer.keyid)?.status).toBe("passed");
    expect(JSON.stringify(result)).not.toContain("draft accepted");
    expect(() => saveReplyCheck(workspace, setup)).toThrow("already belongs to persisted history");
    expect(read()).toEqual(result);
  } finally {
    worker.close();
    lockVault(workspace);
  }
}, LOADED_MS);
