/**
 * The way back after `amc verify --repair --apply`: the command starts the next evidence ledger with a record of the
 * archive and writes the same to the transparency log, so `amc verify all` can pass again. A ledger that is replaced
 * after that repair is still found, and an archived ledger that is put back is named.
 */
import { cpSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runVerifyRepair } from "../src/cli-verify-repair.js";
import { passportInitCli } from "../src/passport/passportCli.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { A4_PROJECT_CREATED, witnessA4Project } from "../src/transparency/configWitness.js";
import { lockVault } from "../src/vault/vault.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { appendSession, breakRowSignatures, checkpointedWorkspace, checkpointWorkspace, freshHome, removeSessions } from "./helpers/checkpointWorkspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

vi.setConfig({ testTimeout: 120_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-way-back");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

/** `amc verify --repair --apply --yes` in the workspace; what it printed, and the id of the archive it made. */
async function repair(root: string): Promise<{ said: string; id: string }> {
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const archives = () => readdirSync(join(root, ".amc"), { recursive: true, encoding: "utf8" }).filter((path) => /^quarantine\/[^/]+$/.test(path));
  const before = archives();
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  expect(await runVerifyRepair({ apply: true, yes: true })).toBe(0);
  const said = log.mock.calls.map((call) => String(call[0])).join("\n");
  log.mockRestore();
  // Two repairs in one second differ only in the random part of the name, so the order of the names says nothing.
  return { said, id: basename(archives().find((path) => !before.includes(path))!) };
}

/** The ledger file is gone. An open handle would go on writing into the removed file, so close it first. */
function removeLedger(root: string): void {
  closeAllSqlitePools();
  for (const name of readdirSync(join(root, ".amc")).filter((entry) => entry.startsWith("evidence.sqlite"))) rmSync(join(root, ".amc", name));
}

/** The full check on a machine that never recorded where this evidence ended. */
async function fullCheck(root: string) {
  freshHome(roots);
  const report = await verifyAll({ workspace: root, trust: workspaceKeyTrust(root), sessionQuarantine: true });
  return { status: report.status, skippedCritical: report.skippedCritical, failed: report.checks.filter((row) => row.status === "FAIL").map((row) => row.id),
    log: report.checks.find((row) => row.id === "transparency-log")!, a4: report.checks.filter((row) => row.id === "a4-projects"),
    passport: report.checks.find((row) => row.id === "passport-policy-signature")! };
}

test("the full check passes again after a repair archive, once the passport policy is set up", async () => {
  const root = checkpointWorkspace(roots);
  appendSession(root, "before", ["one"]);
  breakRowSignatures(root, "before");
  expect((await fullCheck(root)).failed).toContain("ledger-hash-chain");
  const { said, id } = await repair(root);
  expect(said).toContain("AMC started a new evidence ledger. Its first record and the transparency log both name this archive.");
  appendSession(root, "after", ["two"]);

  const seen = await fullCheck(root);
  expect(seen.failed).toEqual([]);
  expect(seen.log).toMatchObject({ status: "PASS", details: expect.arrayContaining([`the evidence ledger was started by repair archive ${id}; the earlier one is in .amc/quarantine/${id}`]) });
  // The archived ledger was the second witness that no passport policy was ever set up: the check says so, and how to settle it.
  expect(seen).toMatchObject({ status: "INCOMPLETE", skippedCritical: ["passport-policy-signature"] });
  expect(seen.passport.details.join(" ")).toContain("Run amc passport init to set it up.");
  passportInitCli(root);
  expect(await fullCheck(root)).toMatchObject({ status: "PASS", failed: [], skippedCritical: [] });
});

test("a ledger that is replaced after the repair is found, also in a second repair", async () => {
  const root = checkpointWorkspace(roots);
  appendSession(root, "before", ["one"]);
  breakRowSignatures(root, "before");
  const first = await repair(root);
  removeLedger(root);
  appendSession(root, "restarted", ["the file was gone, so AMC began another ledger"]);
  const replaced = await fullCheck(root);
  expect(replaced.log).toMatchObject({ status: "FAIL", details: [
    `the transparency log records the repair archive ${first.id} but the evidence ledger does not: the ledger was replaced after that repair`] });

  breakRowSignatures(root, "restarted");
  const second = await repair(root);
  expect(second.id).not.toBe(first.id);
  appendSession(root, "after", ["two"]);
  expect((await fullCheck(root)).log).toMatchObject({ status: "PASS" });
});

test("an archived ledger that is put back is named, and does not fail the check", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const { id } = await repair(root);
  removeLedger(root);
  for (const name of readdirSync(join(root, ".amc", "quarantine", id)).filter((entry) => entry.startsWith("evidence.sqlite"))) {
    cpSync(join(root, ".amc", "quarantine", id, name), join(root, ".amc", name));
  }
  const seen = await fullCheck(root);
  expect(seen.failed).toEqual([]);
  expect(seen.log).toMatchObject({ status: "WARN", details: [
    `the evidence ledger that repair archive ${id} had moved aside is in place again. If nobody here put it back, compare it with .amc/quarantine/${id}/repair-receipt.json`] });
});

test("A4 projects from before the archive are named as not checked, and a later one that is missing still fails", async () => {
  const root = checkpointWorkspace(roots);
  witnessA4Project(root, "agent-one", "project-before", "a".repeat(64));
  expect((await fullCheck(root)).a4).toMatchObject([{ status: "FAIL", details: [expect.stringContaining(A4_PROJECT_CREATED)] }]);
  appendSession(root, "before", ["one"]);
  breakRowSignatures(root, "before");
  const { id } = await repair(root);
  expect((await fullCheck(root)).a4).toMatchObject([
    { status: "SKIP", critical: false, details: [`1 A4 project(s) from before repair archive ${id} are in the archived ledger, not in this one; they were not checked`] },
    { status: "NOT_CONFIGURED" }]);
  witnessA4Project(root, "agent-one", "project-after", "b".repeat(64));
  expect((await fullCheck(root)).a4.map((row) => row.status)).toEqual(["SKIP", "FAIL"]);
});
