/**
 * A ledger that contradicts its own signed checkpoint. Every command that verifies the ledger fails on it, on a machine
 * that holds no record of where the evidence ended; no further checkpoint is signed over it; and the signed repair
 * archive is the supported way out. The checkpoints here need no OpenSSL and no network, so no test skips.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { verifyNativeTaskEvidence } from "../src/studio/nativeTaskVerdict.js";
import { issueCertificate, verifyCertificate } from "../src/assurance/certificate.js";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../src/bundles/bundle.js";
import { writeSignedGatePolicy } from "../src/ci/gate.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { agentRunExitCode, ledgerExitCode, verifyAllExit } from "../src/cli-trust-flags.js";
import type { SignedDigest } from "../src/crypto/signing/signerTypes.js";
import { revokeKey, rotateMonitorKeyInVault } from "../src/keys/purposeKeys.js";
import { ed25519KeyId } from "../src/trust/index.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { checkpointWorkspaceIdMismatch } from "../src/ledger/sealRefusals.js";
import { checkpointSealRefusals } from "../src/ledger/sealRefusals.js";
import { applyVerifyRepair, planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { snapshotReleasedSession } from "../src/session/sessionCompactionWorkflow.js";
import { checkpointLedger, checkpointsDir, timeCheckpointTick } from "../src/time/checkpoint.js";
import { lockVault } from "../src/vault/vault.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import {
  appendCheckpointRow, appendSession, breakRowSignatures, checkpointedWorkspace, checkpointWorkspace, enableCheckpoints, freshHome, removeSessions
} from "./helpers/checkpointWorkspace.js";
import { loopHarness, textStep } from "./helpers/agentLoopHarness.js";
import { pinWorkspaceMonitor, workspaceKeyPem, workspaceKeyTrust } from "./helpers/trustContext.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-checkpoint-head");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

const HEAD_GONE = "the ledger no longer holds the head of signed checkpoint 1";
const check = (report: Awaited<ReturnType<typeof verifyAll>>, id: string) => report.checks.find(row => row.id === id);
/** The exit code `amc verify all` and `amc evidence verify` end with after a report that is not a FAIL. */
function exitAfterVerifyAll(report: Awaited<ReturnType<typeof verifyAll>>, root: string): number {
  if (report.status === "FAIL") return 1;
  const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  try { verifyAllExit(report, workspaceKeyTrust(root)); return 0; }
  catch (error) { return Number(/exit (\d)/.exec(String(error))?.[1]); }
  finally { exit.mockRestore(); }
}
/** What each verify command calls, on a machine that never recorded where this evidence ended. */
async function everyEntryPoint(root: string) {
  freshHome(roots);
  const trust = workspaceKeyTrust(root);
  const all = await verifyAll({ workspace: root, trust, sessionQuarantine: true });
  // `amc verify` and `amc session verify` call the ledger verifier with these options.
  const ledger = verifyLedgerIntegrity(root, { trust, blobKeyOptional: true, sessionQuarantine: true, headAnchor: true });
  const run = await verifyAgentRun(root, "before", trust, { allowQuarantinedSessions: true, reportSubjectErasures: true });
  return {
    verifyAll: { status: all.status, exit: exitAfterVerifyAll(all, root), chain: check(all, "ledger-hash-chain") },
    failedChecks: all.checks.filter(row => row.status === "FAIL").map(row => `${row.id}: ${row.details.join(" | ")}`),
    headChecked: all.headAnchor?.checked,
    ledger: { errors: ledger.errors, exit: ledgerExitCode(ledger, trust) },
    agentRun: { ledgerOk: run.ledgerOk, ledgerErrors: run.ledgerErrors, exit: agentRunExitCode(run, trust) }
  };
}

test("every verify command fails on a ledger cut below the head of its newest signed checkpoint, files left in place", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const seen = await everyEntryPoint(root);
  expect(seen.headChecked).toBe(false);
  // amc verify all and amc evidence verify
  expect(seen.verifyAll.status).toBe("FAIL");
  expect(seen.verifyAll.exit).toBe(1);
  expect(seen.verifyAll.chain).toMatchObject({ status: "FAIL", critical: true });
  expect(seen.verifyAll.chain?.details.join("\n")).toContain(HEAD_GONE);
  // amc verify and amc session verify
  expect(seen.ledger.errors.join("\n")).toContain(HEAD_GONE);
  expect(seen.ledger.exit).toBe(1);
  // amc agent-loop verify
  expect(seen.agentRun.ledgerOk).toBe(false);
  expect(seen.agentRun.ledgerErrors.join("\n")).toContain(HEAD_GONE);
  expect(seen.agentRun.exit).toBe(1);
});

