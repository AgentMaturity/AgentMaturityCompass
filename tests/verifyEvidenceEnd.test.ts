/**
 * The sentence the verify commands print about how far the end of the evidence is proven. A signed checkpoint kept in
 * the workspace is never called an outside record; a verified public log anchor is named only up to the event it covers.
 * No test here needs OpenSSL or a network: the anchored wording is asserted on the function that words it.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { printArchivedStoreNote } from "../src/cli-verify-repair.js";
import { detailsBelowHeadline, evidenceVerifyHeadline, sealVerificationNotes, verifyAllExit, workspaceVerificationHeadline } from "../src/cli-trust-flags.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { applyVerifyRepair, planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import { HEAD_ANCHOR_UNCHECKED_NOTE } from "../src/session/ledgerHeadAnchor.js";
import { evidenceEndSentence } from "../src/transparency/anchors/anchorStatus.js";
import { lockVault } from "../src/vault/vault.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { appendSession, checkpointedWorkspace, checkpointWorkspace, freshHome, removeSessions } from "./helpers/checkpointWorkspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-evidence-end");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
afterEach(() => {
  if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

const CHECKPOINT_ONLY = /^Evidence end: no public log anchor verifies here\. Signed ledger checkpoint 1 \(event (\d+) of (\d+)\) is signed with this workspace's own key and kept in this workspace, so it is not an outside record: where the evidence ends is unproven\.$/;

test("rows removed after the newest signed checkpoint: verify all still exits 0, names the checkpoint and says the end is unproven", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after"]);
  freshHome(roots);
  const trust = workspaceKeyTrust(root);
  const all = await verifyAll({ workspace: root, trust, sessionQuarantine: true });
  expect(all.status).toBe("PASS");
  const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  expect(() => verifyAllExit(all, trust)).not.toThrow();
  exit.mockRestore();
  expect(all.checkpointNotes).toEqual([expect.stringMatching(CHECKPOINT_ONLY)]);
  // Every remaining event is at or below the checkpoint's head.
  const [, position, total] = CHECKPOINT_ONLY.exec(all.checkpointNotes![0]!)!;
  expect(position).toBe(total);
  expect(workspaceVerificationHeadline(all).split("\n")).toContain(all.checkpointNotes![0]);
  // The public log anchor check is as it was: no log is configured, and its details state no end.
  expect(all.checks.find(check => check.id === "public-anchor")).toMatchObject({ status: "NOT_CONFIGURED", details: [expect.stringMatching(/^Public log anchor: none \(unanchored\)/)] });
});

test("amc verify, amc session verify and amc agent-loop verify print the same sentence, after the head record note", async () => {
  const root = await checkpointedWorkspace(roots);
  freshHome(roots);
  const trust = workspaceKeyTrust(root);
  const ledger = verifyLedgerIntegrity(root, { trust, blobKeyOptional: true, sessionQuarantine: true, headAnchor: true });
  expect(ledger.errors).toEqual([]);
  expect(ledger.checkpointNotes).toEqual([expect.stringMatching(CHECKPOINT_ONLY)]);
  // The existing note for a machine with no head record stays, once, in its own words; the sentence follows it.
  expect(sealVerificationNotes(ledger).slice(-2)).toEqual([HEAD_ANCHOR_UNCHECKED_NOTE, ledger.checkpointNotes![0]]);
  const run = await verifyAgentRun(root, "before", trust, { allowQuarantinedSessions: true, reportSubjectErasures: true });
  expect(run.checkpointNotes).toEqual(ledger.checkpointNotes);
});

test("no sentence about the end is printed for a ledger that contradicts its checkpoint, or by a caller that asks for no head record", async () => {
  const root = await checkpointedWorkspace(roots);
  const trust = workspaceKeyTrust(root);
  expect("checkpointNotes" in verifyLedgerIntegrity(root, { trust })).toBe(false);
  removeSessions(root, ["after", "covered"]);
  freshHome(roots);
  const cut = verifyLedgerIntegrity(root, { trust, headAnchor: true });
  expect(cut.ok).toBe(false);
  expect("checkpointNotes" in cut).toBe(false);
});

test("a workspace with no checkpoint prints no sentence about the end", async () => {
  const root = checkpointWorkspace(roots);
  appendSession(root, "only", ["one"]);
  freshHome(roots);
  const trust = workspaceKeyTrust(root);
  const all = await verifyAll({ workspace: root, trust, sessionQuarantine: true });
  expect(all.status).toBe("PASS");
  expect("checkpointNotes" in all).toBe(false);
  expect("repairArchiveNote" in all).toBe(false);
  expect(workspaceVerificationHeadline(all)).not.toContain("Evidence end:");
});

test("the anchored wording names the checkpoint, the log and the covered event, and says end unproven", () => {
  const anchored = { status: "anchored" as const, sequence: 7, log: "rekor", detail: "x", headPosition: 40, eventCount: 52 };
  expect(evidenceEndSentence(anchored, { sequence: 9, position: 50, total: 52 })).toBe(
    "Evidence end: the newest public log anchor this workspace holds covers signed ledger checkpoint 7 in rekor, up to event 40 of 52. "
    + "The available receipts do not cover the 12 later events. The evidence end remains unproven.");
  expect(evidenceEndSentence({ ...anchored, headPosition: 51 }, { sequence: 9, position: 50, total: 52 })).toContain(
    "up to event 51 of 52. The available receipts do not cover the 1 later event. The evidence end remains unproven.");
  expect(evidenceEndSentence({ ...anchored, headPosition: 52 }, { sequence: 9, position: 52, total: 52 })).toContain(
    "up to event 52 of 52. The local ledger ends there. The available receipts cannot rule out later events. The evidence end remains unproven.");
  // A log name comes from a file in the workspace: it is printed on one line with control characters escaped.
  const hostile = evidenceEndSentence({ ...anchored, log: "rekor\n\u001b[2Kstatus: PASS" }, { sequence: 9, position: 50, total: 52 });
  expect(hostile).not.toMatch(/[\n\u001b]/);
});

test("an anchor that does not verify is never worded as an outside record", () => {
  for (const anchor of [
    { status: "unanchored" as const, reason: "not-verified" as const, detail: "the log is not pinned" },
    { status: "invalid" as const, detail: "the anchor receipt does not verify" }
  ]) {
    const sentence = evidenceEndSentence(anchor, { sequence: 3, position: 10, total: 14 });
    expect(sentence).toMatch(/^Evidence end: no public log anchor verifies here\. Signed ledger checkpoint 3 \(event 10 of 14\)/);
    expect(sentence).toContain("it is not an outside record");
  }
});

test("an unreadable quarantine index cannot abort the other verification checks", async () => {
  const root = await checkpointedWorkspace(roots);
  writeFileSync(join(root, ".amc", "quarantine"), "not a directory", { flag: "wx" });
  const report = await verifyAll({ workspace: root, trust: workspaceKeyTrust(root), sessionQuarantine: true });
  expect(report.repairArchiveNote).toContain("could not inspect");
  expect(report.checks.some(check => check.id === "ledger-hash-chain")).toBe(true);
});

test("a filename alone proves nothing about past repairs", async () => {
  const root = await checkpointedWorkspace(roots);
  const folder = join(root, ".amc", "quarantine", "untrusted");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "repair-receipt.json"), "{}");
  const report = await verifyAll({ workspace: root, trust: workspaceKeyTrust(root), sessionQuarantine: true });
  expect(report.repairArchiveNote).toContain("unverified repair receipt");
  expect(report.repairArchiveNote).not.toContain("earlier evidence store");
});

test("verify all locates an unverified receipt after a repair", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  applyVerifyRepair(root, planVerifyRepair(root), { legalHolds: () => ({ state: "none" }),
    sign: digest => ({ digestSha256: digest, signature: `stub:${digest}`, signedTs: 1, signer: "auditor" }) });
  appendSession(root, "restarted", ["evidence after the archive"]);
  freshHome(roots);
  const all = await verifyAll({ workspace: root, trust: workspaceKeyTrust(root), sessionQuarantine: true });
  expect(all.repairArchiveNote).toMatch(/^Found 1 unverified repair receipt file\. Check the contents and signature separately\. Last path in name order: \.amc\/quarantine\/\d{8}T\d{6}Z-[0-9a-f]+\/repair-receipt\.json$/);

  expect(workspaceVerificationHeadline(all).split("\n").at(-1)).toBe(all.repairArchiveNote);
  // amc verify prints the same sentence for the same archive.
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  printArchivedStoreNote(root);
  expect(log.mock.calls.map(call => stripVTControlCharacters(String(call[0])))).toEqual([all.repairArchiveNote]);
});

test("evidence verify text keeps its shape, and verify all text prints the anchored sentence once", () => {
  const end = "Evidence end: the newest public log anchor this workspace holds covers signed ledger checkpoint 1 in rekor, up to event 4 of 5. "
    + "The 1 later event is covered by no record outside this workspace: end unproven.";
  const archive = "Found 1 unverified repair receipt file. Last path in name order: .amc/quarantine/x/repair-receipt.json";
  const out = { status: "PASS", headAnchor: { checked: true, status: "matched" as const }, checkpointNotes: [end], repairArchiveNote: archive,
    checks: [{ id: "public-anchor", details: ["Public log anchor: verified, covers checkpoint 1 in rekor", "detail", end] }] };
  // amc evidence verify: the headline and the check ids only; the sentence and the note are in its JSON.
  expect(evidenceVerifyHeadline(out)).toBe(workspaceVerificationHeadline({ status: "PASS", headAnchor: out.headAnchor }));
  // amc verify all: the headline and then each check's details.
  const text = [workspaceVerificationHeadline(out), ...out.checks.flatMap(check => detailsBelowHeadline(out, check))].join("\n");
  expect(text.split(end)).toHaveLength(2);
  expect(text).toContain(archive);
  expect(detailsBelowHeadline(out, out.checks[0]!)).toEqual(["Public log anchor: verified, covers checkpoint 1 in rekor", "detail"]);
});

test("evidence verify text keeps the note that a session log was not compared with the checkpoints", () => {
  const notCompared = "Signed ledger checkpoints commit to the SQLite evidence ledger only; the JSONL session log was not compared with them.";
  const end = "Evidence end: no public log anchor verifies here. Signed ledger checkpoint 1 is signed by this workspace's own key.";
  const archive = "Found 1 unverified repair receipt file. Last path in name order: .amc/quarantine/x/repair-receipt.json";
  const out = { status: "PASS", headAnchor: { checked: false, status: "no-mark" as const }, checkpointNotes: [notCompared, end], repairArchiveNote: archive };
  const text = evidenceVerifyHeadline(out);
  expect(text).toContain(notCompared);
  expect(text).not.toContain("Evidence end:");
  expect(text).not.toContain(archive);
});

test("on the machine that wrote the evidence, where its head record is checked, the head record's wording stays alone", async () => {
  const root = await checkpointedWorkspace(roots);
  const ledger = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), blobKeyOptional: true, sessionQuarantine: true, headAnchor: true });
  expect(ledger.errors).toEqual([]);
  expect(ledger.headAnchor).toMatchObject({ checked: true, status: "matched" });
  expect("checkpointNotes" in ledger).toBe(false);
});

test("amc session verify prints the sentence once", async () => {
  const root = await checkpointedWorkspace(roots);
  freshHome(roots);
  const output: string[] = [];
  vi.spyOn(console, "log").mockImplementation(line => { output.push(String(line)); });
  const before = { cwd: process.cwd(), exit: process.exitCode };
  const cli = new Command().exitOverride();
  registerSessionCommands(cli);
  try {
    process.chdir(root);
    await cli.parseAsync(["session", "verify", "--allow-unanchored"], { from: "user" });
  } finally {
    process.chdir(before.cwd);
    process.exitCode = before.exit;
  }
  expect(output.join("\n").match(/Evidence end: /g)).toHaveLength(1);
});

test("accept-head clears a head record cut after the checkpoint's head, and never a cut below it", async () => {
  const root = await checkpointedWorkspace(roots);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", mkdtempSync(join(tmpdir(), "amc-evidence-end-control-")));
  roots.push(process.env["AMC_CONTROL_CHECKPOINT_DIR"]!);
  const trust = workspaceKeyTrust(root);
  const verify = () => verifyLedgerIntegrity(root, { trust, blobKeyOptional: true, sessionQuarantine: true, headAnchor: true });
  const acceptAsPerson = async () => {
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    await acceptOlderLedgerHead(root, "restored an older copy on purpose", async () => true, { ask: async () => "synthetic-evidence-end" });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-evidence-end");
  };
  removeSessions(root, ["after"]);
  expect(verify().headAnchor).toMatchObject({ checked: true, status: "store-shorter" });
  await acceptAsPerson();
  expect(verify().errors).toEqual([]);
  removeSessions(root, ["covered"]);
  await acceptAsPerson();
  expect(verify().errors.join("\n")).toContain("Signed ledger checkpoints: the ledger no longer holds the head of signed checkpoint 1");
});
