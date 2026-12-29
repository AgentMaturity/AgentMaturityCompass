import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { passportInitCliAsync, passportPolicyPrintCli, passportVerifyPolicyCli } from "../src/passport/passportCli.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { loadPassportPolicyAsync, passportPolicyPath, passportPolicySigPath, savePassportPolicy } from "../src/passport/passportStore.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let workspace: string;
const original = YAML.stringify(defaultPassportPolicy());

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-passport-init-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

test("printing the first passport policy waits for the keys before saving both files", () => {
  const passphrase = process.env.AMC_VAULT_PASSPHRASE;
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  expect(() => passportPolicyPrintCli(workspace)).toThrow(/vault locked/i);
  expect(existsSync(passportPolicyPath(workspace))).toBe(false);
  expect(existsSync(passportPolicySigPath(workspace))).toBe(false);
  unlockVault(workspace, passphrase);
  expect(passportPolicyPrintCli(workspace)).toEqual(defaultPassportPolicy());
  expect(passportVerifyPolicyCli(workspace).valid).toBe(true);
});

test("passport init signs the exact unsigned default while readers leave it alone", async () => {
  const path = passportPolicyPath(workspace);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, original);
  expect(passportPolicyPrintCli(workspace)).toEqual(defaultPassportPolicy());
  expect(await loadPassportPolicyAsync(workspace)).toEqual(defaultPassportPolicy());
  expect(passportVerifyPolicyCli(workspace)).toMatchObject({ valid: false, signatureExists: false });
  expect((await passportInitCliAsync(workspace)).signature.valid).toBe(true);
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(passportVerifyPolicyCli(workspace).valid).toBe(true);
});

test("passport init leaves edits and existing signatures for review", async () => {
  const path = passportPolicyPath(workspace), sig = passportPolicySigPath(workspace);
  mkdirSync(dirname(path), { recursive: true });
  for (const edited of [original + "\n", original.replace("allowAgentReadOnlyBadge: true", "allowAgentReadOnlyBadge: false")]) {
    writeFileSync(path, edited);
    expect((await passportInitCliAsync(workspace)).signature).toMatchObject({ valid: false, signatureExists: false });
    expect(readFileSync(path, "utf8")).toBe(edited);
    expect(existsSync(sig)).toBe(false);
  }
  writeFileSync(path, original);
  writeFileSync(sig, "{}");
  expect((await passportInitCliAsync(workspace)).signature).toMatchObject({ valid: false, signatureExists: true });
  expect(readFileSync(sig, "utf8")).toBe("{}");
});

test("a locked save preserves the previous signed passport policy", () => {
  const policy = defaultPassportPolicy();
  const { path, sigPath } = savePassportPolicy(workspace, policy);
  const signature = readFileSync(sigPath);
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const { passportPolicy } = policy;
  const governance = { ...passportPolicy.governance, allowAgentReadOnlyBadge: false };
  expect(() => savePassportPolicy(workspace, { passportPolicy: { ...passportPolicy, governance } })).toThrow(/vault locked/i);
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(readFileSync(sigPath)).toEqual(signature);
  expect(passportVerifyPolicyCli(workspace).valid).toBe(true);
});