test("Studio's verdict on a native task fails on a ledger cut below the head of its newest signed checkpoint", async () => {
  const harness = loopHarness({ scripts: [textStep("done")] });
  roots.push(harness.dir);
  harness.driver.followup("say hello");
  await harness.driver.whenIdle();
  harness.finish();
  appendSession(harness.dir, "covered", ["three"]);
  enableCheckpoints(harness.dir);
  expect(await checkpointLedger(harness.dir)).toMatchObject({ sequence: 1, status: "pending" });
  const trust = workspaceKeyTrust(harness.dir);
  freshHome(roots);
  expect(await verifyNativeTaskEvidence(harness.dir, harness.sessionId, trust)).toMatchObject({ verification: "externally-anchored", error: null });
  removeSessions(harness.dir, ["covered"]);
  freshHome(roots);
  expect(await verifyNativeTaskEvidence(harness.dir, harness.sessionId, trust)).toMatchObject({ verification: "failed", scope: null });
  const run = await verifyAgentRun(harness.dir, harness.sessionId, trust, { allowLiveLegacySessions: true });
  expect(run.ledgerErrors.join("\n")).toContain(HEAD_GONE);
});

test("an honest workspace with checkpoints and a ledger that keeps growing passes on every verify command", async () => {
  const root = await checkpointedWorkspace(roots);
  appendSession(root, "later", ["five", "six"]);
  expect(await checkpointLedger(root)).toMatchObject({ sequence: 2, status: "pending" });
  appendSession(root, "latest", ["seven"]);
  const seen = await everyEntryPoint(root);
  expect(seen.verifyAll).toMatchObject({ status: "PASS", exit: 0, chain: { status: "PASS" } });
  expect(seen.ledger).toEqual({ errors: [], exit: 0 });
  expect(seen.agentRun).toMatchObject({ ledgerOk: true, ledgerErrors: [] });
});

test("an honest workspace whose checkpoints were signed before its monitor key was rotated and revoked passes on every verify command", async () => {
  const root = await checkpointedWorkspace(roots);
  const retired = ed25519KeyId(workspaceKeyPem(root, "monitor"))!;
  rotateMonitorKeyInVault(root, "synthetic-checkpoint-head");
  appendSession(root, "after-rotation", ["signed with the next key"]);
  const rotated = await everyEntryPoint(root);
  expect(rotated.verifyAll).toMatchObject({ status: "PASS", exit: 0, chain: { status: "PASS" } });
  expect(rotated.ledger).toEqual({ errors: [], exit: 0 });
  expect(rotated.agentRun).toMatchObject({ ledgerOk: true, ledgerErrors: [] });
  // The next checkpoint is signed with the next key and links to the one the retired key signed.
  expect(await checkpointLedger(root)).toMatchObject({ sequence: 2, status: "pending" });
  appendSession(root, "latest", ["seven"]);
  const next = await everyEntryPoint(root);
  expect(next.verifyAll).toMatchObject({ status: "PASS", exit: 0, chain: { status: "PASS" } });
  expect(next.ledger).toEqual({ errors: [], exit: 0 });
  expect(next.agentRun).toMatchObject({ ledgerOk: true, ledgerErrors: [] });
  // The retired key is then revoked as superseded; what it signed before stays admitted, here and under the workspace's own keys.
  revokeKey(root, "ledger-row", retired, "superseded", "synthetic-checkpoint-head");
  const revoked = await everyEntryPoint(root);
  expect(revoked.verifyAll).toMatchObject({ status: "PASS", exit: 0 });
  expect(revoked.ledger).toEqual({ errors: [], exit: 0 });
  expect(revoked.agentRun).toMatchObject({ ledgerOk: true, ledgerErrors: [] });
  expect(verifyLedgerIntegrity(root).errors).toEqual([]);
});

test("rows removed after the newest signed checkpoint leave verify passing: nothing signed covers them", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after"]);
  const seen = await everyEntryPoint(root);
  expect(seen.verifyAll).toMatchObject({ status: "PASS", exit: 0 });
  expect(seen.ledger).toEqual({ errors: [], exit: 0 });
});

test("a checkpoint file removed while the ledger still records that checkpoint fails verify", async () => {
  const root = await checkpointedWorkspace(roots);
  appendCheckpointRow(root, 1);
  unlinkSync(join(checkpointsDir(root), "1.json"));
  const seen = await everyEntryPoint(root);
  expect(seen.verifyAll).toMatchObject({ status: "FAIL", exit: 1 });
  expect(seen.ledger.errors.join("\n")).toContain("the ledger records signed checkpoint 1, which the checkpoint files no longer hold");
  expect(seen.ledger.exit).toBe(1);
});

