import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { Command } from "commander";
import { registerSessionCheckCommand } from "../../src/cli-session-check-command.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { renderVerifyReport, verifyAgentRun, otherSessionOpen, soundBesideOpenSessions, waitingSessions } from "../../src/agent/runReport.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { quarantineAtTerminal } from "../helpers/acceptHeadAsPerson.js";
import { pinnedTrust, pinWorkspaceMonitor } from "../helpers/trustContext.js";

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

async function setAsideChat(workspace: string, fingerprint: string): Promise<void> {
  const store = openSessionEventStore(workspace);
  try { store.appendSessionEvent({ sessionId: "orphan-fixture", runtime: "unknown", eventType: "audit", meta: {} }); } finally { store.close(); }
  await quarantineAtTerminal(workspace, "orphan-fixture", "quarantine", { expectedMonitorFingerprint: fingerprint });
}

test("a run beside a quarantined session never reads as plainly verified", async () => {
  const { workspace, sessionId, trust, fingerprint } = finishedSession();
  await setAsideChat(workspace, fingerprint);
  expect((await verifyAgentRun(workspace, sessionId, trust)).ok).toBe(false);
  const report = await verifyAgentRun(workspace, sessionId, trust, { allowQuarantinedSessions: true });
  expect(report).toMatchObject({ ok: false, integrityOk: true, scope: "ledger-with-quarantined-sessions", quarantinedSessions: ["orphan-fixture"] });
  expect(soundBesideOpenSessions(report)).toBe(true);
  expect(soundBesideOpenSessions({ ...report, sessionId: "orphan-fixture" })).toBe(false);
  const lines = renderVerifyReport(report).split("\n");
  expect(lines[0]).toBe(`session ${sessionId}: VERIFIED WITH QUARANTINED SESSIONS`);
  expect(lines).toContain("  quarantined         orphan-fixture. Run amc session verify --orphans for details.");
}, LOADED_MS);

async function checkChat(workspace: string, sessionId: string) {
  const cwd = process.cwd(), previous = process.exitCode;
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    process.chdir(workspace);
    const cli = new Command().exitOverride();
    registerSessionCheckCommand(cli.command("session"));
    await cli.parseAsync(["session", "check", sessionId], { from: "user" });
    return { words: output.mock.calls.flat().join("\n"), code: process.exitCode };
  } finally {
    output.mockRestore();
    process.chdir(cwd);
    process.exitCode = previous;
  }
}

function waitingLine(id: string, neighbours: readonly string[]): string {
  let length = 4;
  while (neighbours.some(other => other !== id && other.startsWith(id.slice(0, length)))) length++;
  return `The check of the whole folder still waits for the chat “New chat” (${id.slice(0, length)}).`;
}

test.each([true, false])("session check names the waiting chats and only passes with a confirmed key (confirmed %s)", async confirmed => {
  const { workspace, open, sessionId } = finishedSession();
  clearAgentMarkersForTest();
  if (confirmed) pinWorkspaceMonitor(workspace);
  const others = [open(), open()];
  try {
    const { words, code } = await checkChat(workspace, sessionId);
    expect(words).toContain(confirmed ? "Checked:" : "Half checked:");
    const neighbours = [sessionId, ...others.map(other => other.sessionId)];
    for (const other of others) expect(words).toContain(waitingLine(other.sessionId, neighbours));
    expect(words.match(/The check of the whole folder still waits/g)).toHaveLength(2);
    if (confirmed) expect(code).toBe(0);
    else expect(code).not.toBe(0);
  } finally {
    for (const other of others) other.close({ reason: "completed" });
  }
}, LOADED_MS);

test.each([true, false])("session check distinguishes a sound chat from open and set-aside neighbours (confirmed %s)", async confirmed => {
  const { workspace, open, sessionId, fingerprint } = finishedSession();
  await setAsideChat(workspace, fingerprint);
  if (confirmed) pinWorkspaceMonitor(workspace);
  const other = open();
  try {
    const { words, code } = await checkChat(workspace, sessionId);
    expect(words).toContain(confirmed ? "Not checked to the end: AMC found no fault" : "Half checked:");
    expect(words).toContain("somebody set them aside");
    expect(words).toContain(waitingLine(other.sessionId, [sessionId]));
    expect(words).toContain(`amc chat --session ${other.sessionId}`);
    expect(words).not.toContain("This record does not check out");
    expect(code).not.toBe(0);
  } finally { other.close({ reason: "completed" }); }
}, LOADED_MS);

test("another open chat never excuses a fault in the checked record", async () => {
  const { workspace, open, sessionId, trust } = finishedSession();
  const other = open();
  try {
    const run = await verifyAgentRun(workspace, sessionId, trust);
    expect(waitingSessions(run)).toEqual([otherSessionOpen(other.sessionId)]);
    expect(soundBesideOpenSessions(run)).toBe(true);
    for (const fault of [{ ledgerOk: false }, { unsignedRowIds: ["row"] }, { erasureInspectionError: "unreadable" },
      { sessionChainErrors: [...run.sessionChainErrors, "broken chain"] }, { requests: [{ headerEventId: "r", detail: "unreadable", status: "unreconstructable" as const }] }]) {
      expect(soundBesideOpenSessions({ ...run, ...fault })).toBe(false);
    }
  } finally { other.close({ reason: "completed" }); }
}, LOADED_MS);

test("session checks require a finished target even beside another open chat", async () => {
  const { workspace, open, trust } = finishedSession();
  const target = open(), other = open();
  try {
    const report = await verifyAgentRun(workspace, target.sessionId, trust);
    expect(soundBesideOpenSessions(report)).toBe(false);
    expect(waitingSessions(report)).toEqual([otherSessionOpen(other.sessionId)]);
  } finally {
    other.close({ reason: "completed" });
    target.close({ reason: "completed" });
  }
}, LOADED_MS);

test("a sound session has readable evidence and each wait names a distinct other session", async () => {
  const { workspace, open, sessionId, trust } = finishedSession();
  const other = open();
  try {
    const report = await verifyAgentRun(workspace, sessionId, trust);
    const wait = otherSessionOpen(other.sessionId);
    for (const detail of [
      { payloadsNotEvaluated: ["locked"] },
      { quarantinedSessions: [sessionId] },
      { requests: [{ headerEventId: "header", status: "payload-erased" as const, detail: null }] },
      { unfinalizedSessions: [sessionId], sessionChainErrors: [otherSessionOpen(sessionId)] },
      { unfinalizedSessions: [other.sessionId, other.sessionId], sessionChainErrors: [wait, "broken chain"] }
    ]) expect.soft(soundBesideOpenSessions({ ...report, ...detail }), JSON.stringify(detail)).toBe(false);
  } finally { other.close({ reason: "completed" }); }
}, LOADED_MS);
