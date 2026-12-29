/**
 * What `amc verify --repair` prints for a ledger that contradicts its signed checkpoints: advice that is true for the
 * finding, and a file list that reads nothing outside the workspace and prints every name on one line.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import inquirer from "inquirer";
import YAML from "yaml";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { runVerifyRepair } from "../src/cli-verify-repair.js";
import { closeLedgerDataKeys } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { checkpointWorkspaceIdMismatch } from "../src/ledger/sealRefusals.js";
import { planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { checkpointsDir } from "../src/time/checkpoint.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, checkpointedWorkspace, freshHome, removeSessions } from "./helpers/checkpointWorkspace.js";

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

const GENERIC = "Signed ledger checkpoints: the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use";
const NOTHING_MISSING = "No row is missing up to the newest signed checkpoint";

/** What a writer without a signing key can do to the files: set the id field and make the file's own digest match it again. */
function rewriteWorkspaceId(root: string, workspaceId: string): void {
  for (const name of readdirSync(checkpointsDir(root)).filter(entry => /^[1-9][0-9]*\.json$/.test(entry))) {
    const path = join(checkpointsDir(root), name);
    const file = JSON.parse(readFileSync(path, "utf8")) as { checkpoint: Record<string, unknown> };
    const checkpoint = { ...file.checkpoint, workspaceId };
    writeFileSync(path, JSON.stringify({ ...file, checkpoint, sha256: sha256Hex(canonicalize(checkpoint)) }));
  }
}

/** An honest workspace kept at <tmp>/workspaces/alpha, copied to <tmp>/workspaces/gamma, a path that names another id. */
async function movedWorkspace(): Promise<string> {
  const base = mkdtempSync(join(tmpdir(), "amc-repair-plan-move-"));
  roots.push(base);
  mkdirSync(join(base, "workspaces"));
  const alpha = await checkpointedWorkspace(roots, join(base, "workspaces", "alpha"));
  lockVault(alpha);
  const gamma = join(base, "workspaces", "gamma");
  cpSync(alpha, gamma, { recursive: true });
  freshHome(roots);
  return gamma;
}

test("a cut ledger whose checkpoint files were given another workspace id gets the generic reason and the advice about missing rows", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  rewriteWorkspaceId(root, "elsewhere");
  expect(verifyLedgerIntegrity(root).chain.errors).toEqual([GENERIC]);
  const plan = planVerifyRepair(root);
  expect(plan).toMatchObject({ action: "archive_evidence_store", errorCounts: { checkpoint_contradiction: 1 }, errors: [GENERIC] });
  expect(plan.checkpointsMovedFrom).toBeUndefined();
  const text = (await repairPlanText(root)).lines.join(" ");
  expect(text).not.toContain(NOTHING_MISSING);
  for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
  expect(text).toContain("If this folder was moved or copied from a path that ends in workspaces/<id>, verify it there first.");
});

test("checkpoint files whose workspace id alone was changed get the generic reason: their signature no longer covers them", async () => {
  const root = await checkpointedWorkspace(roots);
  rewriteWorkspaceId(root, "elsewhere");
  expect(verifyLedgerIntegrity(root).chain.errors).toEqual([GENERIC]);
  const text = (await repairPlanText(root)).lines.join(" ");
  expect(text).not.toContain(NOTHING_MISSING);
  for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
});

test("an honest workspace moved to a path that names another id is named as moved, with the id its checkpoints verify under", async () => {
  const root = await movedWorkspace();
  expect(verifyLedgerIntegrity(root).chain.errors).toEqual([checkpointWorkspaceIdMismatch("alpha")]);
  const plan = planVerifyRepair(root);
  // No key works at a path that names another id, so an archive could not even be signed here: the folder goes back.
  expect(plan).toMatchObject({ action: "none", files: [], onlyMoved: true, errorCounts: { checkpoint_contradiction: 1 }, checkpointsMovedFrom: "alpha" });
  const { code, lines } = await repairPlanText(root);
  expect(code).toBe(1);
  const text = lines.join(" ");
  expect(text).toContain("The signed checkpoints verify under workspace ID alpha.");
  expect(text).toContain("The newest checkpoint matches the event hash and row count at that point.");
  expect(text).toContain("workspaces/alpha");
  expect(text).toContain("Verify a copy at the original path with the original monitor key");
  expect(text).not.toContain(NOTHING_MISSING);
  for (const advice of MISSING_ROWS_ADVICE) expect(text).not.toContain(advice);
});

