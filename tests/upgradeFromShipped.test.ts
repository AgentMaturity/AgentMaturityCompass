import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderVerifyReport, verifyAgentRun } from "../src/agent/runReport.js";
import { openLedger } from "../src/ledger/ledger.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { reportEvidenceIntegrityRefusal } from "../src/cli/agentLoopContinuityOptions.js";
import { historyAuthenticationRefusal, TRUST_LIST_NEXT_STEP } from "../src/session/startRefusal.js";
import { initWorkspace } from "../src/workspace.js";
import { acceptHeadAsPerson } from "./helpers/acceptHeadAsPerson.js";

/**
 * Upgrade qualification (2026-11-27): a workspace the shipped build (d741ef44c) filled holds sessions that build never
 * finished, such as a turn killed while it waited for an approval. Verifying any old session then fails on them, and the
 * operator needs the step that closes them, not only the finding.
 */
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-upgrade-ws-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-upgrade-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "control-checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "upgrade-qualification-pass");
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  return dir;
}

describe("agent-loop verify after an upgrade with an unfinished session", () => {
  it("names the finding and the step that closes the unfinished session", async () => {
    const dir = workspace();
    const digest = "d".repeat(64);
    const open = (sessionId: string): SessionService => {
      const service = new SessionService(dir, openSessionEventStore(dir, "sqlite"));
      service.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
      return service;
    };
    const sealed = open("sealed-before-upgrade");
    sealed.close({ reason: "complete" });
    sealed.disposeWithoutClosing();
    open("killed-while-waiting").disposeWithoutClosing();
    vi.useFakeTimers({ now: Date.now() + 24 * 3_600_000, toFake: ["Date"] }); // the process that held it is long gone
    const report = await verifyAgentRun(dir, "sealed-before-upgrade");
    expect(report.scope).toBe("complete-ledger");
    expect(report.unfinalizedSessions).toEqual(["killed-while-waiting"]);
    const text = renderVerifyReport(report);
    expect(text).toContain("! Session killed-while-waiting is not finalized");
    expect(text).toContain("Next: amc session verify lists which of these sessions were interrupted. Close an interrupted one with "
      + "amc session recover <id> --close, or finish an open one with amc agent-loop run --session <id>, then verify again.");
  });

  it("says nothing about recovery when every other session is finalized", async () => {
    const dir = workspace();
    const ledger = openLedger(dir);
    try {
      ledger.startSession({ sessionId: "only-session", runtime: "amc", binaryPath: "fixture", binarySha256: "c".repeat(64) });
      ledger.sealSession("only-session");
    } finally { ledger.close(); }
    const text = renderVerifyReport(await verifyAgentRun(dir, "only-session"));
    expect(text).not.toContain("amc session recover");
  });
});