test("checkpoint files that do not verify are a failure with a fixed reason, never a pass and never a thrown error", async () => {
  const root = await checkpointedWorkspace(roots);
  const path = join(checkpointsDir(root), "1.json");
  const file = JSON.parse(readFileSync(path, "utf8")) as { signature: string };
  writeFileSync(path, JSON.stringify({ ...file, signature: Buffer.from("not the monitor key's signature").toString("base64") }));
  const seen = await everyEntryPoint(root);
  expect(seen.verifyAll).toMatchObject({ status: "FAIL", exit: 1 });
  expect(seen.ledger.errors).toEqual(["Signed ledger checkpoints: the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use"]);
  writeFileSync(path, "{\"not\": \"a checkpoint\"}\n");
  expect(verifyLedgerIntegrity(root).errors).toEqual(["Signed ledger checkpoints: the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use"]);
});

test("a ledger that lost a row below the checkpoint's head reports the event count the checkpoint committed to", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["before"]);
  freshHome(roots);
  expect(verifyLedgerIntegrity(root).errors.join("\n")).toMatch(/the ledger holds 2 events up to the head of signed checkpoint 1 \(.+\), which committed to 4/);
});

test("no signed checkpoint extends a ledger that contradicts the newest one, and verify keeps failing elsewhere", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  appendSession(root, "written-after-the-cut", ["recording goes on"]);
  await expect(checkpointLedger(root)).rejects.toThrow(/no ledger checkpoint is signed.*no longer holds the head of signed checkpoint 1.*restore the missing rows.*amc verify --repair/s);
  expect(readdirSync(checkpointsDir(root))).toEqual(["1.json"]);
  const seen = await everyEntryPoint(root);
  expect(seen.verifyAll).toMatchObject({ status: "FAIL", exit: 1 });
  expect(seen.ledger.exit).toBe(1);
});

test("the scheduler tick reports the refused checkpoint once, signs nothing, and lets evidence rows go on", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  // A checkpoint is due after the configured number of minutes; the tick is asked as of a later time.
  const later = Date.now() + 7 * 86_400_000;
  expect(await timeCheckpointTick(root, later)).toEqual({ ran: false, anchors: [] });
  appendSession(root, "between-ticks", ["rows are still written"]);
  expect(await timeCheckpointTick(root, later)).toEqual({ ran: false, anchors: [] });
  expect(stderr).toHaveBeenCalledTimes(1);
  expect(String(stderr.mock.calls[0]?.[0])).toMatch(/no ledger checkpoint is signed.*no longer holds the head of signed checkpoint 1/s);
  expect(readdirSync(checkpointsDir(root))).toEqual(["1.json"]);
});

const sign = (digest: string): SignedDigest => ({ digestSha256: digest, signature: `stub:${digest}`, signedTs: 1, signer: "auditor" });

test("repair plans the archive for a ledger whose chain verifies and whose checkpoint it contradicts, and verify passes after it", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const plan = planVerifyRepair(root);
  expect(plan).toMatchObject({ verified: false, chainOk: false, action: "archive_evidence_store", errorCounts: { checkpoint_contradiction: 1 } });
  expect(plan.errors).toEqual([expect.stringContaining(HEAD_GONE)]);
  expect(plan.files.map(file => file.path)).toContain(".amc/time/checkpoints/1.json");
  expect(plan.sealRefused).toBeUndefined();
  const { receipt } = applyVerifyRepair(root, plan, { legalHolds: () => ({ state: "none" }), sign });
  expect(receipt.trigger).toMatchObject({ errorCounts: { checkpoint_contradiction: 1 }, errors: [expect.stringContaining(HEAD_GONE)] });
  appendSession(root, "before", ["evidence after the archive"]);
  const seen = await everyEntryPoint(root);
  expect(seen.ledger).toEqual({ errors: [], exit: 0 });
  expect(seen.verifyAll.chain).toMatchObject({ status: "PASS" });
  // The archive alone leaves the creation marker in the log only. The command writes the pair that settles it
  // (tests/repairArchiveWayBack.test.ts); without that pair the two records disagree, as after any replaced ledger.
  expect(seen.failedChecks).toEqual(["transparency-log: the transparency log records WITNESSING_ENABLED but the evidence ledger does not: the records disagree"]);
  expect(planVerifyRepair(root)).toMatchObject({ verified: true, action: "none" });
});