test("checkpoint files of another workspace signed with trusted keys, over a ledger that lacks their head, never read as nothing missing", async () => {
  const root = await movedWorkspace();
  removeSessions(root, ["after", "covered"]);
  expect(verifyLedgerIntegrity(root).chain.errors).toEqual([GENERIC]);
  const plan = planVerifyRepair(root);
  expect(plan.checkpointsMovedFrom).toBeUndefined();
  const text = (await repairPlanText(root)).lines.join(" ");
  expect(text).not.toContain(NOTHING_MISSING);
  for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
});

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
  expect(plan).toMatchObject({ action: shortened ? "archive_evidence_store" : "none", errorCounts: { checkpoint_contradiction: 1 } });
  const { code, lines } = await repairPlanText(moved);
  expect(code).toBe(1);
  const text = lines.join("\n");
  expect(text).not.toContain("Nothing is missing");
  expect(text).toContain("AMC cannot tell whether any records are missing");
  expect(text).toContain("Verify a copy at the original path with the original monitor key");
  if (shortened) {
    expect(text).toContain("Archiving ends the current checkpoint chain");
    expect(plan.checkpointsMovedFrom).toBeUndefined();
    expect(text).not.toContain("The signed checkpoints verify under workspace ID");
    for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
  } else {
    expect(text).toContain("This folder was moved or renamed.");
    expect(plan.checkpointsMovedFrom).toBe("acme");
    expect(text).toContain("workspaces/acme");
    for (const advice of MISSING_ROWS_ADVICE) expect(text).not.toContain(advice);
  }
});

test("a ledger cut below its checkpoint's head keeps the advice about missing rows", async () => {
  const root = await checkpointedWorkspace(roots);
  removeSessions(root, ["after", "covered"]);
  const text = (await repairPlanText(root)).lines.join("\n");
  for (const advice of MISSING_ROWS_ADVICE) expect(text).toContain(advice);
  expect(text).toContain("Do you have a copy of this folder from before the fault? Bring that back instead, then check again.");
  expect(text).toContain("If not: amc verify --repair --apply moves the record of this folder and the words of its chats to .amc/quarantine. AMC deletes nothing, begins a new record, and asks you to type archive first (--yes in scripts).");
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

/** What the keys of the folder lock: a file of its own, a line in the record, or nothing. */
const LOCKS: Record<"file" | "line" | "nothing", (root: string) => unknown> = {
  file: root => appendSession(root, "words", ["a line of a chat"], false),
  line: async root => {
    const config = loadOpsPolicy(root);
    config.opsPolicy.encryption.ledgerEncryptionEnabled = true;
    writeFileSync(opsPolicyPath(root), YAML.stringify(config));
    signOpsPolicy(root);
    await encryptExistingLedger(root);
    closeLedgerDataKeys(root);
  },
  nothing: () => undefined
};

test.each([
  ["person", "file", "signed", 1], ["agent", "file", "signed", 0], ["script", "file", "signed", 0], ["person", "line", "signed", 1], ["person", "nothing", "signed", 0],
  ["person", "file", "unsigned", 0], ["person", "line", "unsigned", 1] // without signing, the keys open no file
] as const)("a repair plan asks only a person, and only for words that the keys open (%s, %s, %s)", async (who, locked, mode, times) => {
  const root = await checkpointedWorkspace(roots);
  await LOCKS[locked](root);
  lockVault(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", join(root, "empty-store"));
  vi.stubEnv("AMC_NO_SIGN", mode === "unsigned" ? "1" : "0");
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
  if (who === "agent") vi.stubEnv(AGENT_ENV_MARKERS[0]!, "yes");
  const streams = [process.stdin, process.stdout] as const;
  const old = streams.map(stream => Object.getOwnPropertyDescriptor(stream, "isTTY"));
  const prompt = vi.spyOn(inquirer, "prompt").mockResolvedValue({ passphrase: "synthetic-repair-plan-text" });
  try {
    for (const stream of streams) Object.defineProperty(stream, "isTTY", { value: who !== "script", configurable: true });
    const { lines } = await repairPlanText(root);
    expect(prompt).toHaveBeenCalledTimes(times);
    if (mode === "unsigned") return; // here only the question counts
    if (times === 1 || locked === "nothing") {
      expect(lines.join(" ")).toContain("Integrity check passed; nothing to repair.");
      expect(lines.join(" ")).not.toContain("Not evaluated:");
    } else expect(lines.join(" ")).toContain("Not evaluated:");
    expect(lines.join(" ")).not.toMatch(/before the fault|type archive first/);
  } finally {
    streams.forEach((stream, index) => {
      if (old[index]) Object.defineProperty(stream, "isTTY", old[index]!);
      else Reflect.deleteProperty(stream, "isTTY");
    });
  }
});
