/**
 * A folder kept at workspaces/<name> and then renamed: its key list and signed settings name the old place, so no key
 * works at the new one. AMC says that the folder was moved and where it belongs, and it judges no record by the move.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workspaceVerificationHeadline } from "../src/cli-trust-flags.js";
import { runVerifyRepair } from "../src/cli-verify-repair.js";
import { readKeyRevocations, WorkspaceMovedError } from "../src/keys/keyRevocations.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { inspectSignatures } from "../src/studio/signatures.js";
import { lockVault } from "../src/vault/vault.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { appendSession, checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-moved-folder");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

/** A workspace with one sealed session at <tmp>/<first>, moved to <tmp>/<second>. */
function moved(first: string, second: string): { before: string; after: string } {
  const base = mkdtempSync(join(tmpdir(), "amc-moved-folder-"));
  roots.push(base);
  const before = join(base, first), after = join(base, second);
  mkdirSync(join(before, ".."), { recursive: true });
  mkdirSync(join(after, ".."), { recursive: true });
  checkpointWorkspace(roots, before);
  appendSession(before, "work", ["one line"]);
  expect(verifyLedgerIntegrity(before).errors).toEqual([]);
  lockVault(before);
  renameSync(before, after);
  return { before, after };
}

async function repairText(root: string, apply = false): Promise<{ code: number; text: string }> {
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(stripVTControlCharacters(String(line))); });
  const code = await runVerifyRepair({ apply, yes: true });
  return { code, text: lines.join("\n") };
}

test("a folder renamed under workspaces/ reads as moved, with its old name, and as whole again once it is back", async () => {
  const { before, after } = moved("workspaces/alpha", "workspaces/beta");
  const result = verifyLedgerIntegrity(after);
  expect(result.ok).toBe(false);
  expect(result.movedFrom).toBe("alpha");
  expect(result.chain.errors).toEqual([]);
  expect(result.governance.errors).toHaveLength(1);
  const [sentence] = result.governance.errors;
  expect(sentence).toContain("This folder was moved or renamed.");
  expect(sentence).toContain("ends in workspaces/alpha");
  expect(sentence).not.toMatch(/invalid|revocation/);

  const all = await verifyAll({ workspace: after, trust: loadTrustContext({}), sessionQuarantine: true });
  expect(all.status).toBe("FAIL");
  expect(all.movedFrom).toBe("alpha");
  expect(workspaceVerificationHeadline(all)).not.toContain("accept-head");
  expect(all.checks.find(check => check.id === "trust-config-signature")?.details).toEqual([sentence]);
  expect(JSON.stringify(all.checks)).not.toMatch(/signature verif\w+ failed|signature invalid/);
  for (const row of inspectSignatures(after).statuses) expect(row).toMatchObject({ valid: false, reason: "not checked: this folder was moved or renamed" });

  lockVault(after);
  renameSync(after, before);
  expect(verifyLedgerIntegrity(before)).toMatchObject({ ok: true, errors: [] });
  expect(verifyLedgerIntegrity(before).movedFrom).toBeUndefined();
  expect(inspectSignatures(before).statuses.filter(row => row.kind !== "agent").every(row => row.valid)).toBe(true);
});

test("the repair plan of a moved folder moves nothing, with --apply too", async () => {
  const { after } = moved("workspaces/alpha", "workspaces/beta");
  expect(planVerifyRepair(after)).toMatchObject({ verified: false, chainOk: true, action: "none", files: [], errorCounts: { governance: 1 } });
  const before = readFileSync(join(after, ".amc", "evidence.sqlite"));
  const { code, text } = await repairText(after, true);
  expect(code).toBe(1);
  expect(text).toContain("This folder was moved or renamed.");
  expect(text).toContain("Nothing has been changed.");
  expect(text).not.toMatch(/archive the evidence store|Re-sign those configs|malformed/);
  expect(readFileSync(join(after, ".amc", "evidence.sqlite")).equals(before)).toBe(true);
});

test("a folder without a workspaces parent that moves under one is told to leave it again", () => {
  const { after } = moved("project", "workspaces/project");
  const [sentence] = verifyLedgerIntegrity(after).governance.errors;
  expect(sentence).toContain("a path with no folder named workspaces in it");
});

test("a key list whose name was changed by hand is not called a move", () => {
  const { after } = moved("workspaces/alpha", "workspaces/beta");
  const path = join(after, ".amc", "keys", "revocations.signed.json");
  writeFileSync(path, readFileSync(path, "utf8").replace("keys:alpha", "keys:gamma"));
  expect(() => readKeyRevocations(after, true)).toThrow(/signature verification failed/);
  expect(verifyLedgerIntegrity(after).movedFrom).toBeUndefined();
});

test("a changed settings file is still named once the folder is back", () => {
  const { before, after } = moved("workspaces/alpha", "workspaces/beta");
  const policy = join(after, ".amc", "action-policy.yaml");
  writeFileSync(policy, `${readFileSync(policy, "utf8")}\n# changed by hand\n`);
  expect(verifyLedgerIntegrity(after).governance.errors[0]).toContain("Put it back");
  renameSync(after, before);
  expect(verifyLedgerIntegrity(before).governance.errors.join(" ")).toMatch(/Action policy signature invalid: digest mismatch/);
});

test("a copy at another name says the same and leaves the original alone", () => {
  const { before, after } = moved("workspaces/alpha", "workspaces/beta");
  cpSync(after, before, { recursive: true });
  expect(() => readKeyRevocations(after, true)).toThrow(WorkspaceMovedError);
  expect(readKeyRevocations(before, true)).toEqual([]);
});
