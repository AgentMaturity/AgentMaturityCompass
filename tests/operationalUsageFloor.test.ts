/**
 * The delegated writer's use floor from a carried, verified state (src/keys/operationalUsageFloor.ts) equals the floor
 * a whole read gives (readOperationalLedgerContext(...).usageFloor) at every step, and refuses exactly where it refuses:
 * random sequences of writes, renewals, starts, new processes, quota exhaustion, rollbacks, and writes by another writer.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace, signAmcConfig } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { awsKmsProvider } from "../src/keys/providers/awsKms.js";
import { bindPurposeProviderKey } from "../src/keys/purposeProviders.js";
import { readOperationalLedgerContext } from "../src/keys/operationalLedgerReader.js";
import { readOperationalDelegationState } from "../src/keys/operationalDelegationState.js";
import { delegatedUsageFloor, forgetUsageFloorState, lastUsageFloor } from "../src/keys/operationalUsageFloor.js";
import { operationalCarryOf, operationalRowProblemsFrom } from "../src/keys/operationalLedgerWindow.js";
import { withOperationalLedgerRow } from "../src/keys/operationalLedgerWriter.js";
import { verifySessionStartHistory } from "../src/session/sessionStartMark.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AWS_ARN, awsFake, fakeKey } from "./keys/providerFakes.js";

const roots: string[] = [];
afterEach(() => {
  forgetUsageFloorState();
  for (const root of roots.splice(0)) { lockVault(join(root, "workspace")); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

async function providerWorkspace(maxEvents: number) {
  const root = mkdtempSync(join(tmpdir(), "amc-usage-floor-")), home = join(root, "home"), workspace = join(root, "workspace");
  roots.push(root); mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", home); vi.stubEnv("AMC_VAULT_PASSPHRASE", `usage-floor-${randomUUID()}`);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const id = AWS_ARN(`usage-floor-${randomUUID()}`), fake = awsFake({ [id]: fakeKey("p256") });
  const path = join(workspace, ".amc", "amc.config.yaml"), config = YAML.parse(readFileSync(path, "utf8"));
  config.keys = { ...(config.keys ?? {}), refs: { ...(config.keys?.refs ?? {}), "ledger-row": { provider: "aws-kms", id } } };
  writeFileSync(path, YAML.stringify(config)); signAmcConfig(workspace);
  const renew = () => bindPurposeProviderKey(workspace, "ledger-row", { passphrase: process.env.AMC_VAULT_PASSPHRASE!, provider: awsKmsProvider(fake.call), delegation: { maxEvents } });
  await renew();
  return { workspace, renew };
}

/** Appends `rows` delegated rows in one session; a write past the quota throws, as the writer does. */
function write(workspace: string, rows: number): void {
  const ledger = openLedger(workspace), name = `usage-${randomUUID()}`;
  try {
    ledger.startSession({ sessionId: name, runtime: "unknown", binaryPath: "usage-floor", binarySha256: sha256Hex("usage-floor") });
    for (let i = 0; i < rows; i++) ledger.appendEvidence({ sessionId: name, runtime: "unknown", eventType: "audit", payload: `row ${i}`, payloadExt: "txt", inline: true, meta: {} });
  } finally { ledger.close(); }
}

type Outcome = { floor: number } | { refused: string };
const outcome = (run: () => number): Outcome => { try { return { floor: run() }; } catch (error) { return { refused: (error as Error).message }; } };

/** The floor both ways for the current delegation, on one read transaction. */
function both(workspace: string): { carried: Outcome; whole: Outcome } {
  const sha = readOperationalDelegationState(workspace)!.current.sha256, ledger = openLedger(workspace);
  try {
    return ledger.db.transaction(() => ({
      carried: outcome(() => delegatedUsageFloor(workspace, ledger, sha)),
      whole: outcome(() => readOperationalLedgerContext(workspace, { ledger }).usageFloor(sha))
    }))();
  } finally { ledger.close(); }
}

