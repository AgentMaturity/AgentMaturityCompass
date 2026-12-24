import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { renderVerifyReport, verifyAgentRun } from "../../src/agent/runReport.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { quarantineAtTerminal } from "../helpers/acceptHeadAsPerson.js";
import { pinnedTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    lockVault(join(root, "workspace"));
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function finishedSession() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-other-sessions-")));
  roots.push(root);
  mkdirSync(join(root, "home"), { mode: 0o700 });
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  const workspace = join(root, "workspace");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const open = () => {
    const session = new SessionService(workspace);
    session.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    return session;
  };
  const target = open();
  target.close({ reason: "completed" });
  const publicKeyPem = getPublicKeyPem(workspace, "monitor");
  return { workspace, open, sessionId: target.sessionId, fingerprint: sha256Hex(publicKeyPem),
    trust: pinnedTrust([{ publicKeyPem, purposes: ["ledger-row"] }]) };
}

test("a finished run waits for another open session, and the report says which one and what to do", async () => {
  const { workspace, open, sessionId, trust } = finishedSession();
  const other = open();
  const waiting = await verifyAgentRun(workspace, sessionId, trust);
  expect(waiting).toMatchObject({ ok: false, ledgerOk: true, unfinalizedSessions: [other.sessionId] });
  const lines = renderVerifyReport(waiting).split("\n");
  expect(lines[0]).toBe(`session ${sessionId}: NOT VERIFIED`);
  expect(lines).toContain(`  scope               complete-ledger (not finalized: ${other.sessionId})`);
  expect(lines.at(-1)).toContain("amc session recover <id> --close");
  other.close({ reason: "completed" });
  const verified = await verifyAgentRun(workspace, sessionId, trust);
  expect(verified.ok).toBe(true);
  expect(renderVerifyReport(verified)).toContain(`session ${sessionId}: VERIFIED\n`);
  expect(renderVerifyReport(verified)).not.toContain("amc session recover");
}, LOADED_MS);

test("a run beside a quarantined session never reads as plainly verified", async () => {
  const { workspace, sessionId, trust, fingerprint } = finishedSession();
  const store = openSessionEventStore(workspace);
  try { store.appendSessionEvent({ sessionId: "orphan-fixture", runtime: "unknown", eventType: "audit", meta: {} }); } finally { store.close(); }
  await quarantineAtTerminal(workspace, "orphan-fixture", "quarantine", { expectedMonitorFingerprint: fingerprint });
  expect((await verifyAgentRun(workspace, sessionId, trust)).ok).toBe(false);
  const report = await verifyAgentRun(workspace, sessionId, trust, { allowQuarantinedSessions: true });
  expect(report).toMatchObject({ ok: false, integrityOk: true, scope: "ledger-with-quarantined-sessions", quarantinedSessions: ["orphan-fixture"] });
  const lines = renderVerifyReport(report).split("\n");
  expect(lines[0]).toBe(`session ${sessionId}: VERIFIED WITH QUARANTINED SESSIONS`);
  expect(lines).toContain("  quarantined         orphan-fixture. Run amc session verify --orphans for details.");
}, LOADED_MS);
