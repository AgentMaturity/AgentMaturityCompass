/**
 * HP-37 part B, round 2: strict admission of evolve rows, their anti-rollback mark, and the version request digest of a
 * request without the evolve review fields (unchanged by the two optional `reviewSchema` fields).
 */
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalRequestBindingDigest } from "../../src/approvals/approvalChainStore.js";
import { approvalRequestSchema } from "../../src/approvals/approvalSchemas.js";
import { nativeUpdateApprovalIntentSchema } from "../../src/approvals/nativeUpdateGrant.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { evolveState } from "../../src/evolve/evolveTrust.js";
import { highWaterPath } from "../../src/keys/highWater.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { amc, deployment, DIR } from "./landingFixture.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
const cwd = process.cwd();
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; cleanupGovernanceFixtures(); });

/** An Ed25519 public key file standing for an evaluation workspace's key. */
function keyFile(dir: string, name: string): string {
  const path = join(dir, `${name}.pem`);
  writeFileSync(path, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString());
  return path;
}

const database = (ws: string) => join(ws, ".amc", "evidence.sqlite");
/** Copies the ledger file with no connection open (the fixture's own one included). */
function copyLedger(d: { ws: string; ledger: { close(): void } }, from: string, to: string): void {
  try { d.ledger.close(); } catch { /* already closed by an earlier copy */ }
  closeSqlitePool(`ledger:${d.ws}:${database(d.ws)}`);
  for (const suffix of ["", "-wal", "-shm"]) if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
}

describe("version request digests", () => {
  it("a request without the evolve review fields has the intent and request digest it had before the fields existed", () => {
    // tests/fixtures/evolve/version-request.json: a version request recorded before round 2; digests computed then.
    const request = approvalRequestSchema.parse(JSON.parse(readFileSync("tests/fixtures/evolve/version-request.json", "utf8")));
    expect(approvalRequestBindingDigest(request)).toBe("916c45f69762a41d3c6c7de0600d9818b5d3efc9bbcd56b3aa53bcfa57f89692");
    expect(sha256Hex(canonicalize(nativeUpdateApprovalIntentSchema.parse(request.authorizationIntent)))).toBe("52c739d3ecd2d554177c12efb8aca91a5b59592642180695ee68fc4a84cc46d6");
  });
});

describe("evolve rows", () => {
  it("admits only rows the evolve commands wrote; forged rows are ignored and reported", async () => {
    const d = await deployment({ keyFile: null, approveSuite: false, grant: false });
    const token = ["--session-token-file", d.owner.tokenFile];
    expect((await amc("evolve", "trust", "add", "--evaluator-key", keyFile(join(d.ws, ".."), "real"), ...token)).failed).toBe(false);
    // A signed, sealed row claiming an evolve type, written outside the evolve commands (wrong session and binary).
    appendSealedEvalAudit(d.ws, "evolve-forged", "0".repeat(64), { trustTier: "OBSERVED", auditType: "EVOLVE_TRUST_CHANGED", change: "add", kind: "evaluator-key",
      id: "f".repeat(64), value: "x", actor: "someone", at: 1 });
    const state = evolveState(d.ws);
    expect([...state.keys.keys()]).toHaveLength(1);
    expect(state.keys.has("f".repeat(64))).toBe(false);
    expect(state.ignored).toEqual([expect.stringMatching(/\(EVOLVE_TRUST_CHANGED\) ignored: not written by an evolve command/)]);
    expect((await amc("evolve", "trust", "list")).out).toMatch(/ignored: not written by an evolve command/);
  });

  it("an older copy of the ledger is caught on this machine: a removed key does not come back", async () => {
    const d = await deployment({ keyFile: null, approveSuite: false, grant: false });
    const token = ["--session-token-file", d.owner.tokenFile];
    const added = await amc("evolve", "trust", "add", "--evaluator-key", keyFile(join(d.ws, ".."), "k"), ...token);
    const id = /Pinned evaluator-key ([0-9a-f]{64})/.exec(added.out)![1]!;
    copyLedger(d, database(d.ws), `${database(d.ws)}.older`);
    expect((await amc("evolve", "trust", "remove", "--evaluator-key", id, ...token)).failed).toBe(false);
    copyLedger(d, `${database(d.ws)}.older`, database(d.ws));
    expect(evolveState(d.ws).keys.has(id), "the restored ledger names the key again").toBe(true);
    expect((await amc("evolve", "trust", "list")).out).toMatch(/^Rollback detected: this machine recorded 2 evolve rows/m);
    const proposed = await amc("evolve", "propose", "--receipt", "x.json", "--persona", "p.txt", "--agent", "default", ...token);
    expect(proposed.err).toMatch(/the evolve records here cannot be trusted: this machine recorded/);
    expect((await amc("evolve", "trust", "add", "--safety-suite", join(DIR, "safety.yaml"), ...token)).err).toMatch(/cannot be trusted/);
  });

  it("a machine with no mark says rollback is not checkable, and changes need --accept-unanchored-trust", async () => {
    const d = await deployment({ keyFile: null, approveSuite: false, grant: false });
    const token = ["--session-token-file", d.owner.tokenFile];
    expect((await amc("evolve", "trust", "add", "--evaluator-key", keyFile(join(d.ws, ".."), "k"), ...token)).failed).toBe(false);
    const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, unknown> };
    writeFileSync(highWaterPath(), JSON.stringify({ ...state, entries: Object.fromEntries(Object.entries(state.entries).filter(([key]) => !key.includes("evolve-rows@"))) }));
    expect((await amc("evolve", "trust", "list")).out).toMatch(/^Rollback not checkable here/m);
    const suite = ["--safety-suite", join(DIR, "safety.yaml")];
    expect((await amc("evolve", "trust", "add", ...suite, ...token)).err).toMatch(/rollback not checkable here\).*--accept-unanchored-trust/);
    expect((await amc("evolve", "propose", "--receipt", "x.json", "--persona", "p.txt", "--agent", "default", ...token)).err).toMatch(/--accept-unanchored-trust/);
    expect((await amc("evolve", "trust", "add", ...suite, ...token, "--accept-unanchored-trust")).failed).toBe(false);
    expect((await amc("evolve", "trust", "list")).out).toMatch(/^Rollback check: this machine's record matches these entries\.$/m);
  });
});