test("the refusal wording of the interrupted-session repair is unchanged", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const ledger = openLedger(root, { readonly: true });
  try {
    expect(checkpointSealRefusals(root, ledger, [])).toEqual([expect.stringMatching(/^the ledger no longer holds the head of signed checkpoint 1 \(.+\): rows signed before it were removed$/)]);
  } finally { ledger.close(); }
});

test("a workspace whose session log is JSONL never reads as compared with its checkpoints", async () => {
  const root = await checkpointedWorkspace(roots);
  writeFileSync(join(root, ".amc", "session-store.json"), JSON.stringify({ backend: "jsonl" }));
  freshHome(roots);
  const result = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), headAnchor: true });
  expect(result.checkpointNotes).toEqual([expect.stringContaining("commit to the SQLite evidence ledger only; the JSONL session log was not compared with them"),
    expect.stringMatching(/^Evidence end: no public log anchor verifies here\. Signed ledger checkpoint 1 /)]);
});

test("refusing to sign with a lost ledger never creates an empty SQLite replacement", async () => {
  const root = await checkpointedWorkspace(roots);
  for (const file of ["evidence.sqlite", "evidence.sqlite-wal", "evidence.sqlite-shm"]) rmSync(join(root, ".amc", file), { force: true });
  await expect(checkpointLedger(root)).rejects.toThrow();
  expect(existsSync(join(root, ".amc", "evidence.sqlite"))).toBe(false);
  expect(existsSync(join(checkpointsDir(root), "2.json"))).toBe(false);
});

test("checkpoint files kept while the SQLite ledger they commit to is gone fail verify, also with a JSONL session log", async () => {
  const root = await checkpointedWorkspace(roots);
  writeFileSync(join(root, ".amc", "session-store.json"), JSON.stringify({ backend: "jsonl" }));
  for (const file of ["evidence.sqlite", "evidence.sqlite-wal", "evidence.sqlite-shm"]) rmSync(join(root, ".amc", file), { force: true });
  freshHome(roots);
  const result = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), headAnchor: true });
  expect(result.chain.errors).toContain("Signed ledger checkpoints: the checkpoints commit to an SQLite evidence ledger that this workspace no longer holds");
  expect(result.checkpointNotes ?? []).toEqual([]);
  unlinkSync(join(checkpointsDir(root), "1.json"));
  writeFileSync(join(checkpointsDir(root), "notes.json"), "{}");
  expect(verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), headAnchor: true }).chain.errors.join(" "))
    .not.toContain("the checkpoints commit to an SQLite evidence ledger");
});

test("session compaction and queued-message withdrawal, which write rows, do not refuse on a contradicted checkpoint", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  expect(verifyLedgerIntegrity(root).errors.join("\n")).toContain(HEAD_GONE);
  // The verified read both writers start from: compaction and withdrawal of a queued message.
  expect(snapshotReleasedSession(root, "before", undefined, false).head.session_id).toBe("before");
});

test("a workspace with no checkpoint adds nothing to the result", async () => {
  const root = await checkpointedWorkspace(roots);
  rmSync(checkpointsDir(root), { recursive: true });
  freshHome(roots);
  const result = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), headAnchor: true });
  expect(result.errors).toEqual([]);
  expect("checkpointNotes" in result).toBe(false);
});

test("a host-mode workspace read from a copy whose path no longer names its workspace id fails with that reason", async () => {
  const host = mkdtempSync(join(tmpdir(), "amc-checkpoint-host-"));
  roots.push(host);
  const home = join(host, "workspaces", "acme");
  mkdirSync(home, { recursive: true });
  const root = await checkpointedWorkspace(roots, home);
  expect((await everyEntryPoint(root)).ledger).toEqual({ errors: [], exit: 0 });
  const copy = join(mkdtempSync(join(tmpdir(), "amc-checkpoint-copy-")), "copy");
  roots.push(join(copy, ".."));
  cpSync(root, copy, { recursive: true });
  freshHome(roots);
  const result = verifyLedgerIntegrity(copy, { trust: workspaceKeyTrust(copy) });
  // Such a copy already failed verify before the checkpoint comparison existed: its configuration signatures name the
  // workspace id too. The comparison adds one chain error that says why.
  expect(result.governance.errors.length).toBeGreaterThan(0);
  expect(result.chain.errors).toEqual([checkpointWorkspaceIdMismatch("acme")]);
  const distrust = { keyId: ed25519KeyId(workspaceKeyPem(copy, "monitor"))!, distrustedFrom: null,
    reason: "key-compromise" as const, note: "fixture", source: "operator" };
  const refused = verifyLedgerIntegrity(copy, { trust: workspaceKeyTrust(copy, { distrust: [distrust] }) });
  expect(refused.ok).toBe(false);
  expect(refused.chain.errors.join(" ")).toContain("do not verify under the trust in use");
  expect(refused.chain.errors.join(" ")).not.toContain("workspaces/acme");
  expect(existsSync(join(copy, ".amc", "time", "checkpoints", "1.json"))).toBe(true);
});