function expectSame(step: string, result: { carried: Outcome; whole: Outcome }): void {
  if ("floor" in result.whole) { expect(result.carried, step).toEqual(result.whole); return; }
  expect("refused" in result.carried, `${step}: the carried floor must refuse where the whole read refuses`).toBe(true);
  const listed = result.whole.refused.replace("delegation quota floor is unverified: ", "").split("; ");
  const first = (result.carried as { refused: string }).refused.replace("delegation quota floor is unverified: ", "").split("; ")[0]!;
  expect(listed.some(entry => entry === first) || first.includes("verified position changed"), `${step}: ${first}`).toBe(true);
}

/** Raw SQL with the triggers lifted: what another writer with no keys can do. */
function raw(workspace: string, run: (db: Database.Database) => void): void {
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>;
    for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
    try { run(db); } finally { for (const trigger of triggers) db.exec(trigger.sql); }
  } finally { db.close(); }
}

describe("delegated usage floor from a carried state", () => {
  test.each([5, 17, 29, 41])("random writes, renewals, starts, new processes and quota exhaustion agree with the whole read (seed %i)", async seed => {
    const { workspace, renew } = await providerWorkspace(25);
    let state = seed;
    const random = () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648; };
    for (let step = 0; step < 14; step++) {
      const pick = random();
      let note = "write";
      if (pick < 0.45) { try { write(workspace, 1 + Math.floor(random() * 5)); } catch (error) { note = `write refused: ${(error as Error).message.slice(0, 60)}`; } }
      else if (pick < 0.6) { await renew(); note = "renew"; }
      else if (pick < 0.75) { verifySessionStartHistory(workspace, workspaceSelfTrust(workspace)); note = "start"; }
      else if (pick < 0.85) { forgetUsageFloorState(); note = "new process"; }
      else {
        // A rolled-back write: its use number is burnt in the transaction, never committed.
        const ledger = openLedger(workspace);
        try {
          ledger.startSession({ sessionId: `rolled-${step}`, runtime: "unknown", binaryPath: "usage-floor", binarySha256: sha256Hex("usage-floor") });
          try { ledger.db.transaction(() => { ledger.appendEvidence({ sessionId: `rolled-${step}`, runtime: "unknown", eventType: "audit", payload: "x", payloadExt: "txt", inline: true, meta: {} }); throw new Error("roll back"); })(); }
          catch { /* rolled back */ }
        } finally { ledger.close(); }
        note = "rollback";
      }
      expectSame(`seed ${seed} step ${step} (${note})`, both(workspace));
    }
  });

  test("rows another writer appended between two writes are read, and the floor agrees", async () => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 3);
    expectSame("first", both(workspace));
    // Another process writes: it has its own memory, so this process's carried state is now behind the store.
    const before = (both(workspace).whole as { floor: number }).floor;
    forgetUsageFloorState(); write(workspace, 4);
    const ours = both(workspace);
    expectSame("after the other writer", ours);
    expect((ours.carried as { floor: number }).floor).toBeGreaterThan(before);
  });

  test("this process's state catches up on rows another writer appended without forgetting its own", async () => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 2);
    both(workspace);
    const sha = readOperationalDelegationState(workspace)!.current.sha256;
    // Another writer's rows land while this process keeps its carried state.
    const other = openLedger(workspace);
    try {
      other.startSession({ sessionId: "other", runtime: "unknown", binaryPath: "usage-floor", binarySha256: sha256Hex("usage-floor") });
      other.db.transaction(() => { for (let i = 0; i < 3; i++) other.appendEvidence({ sessionId: "other", runtime: "unknown", eventType: "audit", payload: `o${i}`, payloadExt: "txt", inline: true, meta: {} }); })();
    } finally { other.close(); }
    const result = both(workspace);
    expectSame("caught up", result);
    expect(lastUsageFloor().source).toBe("carried");
    expect(result.carried).toEqual({ floor: (readOperationalLedgerContext(workspace).usageFloor(sha)) });
  });

  test.each([
    ["a replayed use number", (meta: { amcKeyDelegation: { useSequence: number } }, earlier: number) => ({ ...meta, amcKeyDelegation: { ...meta.amcKeyDelegation, useSequence: earlier } })],
    ["a forged row inserted by another writer", (meta: { amcKeyDelegation: { useSequence: number } }) => ({ ...meta, forged: true })]
  ])("%s between two writes is refused by both", async (_name, change) => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 2);
    both(workspace);
    write(workspace, 2);
    raw(workspace, db => {
      const rows = db.prepare("SELECT id, meta_json FROM evidence_events WHERE json_extract(meta_json, '$.amcKeyDelegation') IS NOT NULL ORDER BY rowid").all() as Array<{ id: string; meta_json: string }>;
      const first = JSON.parse(rows[0]!.meta_json) as { amcKeyDelegation: { useSequence: number } }, last = rows.at(-1)!;
      db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(JSON.stringify(change(JSON.parse(last.meta_json), first.amcKeyDelegation.useSequence)), last.id);
    });
    const result = both(workspace);
    expect("refused" in result.whole).toBe(true);
    expectSame("tampered", result);
  });

  test("the window takes the whole read for a gap after the carried position or a delegation it has not seen", async () => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 3);
    const ledger = openLedger(workspace);
    try {
      const at = operationalCarryOf(workspace, ledger)!, trust = workspaceSelfTrust(workspace);
      expect(operationalRowProblemsFrom(workspace, ledger, at, trust)).toMatchObject({ errors: [] });
      // A delegation the carry has not seen, whose signed start lies before the carried position.
      expect(operationalRowProblemsFrom(workspace, ledger, { carry: at.carry, grants: [] }, trust)).toBeNull();
      // JSONL session rows the carry did not count.
      const jsonl = { ...at.carry, streams: { ...at.carry.streams, "jsonl-evidence": { count: 1, head: "GENESIS" } } };
      expect(operationalRowProblemsFrom(workspace, ledger, { carry: jsonl, grants: at.grants }, trust)).toBeNull();
      // A carried position that is not a row any more (row ids no longer run on from it).
      const missing = { ...at.carry, streams: { ...at.carry.streams, "sqlite-evidence": { count: at.carry.streams["sqlite-evidence"].count + 5, head: "f".repeat(64) } } };
      expect(operationalRowProblemsFrom(workspace, ledger, { carry: missing, grants: at.grants }, trust)).toBeNull();
    } finally { ledger.close(); }
    write(workspace, 2);
    raw(workspace, db => db.prepare("DELETE FROM evidence_events WHERE rowid = (SELECT max(rowid) - 1 FROM evidence_events)").run());
    const again = openLedger(workspace);
    try {
      const carry = { ...operationalCarryOf(workspace, again)! };
      const before = { carry: { ...carry.carry, streams: { ...carry.carry.streams, "sqlite-evidence": { count: 3, head: again.db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = 3").pluck().get() as string } } }, grants: carry.grants };
      expect(operationalRowProblemsFrom(workspace, again, before, workspaceSelfTrust(workspace))).toBeNull();
    } finally { again.close(); }
  });

  test("a delegated SQL row outside the write transaction is refused before any use is taken", async () => {
    const { workspace } = await providerWorkspace(1000);
    const ledger = openLedger(workspace);
    try {
      expect(() => withOperationalLedgerRow(workspace, "sqlite-evidence", {}, Date.now(), metadata => metadata, ledger)).toThrow("delegated SQL rows require the existing write transaction");
      expect(() => withOperationalLedgerRow(workspace, "sqlite-evidence", {}, Number.NaN, metadata => metadata, ledger)).toThrow("a delegated row needs a finite signing timestamp");
    } finally { ledger.close(); }
  });

  test("the row at a carried start-summary position changed refuses, with no state in this process", async () => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 3);
    verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
    forgetUsageFloorState();
    raw(workspace, db => db.prepare("UPDATE evidence_events SET event_hash = ? WHERE rowid = (SELECT max(rowid) FROM evidence_events)").run("e".repeat(64)));
    const result = both(workspace);
    expect(result.carried).toEqual({ refused: "delegation quota floor is unverified: the evidence at this machine's verified position changed; run amc verify" });
    expect("refused" in result.whole).toBe(true);
  });

  test("the row at this process's carried position changed: the floor never trusts it", async () => {
    const { workspace } = await providerWorkspace(1000);
    write(workspace, 3);
    both(workspace);
    raw(workspace, db => db.prepare("UPDATE evidence_events SET event_hash = ? WHERE rowid = (SELECT max(rowid) FROM evidence_events)").run("e".repeat(64)));
    const result = both(workspace);
    expect("refused" in result.whole).toBe(true);
    expectSame("process position changed", result);
  });
});
