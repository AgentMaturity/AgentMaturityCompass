import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { execCliCommand } from "../src/studio/cliBridge.js";

/**
 * S4 end to end: a real bridged `amc` child does not see Studio's vault unlock variable. With a private
 * AMC_VAULT_PASSPHRASE_FILE in the parent, a child that inherited it would unlock the vault and print `unlocked=yes`.
 */
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("a bridged child, even for the admin token or an OWNER, cannot unlock the vault from Studio's environment", async () => {
  const passphrase = "cli-bridge-child-env-fixture";
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-cli-child-env-")));
  dirs.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const secrets = realpathSync(mkdtempSync(join(tmpdir(), "amc-cli-child-env-secret-")));
  dirs.push(secrets);
  const passFile = join(secrets, "pass");
  writeFileSync(passFile, passphrase);
  chmodSync(passFile, 0o600);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", passFile);

  const result = await execCliCommand(workspace, { command: "status", timeout: 60_000 }, "full");

  expect(result.ok, result.stderr).toBe(true);
  expect(result.stdout).toContain("Vault: exists=yes unlocked=no");
}, 90_000);
