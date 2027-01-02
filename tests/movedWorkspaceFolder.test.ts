/**
 * A folder kept at workspaces/<name> and then renamed: its key list and signed settings name the old place, so no key
 * works at the new one. AMC says that the folder was moved and where it belongs, and it judges no record by the move.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workspaceVerificationHeadline } from "../src/cli-trust-flags.js";
import { runVerifyRepair } from "../src/cli-verify-repair.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { buildAgentConfig, scaffoldAgent } from "../src/fleet/registry.js";
import { readKeyRevocations, WorkspaceMovedError } from "../src/keys/keyRevocations.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { planVerifyRepair } from "../src/ledger/verifyRepair.js";
import { inspectSignatures } from "../src/studio/signatures.js";
import { lockVault } from "../src/vault/vault.js";
import { verifyAll } from "../src/verify/verifyAll.js";
import { trustConfigPath } from "../src/trust/trustConfig.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { appendSession, checkpointedWorkspace, checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";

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

interface Places { readonly before: string; readonly after: string }

/** <tmp>/<first> and <tmp>/<second>, with nothing in them yet. */
function places(first: string, second: string): Places {
  const base = mkdtempSync(join(tmpdir(), "amc-moved-folder-"));
  roots.push(base);
  const before = join(base, first), after = join(base, second);
  mkdirSync(join(before, ".."), { recursive: true });
  mkdirSync(join(after, ".."), { recursive: true });
  return { before, after };
}

function move({ before, after }: Places): Places {
  expect(verifyLedgerIntegrity(before).errors).toEqual([]);
  lockVault(before);
  renameSync(before, after);
  return { before, after };
}

/** A workspace with one sealed session at <tmp>/<first>, moved to <tmp>/<second>. */
function moved(first: string, second: string): Places {
  const at = places(first, second);
  checkpointWorkspace(roots, at.before);
  appendSession(at.before, "work", ["one line"]);
  return move(at);
}

/** The same with signed ledger checkpoints, which name the old place too. */
async function movedWithCheckpoints(first: string, second: string): Promise<Places> {
  const at = places(first, second);
  await checkpointedWorkspace(roots, at.before);
  return move(at);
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

test.each([
  ["without", async () => moved("workspaces/alpha", "workspaces/beta")],
  ["with", async () => movedWithCheckpoints("workspaces/alpha", "workspaces/beta")]
])("a setting that was changed by hand is named in a moved folder %s signed checkpoints, and again once it is back", async (_kind, prepare) => {
  const { before, after } = await prepare();
  const changed = "Action policy signature invalid: digest mismatch";
  for (const file of [join(after, ".amc", "action-policy.yaml"), trustConfigPath(after)]) appendFileSync(file, "\n# changed by hand\n");

  const result = verifyLedgerIntegrity(after);
  expect(result).toMatchObject({ ok: false, movedFrom: "alpha" });
  expect(result.governance.errors).toEqual([expect.stringContaining("This folder was moved or renamed."), changed]);
  expect(result.onlyMoved).toBeUndefined();
  const reasons = Object.fromEntries(inspectSignatures(after).statuses.map(row => [row.kind, row.reason]));
  expect(reasons).toMatchObject({ "action-policy": "digest mismatch", gateway: "not checked: this folder was moved or renamed" });
  const all = await verifyAll({ workspace: after, trust: loadTrustContext({}), sessionQuarantine: true });
  expect(all.checks.find(check => check.id === "trust-config-signature")?.details).toEqual(["digest mismatch"]);

  // The evidence is whole, so nothing is archived; and the settings are not signed again at a path where no key works.
  const plan = planVerifyRepair(after);
  expect(plan).toMatchObject({ verified: false, action: "none", files: [] });
  expect(plan.onlyMoved).toBeUndefined();
  const { code, text } = await repairText(after, true);
  expect(code).toBe(1);
  expect(text).toContain(changed);
  expect(text).toContain("No record failed its check, but a signed setting did.");
  expect(text).not.toMatch(/only finding|archive the evidence store|Re-sign those configs/);

  renameSync(after, before);
  expect(verifyLedgerIntegrity(before).governance.errors).toEqual([changed]);
});

test("an agent's signature file that was taken away in a moved folder is named, too", () => {
  const at = places("workspaces/alpha", "workspaces/beta");
  checkpointWorkspace(roots, at.before);
  for (const agentId of ["whole", "unsigned"]) {
    scaffoldAgent(at.before, buildAgentConfig({ agentId, agentName: agentId, role: "assistant", domain: "general", primaryTasks: ["fixture"],
      stakeholders: ["owner"], riskTier: "low", templateId: "openai", baseUrl: "http://127.0.0.1:1", routePrefix: `/${agentId}`, auth: { type: "none" } }));
  }
  const { after } = move(at);
  rmSync(`${getAgentPaths(after, "unsigned").agentConfig}.sig`);
  expect(verifyLedgerIntegrity(after).governance.errors.slice(1)).toEqual(["Agent config signature invalid for unsigned: signature missing"]);
});

test("amc verify and amc status name the changed setting in a moved folder", () => {
  const { after } = moved("workspaces/alpha", "workspaces/beta");
  const amc = (...args: string[]): string => {
    const done = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], { cwd: after, encoding: "utf8", timeout: 110_000,
      env: { ...process.env, HOME: process.env.AMC_HOME, AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1" } });
    return `${done.stdout}${done.stderr}`;
  };
  expect(amc("verify")).toContain("Ledger verification NOT COMPLETE");
  expect(amc("status")).not.toMatch(/changed after it was signed|signature does not check out/);
  appendFileSync(join(after, ".amc", "gateway.yaml"), "\n# changed by hand\n");
  const verified = amc("verify");
  expect(verified).toContain("Ledger verification FAILED — this folder was moved or renamed, and a signed setting failed its check");
  expect(verified).toContain("- Gateway config signature invalid: config digest mismatch");
  const status = amc("status");
  expect(status).toContain("This folder was moved or renamed.");
  expect(status).toContain("The settings for the way to the AI companies (.amc/gateway.yaml): not in order. The file was changed after it was signed");
  expect(status).not.toContain("not checked:");
}, 600_000);

test("a copy at another name says the same and leaves the original alone", () => {
  const { before, after } = moved("workspaces/alpha", "workspaces/beta");
  cpSync(after, before, { recursive: true });
  expect(() => readKeyRevocations(after, true)).toThrow(WorkspaceMovedError);
  expect(readKeyRevocations(before, true)).toEqual([]);
});
