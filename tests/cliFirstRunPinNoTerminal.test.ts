import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";

// T-143: the built CLI with no terminal (stdin is not a TTY under spawnSync) and no agent marker, in a fresh folder with
// its own HOME and AMC home. The monitor key is pinned through the unattended route only with an expected fingerprint.
const root = mkdtempSync(join(tmpdir(), "amc-first-run-pin-"));
const dir = join(root, "proj"), home = join(root, "home"), amcHome = join(root, "amc-home");
for (const path of [dir, home, amcHome]) { mkdirSync(path); chmodSync(path, 0o700); }
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", HOME: home, AMC_HOME: amcHome, AMC_CONTROL_CHECKPOINT_DIR: join(root, "ckpt"),
  // A path, so no remembered passphrase ever reaches the macOS Keychain of the person running the suite.
  AMC_VAULT_REMEMBER_FILE: join(amcHome, "remembered-vault.json") };
for (const name of [...AGENT_ENV_MARKERS, "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_NO_SIGN", "AMC_EXPECTED_MONITOR_FINGERPRINT", "CI", "GITHUB_ACTIONS"]) delete env[name];
const amc = (args: string[], extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args],
  { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", timeout: 180_000 });
const trustList = join(amcHome, "trust", "amc-trust-list.json");

describe("first verify without a terminal", () => {
  let fingerprint = "";

  test("first-run setup, then the pin refusal names the unattended route and the fingerprint", () => {
    const setup = amc(["--yes", "--no-menu"]);
    expect(setup.status, setup.stderr).toBe(0);
    // The setup output names both routes; it does not print the fingerprint, which --status shows.
    expect(setup.stdout).toContain("run amc trust pin-monitor at a terminal");
    expect(setup.stdout).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    const status = amc(["trust", "pin-monitor", "--status"]);
    expect(status.status, status.stderr).toBe(0);
    fingerprint = /Monitor key fingerprint: ([0-9a-f]{64})/.exec(status.stdout)?.[1] ?? "";
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const refused = amc(["trust", "pin-monitor"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("must be run at an interactive terminal");
    expect(refused.stdout).toContain(`AMC_EXPECTED_MONITOR_FINGERPRINT`);
    expect(refused.stdout).toContain(`This workspace's monitor key fingerprint is ${fingerprint}`);
    expect(existsSync(trustList)).toBe(false);
  }, 300_000);

  // Regression check: amc verify honoured the expected fingerprint before T-143; this pins that it still does.
  test("regression: verify passes with the expected fingerprint, and a wrong one is refused", () => {
    expect(amc(["verify"]).status).toBe(1);
    const wrong = amc(["verify"], { AMC_EXPECTED_MONITOR_FINGERPRINT: "ab".repeat(32) });
    expect(wrong.status).toBe(1);
    expect(wrong.stdout + wrong.stderr).toContain("does not match the expected");
    expect(amc(["verify"]).status).toBe(1);
    const pinned = amc(["verify"], { AMC_EXPECTED_MONITOR_FINGERPRINT: fingerprint });
    expect(pinned.status, pinned.stdout + pinned.stderr).toBe(0);
    expect(pinned.stdout).toContain("Ledger verification PASSED");
    const json = amc(["verify", "--json", "--expect-monitor", fingerprint]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, errors: [], trustRoot: { anchored: true } });
    expect(pinned.stdout).toContain(`Anchored to the pinned monitor key ${fingerprint}`);
  }, 120_000);
});