describe("restoring the evidence from before the upgrade", () => {
  const STORE = ["evidence.sqlite", "evidence.sqlite-wal", "evidence.sqlite-shm"];
  const copyStore = (from: string, to: string) => {
    closeAllSqlitePools(); // each step is its own process in an operator's hands; no pooled handle survives a file swap
    for (const name of STORE) {
      rmSync(join(to, name), { force: true });
      if (existsSync(join(from, name))) copyFileSync(join(from, name), join(to, name));
    }
  };
  const runSession = (dir: string, sessionId: string): void => {
    const digest = "e".repeat(64);
    const service = new SessionService(dir, openSessionEventStore(dir, "sqlite"));
    try {
      service.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
      service.close({ reason: "complete" });
    } finally { service.disposeWithoutClosing(); }
  };

  const opsRow = (dir: string, sessionId: string): void => {
    const ledger = openLedger(dir);
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "f".repeat(64) });
      ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", meta: { auditType: "FIXTURE", trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
  };

  const cutoverRestarts = (home: string): string[] => Object.keys((JSON.parse(readFileSync(join(home, "state", "high-water.json"), "utf8")) as
    { entries: Record<string, unknown> }).entries).filter(key => key.startsWith("session-seal-boundary-epoch:"));

  it("an accepted copy that still holds the cutover keeps it", async () => {
    const dir = workspace();
    const amc = join(dir, ".amc");
    const saved = realpathSync(mkdtempSync(join(tmpdir(), "amc-upgrade-copy-")));
    dirs.push(saved);
    runSession(dir, "after-the-cutover");
    copyStore(amc, saved); // taken after the cutover was recorded
    runSession(dir, "newest");
    copyStore(saved, amc);
    await acceptHeadAsPerson(dir, "restored a copy taken after the upgrade");
    expect(cutoverRestarts(process.env.AMC_HOME!)).toEqual([]);
    runSession(dir, "after-accept");
  });

  it("after amc session accept-head, sessions start again: the seal format cutover restarts with the accepted store", async () => {
    const dir = workspace();
    const amc = join(dir, ".amc");
    const saved = realpathSync(mkdtempSync(join(tmpdir(), "amc-upgrade-copy-")));
    const upgradedHome = realpathSync(mkdtempSync(join(tmpdir(), "amc-upgrade-home-")));
    dirs.push(saved, upgradedHome);
    opsRow(dir, "ops-before-upgrade");
    copyStore(amc, saved); // the copy an operator takes before upgrading
    // The shipped build kept no seal cutover on this machine; the upgraded build's first seal records one, past the copy.
    vi.stubEnv("AMC_HOME", upgradedHome);
    // The upgraded build's first start writes rows (a budget reservation, for one) before its first seal records the cutover.
    const ledger = openLedger(dir);
    try {
      ledger.startSession({ sessionId: "budget-after-upgrade", runtime: "unknown", binaryPath: "fixture", binarySha256: "f".repeat(64) });
      ledger.appendEvidenceDetailed({ sessionId: "budget-after-upgrade", runtime: "unknown", eventType: "audit", meta: { auditType: "FIXTURE", trustTier: "OBSERVED" } });
      opsRow(dir, "ops-after-upgrade");
      ledger.sealSession("budget-after-upgrade");
    } finally { ledger.close(); }
    runSession(dir, "first-after-upgrade"); // its session-bound seal records this machine's cutover past the copy's end
    copyStore(saved, amc); // the older copy restored on purpose
    expect(() => runSession(dir, "refused-before-accept")).toThrow("If you restored an older copy on purpose, run amc session accept-head");
    await acceptHeadAsPerson(dir, "restored the copy taken before the upgrade");
    expect(cutoverRestarts(upgradedHome)).toHaveLength(1);
    runSession(dir, "after-accept");
    runSession(dir, "after-the-new-cutover");
  });
});

describe("a start refused for a reason other than damaged evidence names the step that fixes it", () => {
  const refuse = (finding: string) => {
    const lines: string[] = [];
    let json = "";
    const io = { log: (line: string) => { json = line; }, error: (line: string) => { lines.push(line); }, fail: () => undefined };
    expect(reportEvidenceIntegrityRefusal(io, historyAuthenticationRefusal("Native session start refused.", [finding]), true)).toBe(true);
    return { text: lines.join("\n"), nextAction: (JSON.parse(json) as { refused: { nextAction: string } }).refused.nextAction };
  };

  it("an expired AMC home trust list: renew the list, not restore evidence", () => {
    const { text, nextAction } = refuse('TRUST_LIST_EXPIRED: list "acme-prod" expired at 2026-11-02T00:00:00.000Z');
    expect(nextAction).toBe(TRUST_LIST_NEXT_STEP);
    expect(text).toContain("raise list.sequence, move list.expiresAt forward, empty signatures and sign it again with your root key");
    expect(text).not.toContain("restore the original evidence");
  });

  it("a seal after the cutover written by an older version: restore the earlier copy or move the store aside, then accept-head", () => {
    const { nextAction } = refuse("Session 4c77a20f-f099-476c-83ba-158417fcdc3d has a legacy seal after the session seal format cutover.");
    expect(nextAction).toContain("an older AMC version wrote sessions here after this one had");
    expect(nextAction).toContain("amc verify --repair --apply (it keeps every byte) and then run amc session accept-head");
    expect(refuse("Session seal format cutover could not be authenticated against this store's recorded history.").nextAction).toBe(nextAction);
  });

  it("damaged evidence keeps the fixed step", () => {
    expect(refuse("event 1b2c row signature invalid").nextAction).toContain("restore the original evidence");
  });
});
