import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { issuanceChecks, issuanceContext, verifyLedgerForIssuance } from "../src/ledger/issuanceVerification.js";
import { ledgerIssuanceVerdict, MONITOR_PIN_STEP } from "../src/ledger/ledgerIssuanceVerdict.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const roots: string[] = [];
let workspace = "";

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "amc-issuance-"));
  roots.push(root);
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "issuance-verification-fixture");
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => {
  removeLayer();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("issuers verify the live store under the operator's trust context", () => {
  it("a brand-new workspace whose monitor key nobody pinned gets no verified verdict, and the refusal names the pin step", () => {
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.ok).toBe(false);
    expect(verdict.notClean).toBe("monitor-key-not-pinned");
    expect(verdict.errors.join("\n")).toContain(MONITOR_PIN_STEP.slice(0, 60));
  });

  it("the same workspace issues once the operator pins its monitor key", () => {
    pinWorkspaceMonitor(workspace);
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.errors).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  it("a pin recorded for another key (a replaced monitor key) refuses", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
    const verdict = verifyLedgerForIssuance(workspace);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join("\n")).toContain("does not match the expected");
  });

  it("workspace self-trust never counts as a pin", () => {
    const self = ledgerIssuanceVerdict(verifyLedgerIntegrity(workspace, { headAnchor: true, trust: workspaceSelfTrust(workspace) }));
    expect(self.ok).toBe(false);
    expect(self.notClean).toBe("monitor-key-not-pinned");
  });
});

describe("the issuance setting (M2-2)", () => {
  const config = (body: string) => writeFileSync(join(workspace, ".amc", "amc.config.yaml"), body);

  it("defaults to no strict checks", () => {
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: false, requireSealCheck: false });
  });

  it("the workspace config can require both; requiring needs no signature", () => {
    config("issuance:\n  requireHeadAnchor: true\n  requireSealCheck: true\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("an unparsable issuance block requires both", () => {
    config("issuance:\n  requireHeadAnchor: maybe\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("a config whose signature no longer verifies cannot lower the requirement", () => {
    writeFileSync(join(workspace, ".amc", "amc.config.yaml.sig"), "{\"not\":\"a signature\"}");
    config("issuance:\n  requireHeadAnchor: false\n");
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: true, requireSealCheck: true });
  });

  it("the organisation floor requires a check the workspace does not", () => {
    installLayer({ issuance: { requireSealCheck: true } });
    expect(issuanceChecks(workspace)).toEqual({ requireHeadAnchor: false, requireSealCheck: true });
  });

  it("a required head anchor this machine cannot check refuses, named; a matched one issues", () => {
    pinWorkspaceMonitor(workspace);
    const strict = { ...issuanceContext(workspace), checks: { requireHeadAnchor: true } };
    expect(verifyLedgerForIssuance(workspace, strict).ok).toBe(true);
    vi.stubEnv("AMC_HOME", join(workspace, "..", "another-machine")); // a machine with no record of where this evidence ended
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(workspace, "..", "another-machine", "checkpoints"));
    const verdict = verifyLedgerForIssuance(workspace, strict);
    expect(verdict.headAnchor?.checked).toBe(false);
    expect(verdict.notClean).toBe("head-anchor-unavailable");
    expect(verifyLedgerForIssuance(workspace, { ...strict, checks: {} }).ok).toBe(true);
  });
});

import Database from "better-sqlite3";
import { existsSync, renameSync } from "node:fs";
import { orgScoreCliAsync } from "../src/org/orgCli.js";
import { latestOrgScorecardPath } from "../src/org/orgScorecard.js";
import { lockVault } from "../src/vault/vault.js";
import * as keys from "../src/ledger/encryption/dataKeys.js";
import { KeyProviderError } from "../src/keys/provider.js";
import { compactReleasedSession, inspectSessionCompaction } from "../src/session/sessionCompactionWorkflow.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { protectChatRecords, seedChat } from "./helpers/recordedChat.js";

