/**
 * The SQLite session start authenticates the existing history (C16 round 10, 71d038e00). It checks integrity under the
 * same workspace-self trust as the JSONL and Postgres writer preflights, so an operator who has not pinned a provider
 * key can still start sessions, while damage, distrust and revocation refuse with a typed, recorded explanation.
 */
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace, signAmcConfig } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { awsKmsProvider } from "../src/keys/providers/awsKms.js";
import { bindPurposeProviderKey } from "../src/keys/purposeProviders.js";
import { signingKeyId } from "../src/keys/algorithmPolicy.js";
import { loadTrustContext } from "../src/trust/index.js";
import { isLlmError } from "../src/llm/llmFailure.js";
import { liveNativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import { SessionService } from "../src/session/sessionService.js";
import { startNativeSessionService } from "../src/session/nativeSessionService.js";
import { lockVault } from "../src/vault/vault.js";
import { historyAuthenticationRefusal, recordStartRefusal, START_REFUSAL_RECORD_WINDOW_MS, startRefusalFinding } from "../src/session/startRefusal.js";
import * as opsAudit from "../src/ops/audit.js";
import { jsonlEventsPath } from "../src/persistence/jsonl/jsonlEventLog.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AWS_ARN, awsFake, fakeKey, publicPem } from "./keys/providerFakes.js";
import { cleanupReceiptAuthorityFixtures, makeReceiptAuthorityFixture } from "./helpers/receiptAuthorityFixture.js";
import { operatorTrustHome, workspaceKeyPem } from "./helpers/trustContext.js";
import { revokeKey, rotatePurposeKeys } from "../src/keys/purposeKeys.js";
import { getSigningPublicKeyPem } from "../src/keys/signingKeys.js";
import { LOCAL_PURPOSES } from "../src/vault/vaultPayload.js";
import { TRUST_LIST_NEXT_STEP } from "../src/session/startRefusal.js";

const OPEN = { agentId: "default", harnessVersion: "start-auth", compositionDigest: "c", policyDigest: "p" };
const roots: string[] = [];
afterEach(() => {
  cleanupReceiptAuthorityFixtures();
  for (const root of roots.splice(0)) { lockVault(join(root, "workspace")); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function startAndClose(workspace: string): string {
  const session = new SessionService(workspace);
  try { session.open(OPEN); } catch (error) { session.disposeWithoutClosing(); throw error; }
  session.close({ reason: "completed" });
  return session.sessionId;
}

function refusal(open: () => unknown): Error {
  try { open(); } catch (error) { return error as Error; }
  throw new Error("the session start was not refused");
}

function plainWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-start-auth-")), home = join(root, "home"), workspace = join(root, "workspace");
  roots.push(root); mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", home); vi.stubEnv("AMC_VAULT_PASSPHRASE", `start-auth-${randomUUID()}`);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

/** Damage one signed row in a disposable ledger, restoring its immutability trigger. */
function damageRow(workspace: string, id: string): void {
  const ledger = openLedger(workspace);
  try {
    const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").get() as { sql: string };
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    try { ledger.db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE id = ?").run(id); }
    finally { ledger.db.exec(trigger.sql); }
  } finally { ledger.close(); }
}

function controlSession(workspace: string): string {
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId: "start-auth-control", runtime: "unknown", binaryPath: "start-auth", binarySha256: sha256Hex("start-auth") });
    const rowId = ledger.appendEvidence({ sessionId: "start-auth-control", runtime: "unknown", eventType: "audit", payload: "control", payloadExt: "txt", inline: true, meta: { auditType: "START_AUTH_CONTROL" } });
    ledger.sealSession("start-auth-control");
    return rowId;
  } finally { ledger.close(); }
}

function refusalRows(workspace: string): Array<Record<string, unknown>> {
  const ledger = openLedger(workspace);
  try {
    return ledger.getAllEvents().filter(event => JSON.parse(event.meta_json).auditType === "SESSION_START_REFUSED")
      .map(event => JSON.parse(event.payload_inline ?? "{}") as Record<string, unknown>);
  } finally { ledger.close(); }
}

describe("recording a refused start", () => {
  test("a refusal that cannot be recorded keeps its code and says so, without the write's own text", () => {
    const refused = historyAuthenticationRefusal("Native session start refused: existing history failed authentication.", ["Event x writer signature invalid"]);
    const workspace = plainWorkspace();
    vi.spyOn(opsAudit, "appendOpsAuditEvent").mockImplementation(() => { throw new Error("/private/host/path/evidence.sqlite is read-only"); });
    const recorded = recordStartRefusal(workspace, "s1", refused) as Error;
    expect(isLlmError(recorded) && recorded.code).toBe("AMC_EVIDENCE_INTEGRITY");
    expect(recorded.message).toBe(`${refused.message} The refusal could not be recorded in the workspace ledger.`);
    expect(startRefusalFinding(recorded)).toBe("Event x writer signature invalid");
    vi.restoreAllMocks();
  });

  test("an error that is not a start refusal passes through unrecorded", () => {
    const other = new Error("unrelated");
    expect(recordStartRefusal(plainWorkspace(), null, other)).toBe(other);
    expect(startRefusalFinding(other)).toBeUndefined();
  });

  test("with no evidence ledger yet, nothing counts as recorded and the record is attempted", () => {
    const workspace = plainWorkspace();
    rmSync(join(workspace, ".amc", "evidence.sqlite"), { force: true });
    const append = vi.spyOn(opsAudit, "appendOpsAuditEvent").mockImplementation(() => ({ eventId: "e", eventHash: "h" }));
    recordStartRefusal(workspace, null, historyAuthenticationRefusal("Refused.", ["Event y event_hash mismatch"]));
    expect(append).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe("session start authentication", () => {
  test("a provider-bound ledger-row key the operator has not pinned does not stop sessions starting", async () => {
    const workspace = plainWorkspace();
    const key = fakeKey("p256"), id = AWS_ARN(`start-auth-${randomUUID()}`), fake = awsFake({ [id]: key });
    const path = join(workspace, ".amc", "amc.config.yaml"), config = YAML.parse(readFileSync(path, "utf8"));
    config.keys = { ...(config.keys ?? {}), refs: { ...(config.keys?.refs ?? {}), "ledger-row": { provider: "aws-kms", id } } };
    writeFileSync(path, YAML.stringify(config)); signAmcConfig(workspace);
    // As `amc keys rotate --purpose ledger-row` does: it binds the key and writes no AMC home pin.
    await bindPurposeProviderKey(workspace, "ledger-row", { passphrase: process.env.AMC_VAULT_PASSPHRASE!, provider: awsKmsProvider(fake.call), delegation: { maxEvents: 10_000 } });
    const first = startAndClose(workspace), second = startAndClose(workspace);
    expect(first).not.toBe(second);
    // Default verification is unchanged: an unpinned issuer is still not trusted there.
    const verdict = verifyLedgerIntegrity(workspace, { trust: loadTrustContext() });
    expect(verdict.ok).toBe(false);
    expect(verdict.chain.errors.join("; ")).toContain("issuer not-pinned");
  });

  test("a provider-held receipt authority the operator has not pinned does not stop sessions starting", async () => {
    const f = makeReceiptAuthorityFixture();
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(f.root, "controls"));
    await f.own();
    f.evidence();
    expect(startAndClose(f.workspace)).toMatch(/^[0-9a-f-]{36}$/);
    const verdict = verifyLedgerIntegrity(f.workspace, { trust: loadTrustContext() });
    expect(verdict.ok).toBe(false);
    // The default verifier names why the receipt authority was not admitted.
    expect(verdict.chain.errors).toContain("receipt authority or signed SQL receipt prefix is unreadable, invalid or not admitted: receipt authority issuer not-pinned");
    expect(verifyLedgerIntegrity(f.workspace, { trust: f.trust() }).ok).toBe(true);
  });

  test("an operator's distrust of the receipt authority issuer still refuses the start", async () => {
    const f = makeReceiptAuthorityFixture();
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(f.root, "controls"));
    await f.own();
    f.evidence();
    const operatorHome = operatorTrustHome([], [{ keyId: signingKeyId(publicPem(f.a))!, distrustedFrom: null, reason: "key-compromise",
      note: "operator distrusts the receipt provider key", source: "operator" }]);
    cpSync(join(operatorHome, "trust"), join(f.root, "home", "trust"), { recursive: true }); rmSync(operatorHome, { recursive: true, force: true });
    const error = refusal(() => startAndClose(f.workspace));
    expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
    expect(error.message).toContain("receipt authority issuer distrusted");
  });

  test("a routine ledger-row rotation and a superseded revocation of the retired key do not stop sessions starting", () => {
    const workspace = plainWorkspace();
    startAndClose(workspace);
    const retired = getSigningPublicKeyPem(workspace, "ledger-row");
    const sharing = LOCAL_PURPOSES.filter(purpose => getSigningPublicKeyPem(workspace, purpose) === retired);
    rotatePurposeKeys({ workspace, purposes: [...sharing], passphrase: process.env.AMC_VAULT_PASSPHRASE });
    startAndClose(workspace);
    revokeKey(workspace, "ledger-row", signingKeyId(retired)!, "superseded");
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
  });

  // Distrust beats every pin, so operator distrust that cannot be read is refused, never skipped (as the Postgres writer
  // and compaction already do); the refusal names the list and its expiry.
  test("an expired operator trust list in the AMC home refuses the start and says which list expired", () => {
    const workspace = plainWorkspace();
    startAndClose(workspace);
    const operatorHome = operatorTrustHome([{ publicKeyPem: workspaceKeyPem(workspace, "auditor"), purposes: ["artifact-seal"] }]);
    cpSync(join(operatorHome, "trust"), join(process.env.AMC_HOME!, "trust"), { recursive: true }); rmSync(operatorHome, { recursive: true, force: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 3 * 86_400_000);
      const refused = refusal(() => startAndClose(workspace)).message;
      expect(refused).toMatch(/^TRUST_LIST_EXPIRED: list "test-operator" expired at /);
      expect(refused).toContain(TRUST_LIST_NEXT_STEP); // upgrade qualification: the refusal says how to renew the list
    } finally { vi.useRealTimers(); }
  });

  test("damaged history refuses the start with the integrity code, the first failing row and one recorded refusal per hour", () => {
    const workspace = plainWorkspace();
    expect(startAndClose(workspace)).toMatch(/^[0-9a-f-]{36}$/);
    // Written after this machine's verified mark, so the start authenticates it (sessionStartMark.ts).
    const rowId = controlSession(workspace);
    damageRow(workspace, rowId);
    for (const open of [() => startAndClose(workspace), () => startNativeSessionService(workspace, { ...OPEN, sessionId: "start-auth-native" }),
      () => startAndClose(workspace)]) {
      const error = refusal(open);
      expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
      expect(liveNativeFailureGuidance(error).code).toBe("AMC_EVIDENCE_INTEGRITY");
      expect(error.message).toContain("Native session start refused: existing history failed authentication.");
      expect(error.message).toContain(`First failure: Event ${rowId} writer signature invalid`);
      expect(error.message).toContain("amc verify");
    }
    const first = refusalRows(workspace);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ code: "AMC_EVIDENCE_INTEGRITY", firstFailure: `Event ${rowId} writer signature invalid`, sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const ledger = openLedger(workspace);
    try { expect(ledger.db.prepare("SELECT 1 FROM sessions WHERE session_id = ?").get("start-auth-native")).toBeUndefined(); }
    finally { ledger.close(); }
    // An hour later the same finding is recorded again, once.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + START_REFUSAL_RECORD_WINDOW_MS + 60_000);
      refusal(() => startAndClose(workspace)); refusal(() => startAndClose(workspace));
      expect(refusalRows(workspace)).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  test("a JSONL writer on damaged history refuses with the same code, names the first failing row and records it once", () => {
    const workspace = plainWorkspace();
    vi.stubEnv("AMC_SESSION_STORE", "jsonl");
    const sessionId = startAndClose(workspace);
    const path = jsonlEventsPath(workspace), lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    const damaged = JSON.parse(lines[0]!) as { id: string; writer_sig: string };
    writeFileSync(path, [JSON.stringify({ ...damaged, writer_sig: "00" }), ...lines.slice(1)].join("\n") + "\n");
    for (const open of [() => startAndClose(workspace), () => startNativeSessionService(workspace, { ...OPEN, sessionId: "start-auth-jsonl" })]) {
      const error = refusal(open);
      expect(isLlmError(error) && error.code).toBe("AMC_EVIDENCE_INTEGRITY");
      expect(liveNativeFailureGuidance(error).code).toBe("AMC_EVIDENCE_INTEGRITY");
      expect(error.message).toContain("JSONL writer refused: existing history failed authentication.");
      expect(error.message).toContain(`First failure: Event ${damaged.id}`);
    }
    const rows = refusalRows(workspace);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: "AMC_EVIDENCE_INTEGRITY", firstFailure: expect.stringContaining(`Event ${damaged.id}`) });
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
