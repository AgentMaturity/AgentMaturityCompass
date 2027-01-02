/**
 * `amc verify --repair --apply` archives a ledger together with the signed checkpoints and public log anchors that
 * describe it. Left behind, those files would name a head the new ledger cannot hold.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SignedDigest } from "../src/crypto/signing/signerTypes.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { checkpointSealRefusals } from "../src/ledger/sealRefusals.js";
import { applyVerifyRepair, archivedRecordCounts, planVerifyRepair, RepairRefused } from "../src/ledger/verifyRepair.js";
import { checkpointLedger, checkpointsDir, readCheckpointChain } from "../src/time/checkpoint.js";
import { anchorsDir } from "../src/transparency/anchors/anchor.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, breakRowSignatures, checkpointedWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-repair-checkpoints");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

const sign = (digest: string): SignedDigest => ({ digestSha256: digest, signature: `stub:${digest}`, signedTs: 1, signer: "auditor" });
const deps = { legalHolds: () => ({ state: "none" as const }), sign };
const CHECKPOINT = ".amc/time/checkpoints/1.json";
const NOTE = ".amc/transparency/anchors/1.note";
const RECEIPT = ".amc/transparency/anchors/1.rekor.json";

/** A checkpointed workspace with stored anchor files for checkpoint 1, and a chain that no longer verifies. */
async function failingCheckpointedWorkspace(): Promise<string> {
  const root = await checkpointedWorkspace(roots);
  mkdirSync(anchorsDir(root), { recursive: true });
  writeFileSync(join(root, NOTE), "fixture note bytes\n");
  writeFileSync(join(root, RECEIPT), "{\"fixture\": \"receipt\"}\n");
  breakRowSignatures(root, "before");
  return root;
}

test("the repair archive moves the signed checkpoints and the public log anchors with the ledger they describe", async () => {
  const root = await failingCheckpointedWorkspace();
  const before = Object.fromEntries([CHECKPOINT, NOTE, RECEIPT].map(path => [path, sha256Hex(readFileSync(join(root, path)))]));
  const plan = planVerifyRepair(root);
  expect(plan.action).toBe("archive_evidence_store");
  expect(plan.files.map(file => file.path)).toEqual(expect.arrayContaining([CHECKPOINT, NOTE, RECEIPT]));
  expect(archivedRecordCounts(plan.files)).toEqual({ checkpoints: 1, anchors: 1 });

  const { receipt, quarantineDir } = applyVerifyRepair(root, plan, deps);
  for (const [path, sha] of Object.entries(before)) {
    const moved = receipt.moved.find(row => row.from === path);
    expect(moved, `${path} is in the signed receipt`).toMatchObject({ sha256: sha, to: `.amc/quarantine/${receipt.id}/${path.slice(".amc/".length)}` });
    expect(existsSync(join(root, path)), `${path} left its place`).toBe(false);
    expect(sha256Hex(readFileSync(join(root, moved!.to)))).toBe(sha);
  }
  expect(existsSync(join(quarantineDir, "time", "checkpoints", "1.json"))).toBe(true);
  expect(readdirSync(checkpointsDir(root))).toEqual([]);
  expect(readdirSync(anchorsDir(root))).toEqual([]);

  // The workspace starts again: new evidence verifies, nothing names a head the new ledger does not hold, and the next
  // checkpoint is the first of a new chain.
  appendSession(root, "fresh", ["new evidence"]);
  freshHome(roots);
  expect(verifyLedgerIntegrity(root).errors).toEqual([]);
  const ledger = openLedger(root, { readonly: true });
  try { expect(checkpointSealRefusals(root, ledger, [])).toEqual([]); } finally { ledger.close(); }
  expect(await checkpointLedger(root)).toMatchObject({ sequence: 1, status: "pending" });
  expect(readCheckpointChain(root, workspaceSelfTrust(root)).map(row => row.checkpoint.previousCheckpointSha256)).toEqual([null]);
});

test("a checkpoint file that changed after the plan refuses the archive and moves nothing", async () => {
  const root = await failingCheckpointedWorkspace();
  const plan = planVerifyRepair(root);
  writeFileSync(join(root, ".amc/time/checkpoints/1.tsr"), "a token that arrived after the plan\n");
  expect(() => applyVerifyRepair(root, plan, deps)).toThrow(RepairRefused);
  expect(() => applyVerifyRepair(root, plan, deps)).toThrow("evidence changed since the plan");
  expect(existsSync(join(root, CHECKPOINT))).toBe(true);
  expect(existsSync(join(root, ".amc", "quarantine"))).toBe(false);
});

test("an active legal hold refuses the archive and leaves the checkpoints and anchors in place", async () => {
  const root = await failingCheckpointedWorkspace();
  const plan = planVerifyRepair(root);
  expect(() => applyVerifyRepair(root, plan, { sign, legalHolds: () => ({ state: "active", holdIds: ["hold-1"] }) })).toThrow("legal hold active: hold-1");
  for (const path of [CHECKPOINT, NOTE, RECEIPT]) expect(existsSync(join(root, path))).toBe(true);
});

test("a workspace without checkpoints or anchors plans the same files as before and counts none", async () => {
  const root = await failingCheckpointedWorkspace();
  rmSync(checkpointsDir(root), { recursive: true });
  rmSync(anchorsDir(root), { recursive: true });
  const plan = planVerifyRepair(root);
  expect(plan.files.map(file => file.path).filter(path => !path.startsWith(".amc/evidence.sqlite"))).toEqual([]);
  expect(archivedRecordCounts(plan.files)).toEqual({ checkpoints: 0, anchors: 0 });
});
