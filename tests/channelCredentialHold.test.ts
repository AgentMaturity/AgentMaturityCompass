import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { addUser, initUsersConfig, revokeUser } from "../src/auth/authApi.js";
import { registerTenant, resetDataResidencyState } from "../src/compliance/dataResidency.js";
import { finishChannelWrite, startChannelWrite } from "../src/integrations/channelRecovery.js";
import { initIntegrationsConfig, integrationsConfigPath } from "../src/integrations/integrationStore.js";
import { DeletionDenied } from "../src/residency/deletionGate.js";
import { initLegalHoldRegistry, issueScopedLegalHold, releaseScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { sha256Hex } from "../src/utils/hash.js";
import { getVaultSecret, lockVault, setVaultSecret } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

// The order of saved settings has its own tests (connectionsWrite); this one is about what a hold keeps.
vi.mock("../src/integrations/integrationStore.js", async importOriginal =>
  ({ ...await importOriginal<typeof import("../src/integrations/integrationStore.js")>(), assertConnectorConfigGeneration: () => undefined }));

test("a legal hold keeps a credential that would go, and stops neither accounts nor a finished channel change", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-account-channel-hold-"));
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "owner", password: randomUUID() });
    initIntegrationsConfig(workspace);
    const config = integrationsConfigPath(workspace), reviewId = randomUUID(), credential = randomUUID();
    const slot = "integrations/example/credential";
    const current = startChannelWrite(workspace, { reviewId, id: "example", before: sha256Hex(readFileSync(config)),
      oldSignature: sha256Hex(readFileSync(config + ".sig")), after: sha256Hex("unused"), disconnect: false,
      added: sha256Hex(credential), detach: null });
    setVaultSecret(workspace, slot, credential, null);
    registerTenant({ tenantId: "test-team", workspaceId: "test-workspace", region: "us-east-1" }, workspace);
    initLegalHoldRegistry(workspace);
    const holdNow = () => issueScopedLegalHold({ workspace, scope: { tenantId: "test-team", workspaceIds: [], sessionIds: [],
      dataKinds: ["blobs", "token-vault"] }, reason: "Retain credentials", issuedBy: "owner" });
    const hold = holdNow();
    const finish = () => finishChannelWrite(workspace, reviewId, current);
    expect(finish).toThrow(DeletionDenied);
    current();
    expect(getVaultSecret(workspace, slot) === credential).toBe(true);
    // Somebody who leaves can be switched off while the hold is in force.
    addUser({ workspace, username: "second", password: randomUUID(), roles: ["AUDITOR"] });
    revokeUser({ workspace, username: "second" });
    expect(releaseScopedLegalHold(workspace, hold.holdId)).toBe(true);
    expect(finish()).toBe(false);
    expect(getVaultSecret(workspace, slot)).toBeNull();
    expect(getVaultSecret(workspace, "connection-history/channel-write")).toBeNull();

    // A channel whose settings are saved has nothing to remove, so the next hold does not keep it unfinished.
    holdNow();
    const saved = startChannelWrite(workspace, { reviewId, id: "example", before: null, oldSignature: null,
      after: sha256Hex(readFileSync(config)), disconnect: false, added: sha256Hex(credential), detach: null });
    setVaultSecret(workspace, slot, credential, null);
    expect(finishChannelWrite(workspace, reviewId, saved)).toBe(true);
    expect(getVaultSecret(workspace, slot) === credential).toBe(true);
  } finally {
    resetDataResidencyState();
    lockVault(workspace);
    rmSync(workspace, { recursive: true, force: true });
  }
});
