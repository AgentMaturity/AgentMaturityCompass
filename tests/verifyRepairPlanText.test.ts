/**
 * What `amc verify --repair` prints for a ledger that contradicts its signed checkpoints: advice that is true for the
 * finding, and a file list that reads nothing outside the workspace and prints every name on one line.
 */
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runVerifyRepair } from "../src/cli-verify-repair.js";
import { planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { checkpointsDir } from "../src/time/checkpoint.js";
import { lockVault } from "../src/vault/vault.js";
import { checkpointedWorkspace, freshHome, removeSessions } from "./helpers/checkpointWorkspace.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-repair-plan-text");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

async function repairPlanText(root: string): Promise<{ code: number; lines: string[] }> {
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(...stripVTControlCharacters(String(line)).split("\n")); });
  const code = await runVerifyRepair({ apply: false, yes: false });
  return { code, lines };
}

const MISSING_ROWS_ADVICE = ["If a backup holds the missing rows, restore them instead", "A ledger with holes cannot verify"];

test.each([true, false])("a moved ledger cannot prove completeness until the original workspace id is verified (shortened %s)", async shortened => {
  const host = mkdtempSync(join(tmpdir(), "amc-repair-plan-host-"));
  roots.push(host);
  const home = join(host, "workspaces", "acme");
  mkdirSync(home, { recursive: true });
  const root = await checkpointedWorkspace(roots, home);
  const moved = join(mkdtempSync(join(tmpdir(), "amc-repair-plan-moved-")), "moved");
  roots.push(join(moved, ".."));
  cpSync(root, moved, { recursive: true });
  if (shortened) removeSessions(moved, ["after", "covered"]);
  freshHome(roots);
  const plan = planVerifyRepair(moved);
  expect(plan).toMatchObject({ action: "archive_evidence_store", errorCounts: { checkpoint_contradiction: 1 } });
  const { code, lines } = await repairPlanText(moved);
  expect(code).toBe(1);
  const text = lines.join("\n");
  expect(text).not.toContain("Nothing is missing");
  expect(text).toContain("AMC cannot tell whether any records are missing");
  expect(text).toContain("Verify a copy at the original path with the original monitor key");
  expect(text).toContain("Archiving ends the current checkpoint chain");
  for (const advice of MISSING_ROWS_ADVICE) expect(text).not.toContain(advice);
});

test("a ledger cut below its checkpoint's head keeps the advice about missing rows", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const text = (await repairPlanText(root)).lines.join("\n");
  for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
  expect(text).not.toContain("Nothing is missing from this ledger");
});

test("the repair plan refuses a linked ancestor without listing another folder's records", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const outside = mkdtempSync(join(tmpdir(), "amc-unrelated-"));
  roots.push(outside);
  mkdirSync(join(outside, "anchors"));
  writeFileSync(join(outside, "anchors", "unrelated.json"), "{}");
  const parent = join(root, ".amc", "transparency");
  renameSync(parent, parent + "-retained");
  symlinkSync(outside, parent, "dir");
  const plan = planVerifyRepair(root);
  expect(plan.files.map(file => file.path)).not.toContain(".amc/transparency/anchors/unrelated.json");
  expect(plan.byHand).toContain(".amc/transparency/anchors");
});

test("the plan follows no link under the checkpoint and anchor folders, survives a dangling one, and prints names on one line", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const outside = mkdtempSync(join(tmpdir(), "amc-repair-plan-outside-"));
  roots.push(outside);
  writeFileSync(join(outside, "elsewhere.txt"), "not workspace evidence\n");
  const linked = "linked-elsewhere";
  symlinkSync(join(outside, "elsewhere.txt"), join(checkpointsDir(root), linked));
  const anchors = join(root, ".amc", "transparency", "anchors");
  mkdirSync(anchors, { recursive: true });
  symlinkSync(join(outside, "nothing-here"), join(anchors, "dangling"));
  const odd = ["odd", "name", "\u001b[2Kforged line.json"].join("\n");
  writeFileSync(join(anchors, odd), "{}\n");
  const plan = planVerifyRepair(root);
  expect(plan.action).toBe("archive_evidence_store");
  const paths = plan.files.map(file => file.path);
  expect(paths).not.toContain(`.amc/time/checkpoints/${linked}`);
  expect(paths).not.toContain(`.amc/transparency/anchors/${odd}`);
  expect(plan.byHand).toEqual([`.amc/time/checkpoints/${linked}`, ".amc/transparency/anchors/dangling", `.amc/transparency/anchors/${odd}`]);
  const { lines } = await repairPlanText(root);
  expect(lines.some(line => line.includes(`.amc/time/checkpoints/${linked}`) && line.includes("cannot be moved safely. Inspect this entry before --apply"))).toBe(true);
  expect(lines.some(line => line.includes(".amc/transparency/anchors/dangling") && line.includes("cannot be moved safely. Inspect this entry before --apply"))).toBe(true);
  expect(lines.some(line => line.startsWith("name") || line.startsWith("forged line.json"))).toBe(false);
  expect(lines.some(line => line.includes("odd\\nname\\n"))).toBe(true);
});
