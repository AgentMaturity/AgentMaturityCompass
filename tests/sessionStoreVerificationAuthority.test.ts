/**
 * sessionStoreVerification.ts paths the store tests do not reach: a provider-bound or unreadable ledger-row binding
 * (local and streamed authority), the streamed session-id set, a lifecycle check finished
 * without the events to revisit, and the payload and sealed-metadata checks of a protected-ledger workspace. Disposable native sessions.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toggles = vi.hoisted(() => ({ bound: "real" as "real" | "bound" | "throw-error" | "throw-string" }));
vi.mock("../src/keys/keyset.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/keys/keyset.js")>();
  return {
    ...real,
    boundProviderKey: (...args: Parameters<typeof real.boundProviderKey>) => {
      if (toggles.bound === "bound") return { binding: {}, publicKeyPem: "provider" } as never;
      if (toggles.bound === "throw-error") throw new Error("key set incomplete fixture");
      if (toggles.bound === "throw-string") throw "not an Error";
      return real.boundProviderKey(...args);
    }
  };
});

import { initWorkspace } from "../src/workspace.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { beginStoredSessionMetadataVerification, verifyStoredSessionEventMetadata, verifyStoredSessionEvents } from "../src/persistence/sessionStoreVerification.js";
import { SessionService } from "../src/session/sessionService.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";
import YAML from "yaml";
import { openLedger } from "../src/ledger/ledger.js";
import { closeLedgerDataKeys } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";

const OPEN = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const roots: string[] = [];
beforeEach(() => { toggles.bound = "real"; });
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function closedSessionRows() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-ssv-authority-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const service = new SessionService(root);
  service.open(OPEN);
  service.startTurn({ trigger: "user" }); service.recordUserMessage("hello"); service.endTurn({ reason: "complete" }); service.sealTurn();
  const sessionId = service.sessionId;
  service.close({ reason: "complete" });
  const store = openSessionEventStore(root, undefined, { readOnly: true });
  try { return { root, sessionId, events: store.readAllEvents() }; } finally { store.close(); }
}

describe("session verification authority", () => {
  it("the streamed verifier refuses a provider-bound ledger key and stays inactive", () => {
    const { root, events } = closedSessionRows();
    toggles.bound = "bound";
    const verifier = beginStoredSessionMetadataVerification(root, {}, () => false);
    expect(verifier.visitEvent(events[0]!)).toBe(false);
    const result = verifier.finish();
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Provider-backed session rows cannot be opened by the bounded local verifier");
  });

  it("reports a binding that cannot be read, with its message or a fixed text for a non-Error", () => {
    const { root } = closedSessionRows();
    toggles.bound = "throw-error";
    expect(beginStoredSessionMetadataVerification(root, {}, () => false).finish().errors).toContain("key set incomplete fixture");
    toggles.bound = "throw-string";
    expect(beginStoredSessionMetadataVerification(root, {}, () => false).finish().errors).toContain("Local session authority could not be checked");
    expect(beginStoredSessionMetadataVerification(root, { localAuthorityOnly: true }, () => false).finish().errors)
      .toContain("Local session authority could not be checked");
  });

  it("the bounded local verifier refuses a provider-bound ledger key", () => {
    const { root } = closedSessionRows();
    const pin = sha256Hex(getPublicKeyPem(root, "monitor"));
    toggles.bound = "bound";
    const result = beginStoredSessionMetadataVerification(root, { localAuthorityOnly: true, expectedMonitorFingerprint: pin }, () => false).finish();
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Provider-backed session rows cannot be opened by the bounded local verifier");
  });
});

describe("streamed snapshot checks", () => {
  it("lists the sessions seen and fails lifecycle checks it could not revisit", () => {
    const { root, sessionId, events } = closedSessionRows();
    const verifier = beginStoredSessionMetadataVerification(root, { requireSessionRecords: true }, () => false);
    for (const event of events) expect(verifier.visitEvent(event)).toBe(true);
    expect([...verifier.sessionIds()]).toContain(sessionId);
    const result = verifier.finish();
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Session lifecycle references could not be fully checked against the verified snapshot");
  });
});

describe("protected-ledger payload check", () => {
  afterEach(() => { closeLedgerDataKeys(); vi.unstubAllEnvs(); });

  it("authenticates payloads through the protected reader and names one that does not authenticate", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-ssv-protected-")));
    roots.push(root);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "ssv-protected-vault-fixture");
    vi.stubEnv("AMC_NO_SIGN", "0");
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    vi.stubEnv("AMC_HOME", join(root, "amc-home"));
    const config = loadOpsPolicy(root);
    Object.assign(config.opsPolicy.encryption, { protectedLedger: true, ledgerEncryptionEnabled: false, blobEncryptionEnabled: false });
    writeFileSync(opsPolicyPath(root), YAML.stringify(config));
    signOpsPolicy(root);
    await encryptExistingLedger(root);
    const ledger = openLedger(root);
    let rowId: string;
    try {
      ledger.startSession({ sessionId: "ssv-protected", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
      rowId = ledger.appendEvidence({ runtime: "unknown", eventType: "stdout", payload: "protected payload", meta: { source: "test" }, sessionId: "ssv-protected", inline: true });
      ledger.sealSession("ssv-protected");
    } finally { ledger.close(); }
    const rows = () => { const reader = openLedger(root, { readonly: true }); try { return reader.getAllEvents(); } finally { reader.close(); } };
    expect(verifyStoredSessionEvents(root, rows()).errors.filter(error => /payload/.test(error))).toEqual([]);
    const tampered = rows().map(event => event.id === rowId ? { ...event, payload_inline: "protected payload" } : event);
    expect(verifyStoredSessionEvents(root, tampered).errors).toContain(`Event ${rowId} payload authentication failed`);
    // Sealed metadata that does not open is an authentication failure, not malformed JSON.
    const sealed = rows().find(event => event.id === rowId)!;
    const flipped = sealed.meta_json.slice(0, -4) + (sealed.meta_json.slice(-4, -3) === "A" ? "B" : "A") + sealed.meta_json.slice(-3);
    const forged = rows().map(event => event.id === rowId ? { ...event, meta_json: flipped } : event);
    expect(verifyStoredSessionEventMetadata(root, forged).errors).toContain(`Event ${rowId} metadata authentication failed`);
    // The full verdict reports the same finding instead of throwing out of its history-rule pass.
    const full = verifyStoredSessionEvents(root, forged);
    expect(full.ok).toBe(false);
    expect(full.errors).toContain(`Event ${rowId} metadata authentication failed`);
    expect(full.errors).toContain("Session history rules not checked: stored metadata did not authenticate");
  }, 30_000);
});