test("a bundle and a certificate exported from a workspace with checkpoints verify as before: the copy carries no checkpoint file", { timeout: 180_000 }, async () => {
  const root = await checkpointedWorkspace(roots);
  // The row a timestamped checkpoint leaves in the ledger travels in the exported ledger; the checkpoint files do not.
  appendCheckpointRow(root, 1);
  pinWorkspaceMonitor(root);
  const trust = workspaceKeyTrust(root);
  expect(verifyLedgerIntegrity(root, { trust }).errors).toEqual([]);
  const run = await runDiagnostic({ workspace: root, window: "14d", targetName: "default", claimMode: "auto" });
  const out = mkdtempSync(join(tmpdir(), "amc-checkpoint-export-"));
  roots.push(out);
  exportEvidenceBundle({ workspace: root, runId: run.runId, outFile: join(out, "run.amcbundle") });
  const bundle = await verifyEvidenceBundle(join(out, "run.amcbundle"), trust);
  expect(bundle.errors).toEqual([]);
  expect(bundle.ok).toBe(true);
  const policyPath = join(out, "policy.json");
  writeSignedGatePolicy({ workspace: root, policyPath, policy: { minIntegrityIndex: 0, minOverall: 0,
    minLayer: { "Strategic Agent Operations": 0, "Leadership & Autonomy": 0, "Culture & Alignment": 0, Resilience: 0, Skills: 0 },
    requireObservedForLevel5: false, denyIfLowTrust: false } });
  await issueCertificate({ workspace: root, runId: run.runId, policyPath, outFile: join(out, "run.amccert") });
  const certificate = await verifyCertificate({ certFile: join(out, "run.amccert"), trust });
  expect(certificate.errors).toEqual([]);
  expect(certificate.ok).toBe(true);
});

test("only the listed call sites switch the checkpoint comparison off, and only Studio's live verdict switches it on", () => {
  const sites: string[] = [];
  const on: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) {
        const text = readFileSync(path, "utf8");
        sites.push(...Array.from(text.matchAll(/checkpointComparison: false/g), () => path));
        on.push(...Array.from(text.matchAll(/checkpointComparison: true/g), () => path));
      }
    }
  };
  walk("src");
  // A continuation scope compares only when asked: the live scope Studio's native-task verdict reads is a reader.
  expect(on).toEqual(["src/agent/runReport.ts"]);
  // An exported copy carries no checkpoint files (bundle, certificate); repair runs the comparison itself; a writer's
  // preflight and the head record's copy check keep to this machine's head record so recording can go on.
  expect(sites.sort()).toEqual([
    "src/assurance/certificate.ts", "src/bundles/bundle.ts", "src/ledger/ledgerVerification.ts", "src/ledger/verifyRepair.ts",
    "src/session/sessionCompactionWorkflow.ts", "src/session/sessionResume.ts"
  ]);
});

test("checkpoint files that do not verify make repair plan the archive under the same kind", async () => {
  const root = await checkpointedWorkspace(roots);
  const path = join(checkpointsDir(root), "1.json");
  const file = JSON.parse(readFileSync(path, "utf8")) as { signature: string };
  writeFileSync(path, JSON.stringify({ ...file, signature: Buffer.from("not the monitor key's signature").toString("base64") }));
  const plan = planVerifyRepair(root);
  expect(plan).toMatchObject({ action: "archive_evidence_store", errorCounts: { checkpoint_contradiction: 1 },
    errors: ["Signed ledger checkpoints: the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use"] });
});

test("a workspace with no checkpoint fails the same transparency-log check while no record names the archive", async () => {
  const root = checkpointWorkspace(roots);
  appendSession(root, "before", ["one"]);
  breakRowSignatures(root, "before");
  applyVerifyRepair(root, planVerifyRepair(root), { legalHolds: () => ({ state: "none" }), sign });
  appendSession(root, "after", ["two"]);
  const seen = await everyEntryPoint(root);
  expect(seen.ledger).toEqual({ errors: [], exit: 0 });
  expect(seen.failedChecks).toEqual(["transparency-log: the transparency log records WITNESSING_ENABLED but the evidence ledger does not: the records disagree"]);
});