function closeKeys(): void {
  keys.closeLedgerDataKeys(workspace);
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
}

function shortened(): void {
  seedChat(workspace, "notes", "Read the letter", "The letter says yes.".repeat(1000));
  const plan = inspectSessionCompaction(workspace, "notes");
  compactReleasedSession({ workspace, sessionId: "notes", expectedHeadHash: plan.headEventHash, mode: "replace",
    originEventIds: [plan.entries.at(-1)!.originEventId], replacement: "Yes", reason: "Keep the answer" });
}

async function refusedScore(): Promise<Error> {
  const failure: unknown = await orgScoreCliAsync({ workspace, window: "14d" }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  const latest = latestOrgScorecardPath(workspace);
  expect(existsSync(latest)).toBe(false);
  expect(existsSync(latest + ".sig")).toBe(false);
  return failure as Error;
}

describe("org score checks the live ledger before signing", () => {
  it.each(["released", "sealed", "shortened"] as const)("explains a locked record in a %s chat", async end => {
    if (end !== "shortened") {
      // This record is protected from its first row. A migrated row needs the key even to recompute its original hash.
      workspace = join(workspace, "..", "protected");
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
    }
    pinWorkspaceMonitor(workspace);
    if (end === "shortened") shortened();
    else {
      await protectChatRecords(workspace);
      seedChat(workspace, "notes", "Read the letter", "Yes", { end });
    }
    expect(verifyLedgerForIssuance(workspace).errors).toEqual([]);
    closeKeys();
    const verdict = verifyLedgerForIssuance(workspace, undefined, true);
    expect(verdict.errors.length).toBeGreaterThan(0);
    const failure = await refusedScore();
    expect(failure.message, verdict.errors.join("\n")).toContain("Vault locked. An organisation scorecard is refused");
    expect(failure.message).toContain("AMC_VAULT_PASSPHRASE_FILE");
  });

  it("keeps a changed row as the reason and the locked key as the cause", async () => {
    pinWorkspaceMonitor(workspace);
    shortened();
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      db.exec("DROP TRIGGER IF EXISTS no_update_evidence; DROP TRIGGER IF EXISTS protect_evidence_immutable");
      expect(db.prepare("UPDATE evidence_events SET writer_sig = 'changed' WHERE event_type = 'user/message'").run().changes).toBe(1);
    } finally { db.close(); }
    closeKeys();
    const failure = await refusedScore();
    expect(failure.message).toContain("the evidence ledger is not clean enough");
    expect(failure.cause).toMatchObject({ message: expect.stringContaining("Vault locked.") });
  });

  it("names the ledger when the text of a shortened answer is gone", async () => {
    pinWorkspaceMonitor(workspace);
    shortened();
    const answer = readNativeSessionEvents(workspace, "notes").find(row => row.event_type === "assistant/block")!;
    const file = join(workspace, (answer.canonical_payload_path ?? answer.payload_path)!);
    renameSync(file, file + ".saved");
    const failure = await refusedScore();
    expect(failure.message).toContain("the evidence ledger is not clean enough");
    expect(failure.message).toMatch(/missing|not found/i);
  });

  it("names the ledger when an outside service cannot open a protected record", async () => {
    pinWorkspaceMonitor(workspace);
    await protectChatRecords(workspace);
    seedChat(workspace, "notes", "Read the letter", "Yes");
    closeKeys();
    const unavailable = vi.spyOn(keys, "dataKeySync").mockImplementation(() => {
      throw new KeyProviderError("KEY_PROVIDER_UNAVAILABLE", "aws-kms", "offline");
    });
    try {
      const failure = await refusedScore();
      expect(unavailable).toHaveBeenCalled();
      expect(failure.message).toContain("the evidence ledger is not clean enough");
      expect(failure.message).not.toContain("Vault locked.");
    } finally { unavailable.mockRestore(); }
  });
});
