import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initModelTaxonomy, loadModelTaxonomy, modelInTaxonomy, modelTaxonomySigPath, readSignedModelTaxonomy,
  saveModelTaxonomy, signModelTaxonomy, taxonomyAllowsModel, verifyModelTaxonomySignature } from "../../src/bridge/modelTaxonomy.js";
import { enableNotaryTrust, fetchNotaryLogTail, initTrustConfigAsync, loadTrustConfig, resolveNotaryAuthSecret,
  shouldRequireNotaryForKind, trustConfigSigPath, verifyTrustConfigSignature } from "../../src/trust/trustConfig.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const LOADED_MS = 120_000;
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "amc-signed-policy-"));
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  vi.stubEnv("AMC_NO_SIGN", "0");
  return { root, workspace: join(root, "workspace") };
}
afterEach(() => vi.unstubAllEnvs());

test("a changed model family stays unavailable until signed, even when the settings parse", () => {
  const { root, workspace } = fixture();
  try {
    const defaults = loadModelTaxonomy(workspace);
    expect(modelInTaxonomy(defaults, "local", "local-desk")).toBe(true);
    expect(taxonomyAllowsModel(workspace, "local", "local-desk")).toBe(false);
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    expect(initModelTaxonomy(workspace).sigPath).toBe(modelTaxonomySigPath(workspace));
    expect(taxonomyAllowsModel(workspace, "local", "local-desk")).toBe(true);
    saveModelTaxonomy(workspace, { taxonomy: { version: 1,
      providers: [{ provider: "local", families: [{ pattern: "desk-*", tags: ["local"] }] }] } });
    expect(modelInTaxonomy(loadModelTaxonomy(workspace), "local", "desk-1")).toBe(true);
    expect(verifyModelTaxonomySignature(workspace).valid).toBe(false);
    expect(readSignedModelTaxonomy(workspace)).toBeNull();
    expect(taxonomyAllowsModel(workspace, "local", "desk-1")).toBe(false);
    signModelTaxonomy(workspace);
    expect(verifyModelTaxonomySignature(workspace).valid).toBe(true);
    expect(taxonomyAllowsModel(workspace, "local", "desk-1")).toBe(true);
    for (const model of [null, " ", "local-desk"]) expect(taxonomyAllowsModel(workspace, "local", model)).toBe(false);
    expect(taxonomyAllowsModel(workspace, "openai", "desk-1")).toBe(false);
  } finally {
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

test("notary logs require separate authentication, bound the requested count and surface upstream errors", async () => {
  const { root, workspace } = fixture();
  const requests: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (!req.headers["x-amc-notary-auth"] || !req.headers["x-amc-notary-ts"]) res.writeHead(401).end();
    else if (req.url === "/log/tail?limit=1") res.writeHead(503).end("Unavailable");
    else if (req.url === "/log/tail?limit=20") res.end("bad json");
    else res.end(JSON.stringify({ entries: [{ action: "fixture" }] }));
  });
  try {
    expect(loadTrustConfig(workspace).trust.mode).toBe("LOCAL_VAULT");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const initial = await initTrustConfigAsync(workspace);
    expect(initial.sigPath).toBe(trustConfigSigPath(workspace));
    expect(shouldRequireNotaryForKind(workspace, "MERKLE_ROOT")).toBe(false);
    expect(await fetchNotaryLogTail({ workspace })).toMatchObject({ ok: false, status: 400, entries: [] });
    expect(() => resolveNotaryAuthSecret(workspace, "vault:integrations/desk/credential")).toThrow(/separate credential/);
    expect(() => resolveNotaryAuthSecret(workspace, "env:fixture")).toThrow(/unsupported/);
    expect(() => resolveNotaryAuthSecret(workspace, "vault:absent")).toThrow(/missing/);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Local notary failed to bind");
    const pinPubkeyPath = join(root, "fixture.pub");
    writeFileSync(pinPubkeyPath, generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }));
    await enableNotaryTrust({ workspace, pinPubkeyPath, baseUrl: "http://127.0.0.1:" + address.port, requiredAttestationLevel: "SOFTWARE" });
    expect(verifyTrustConfigSignature(workspace).valid).toBe(true);
    expect(shouldRequireNotaryForKind(workspace, "MERKLE_ROOT")).toBe(true);
    expect(await fetchNotaryLogTail({ workspace, limit: 999 })).toMatchObject({ ok: true, entries: [{ action: "fixture" }] });
    expect(await fetchNotaryLogTail({ workspace, limit: -1 })).toMatchObject({ ok: false, status: 503, entries: [], error: "Unavailable" });
    expect(await fetchNotaryLogTail({ workspace })).toMatchObject({ ok: false, status: 200, entries: [] });
    expect(requests).toEqual(["/log/tail?limit=200", "/log/tail?limit=1", "/log/tail?limit=20"]);
  } finally {
    server.close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

test("the notary needs a shared secret and publication confirms the pin and signed file", async () => {
  const { root, workspace } = fixture();
  const { givenNotarySecret } = await import("../../src/trust/givenNotarySecret.js");
  const { publishNotaryEnablement, captureBootstrapNotaryEnablement } = await import("../../src/trust/notaryEnablementPublication.js");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET", undefined);
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET_FILE", undefined);
    expect(() => givenNotarySecret(workspace)).toThrow(/same secret/);
    const pinPubkeyPath = join(root, "fixture.pub"), secret = join(root, "secret");
    writeFileSync(secret, "shared-for-test-only\n");
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET_FILE", secret);
    expect(givenNotarySecret(workspace)).toBe("shared-for-test-only");
    const input = { workspace, pinPubkeyPath, baseUrl: "https://notary.example.org", requiredAttestationLevel: "SOFTWARE" as const,
      authSecret: givenNotarySecret(workspace)! };
    await expect(publishNotaryEnablement(input)).rejects.toThrow(/file missing/);
    writeFileSync(pinPubkeyPath, generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }));
    const result = await publishNotaryEnablement(input);
    result.assertCurrent();
    expect(result.progress).toMatchObject({ complete: true, historyReadBack: true, secretReadBack: true });
    expect(verifyTrustConfigSignature(workspace).valid).toBe(true);
    vi.stubEnv("AMC_NOTARY_AUTH_SECRET_FILE", undefined);
    expect(givenNotarySecret(workspace)).toBeUndefined();
    expect(() => captureBootstrapNotaryEnablement({ ...input, requiredSecret: "wrong" })).toThrow(/read back/);
    writeFileSync(pinPubkeyPath, "changed");
    expect(() => result.assertCurrent()).toThrow(/did not complete/);
  } finally { lockVault(workspace); rmSync(root, { recursive: true, force: true }); }
});
