import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { writeStudioState } from "../src/studio/studioState.js";
import { workspaceMonitorKey } from "../src/trust/monitorPin.js";

// CLI-10: with AMC already running, `amc up` asked vault questions (or, without a terminal, refused for want of a
// passphrase) before it said AMC was running. No process is started here: the recorded pid is this test's own.
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("amc up when AMC already runs in the folder", () => {
  test("says it is running and asks for no passphrase", () => {
    const root = mkdtempSync(join(tmpdir(), "amc-up-running-"));
    roots.push(root);
    const previous = process.env.AMC_VAULT_PASSPHRASE;
    process.env.AMC_VAULT_PASSPHRASE = "synthetic-up-running-passphrase";
    try { initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" }); } finally {
      lockVault(root);
      if (previous === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = previous;
    }
    writeStudioState(root, { desktopProtocol: "amc-studio-desktop/1", pid: process.pid, startedTs: Date.now(), apiPort: 3481, gatewayPort: 3482, proxyPort: 3483, dashboardPort: 3481,
      host: "127.0.0.1", currentAgent: "default", vaultUnlocked: true, untrustedConfig: false, logFile: join(root, "studio.log") });
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", HOME: root, AMC_HOME: join(root, "amc-home"), AMC_VAULT_PASSPHRASE: "", AMC_VAULT_PASSPHRASE_FILE: "" };
    delete env.AMC_EXPECTED_MONITOR_FINGERPRINT;
    const up = (extra: NodeJS.ProcessEnv = {}) => {
      const run = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), "up", "--no-open"],
        { cwd: root, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000, input: "" });
      return { status: run.status, lines: run.stdout.trim().split(/\r?\n/), output: `${run.stdout}\n${run.stderr}` };
    };
    const { status, output, lines } = up();
    expect(status, output).toBe(0);
    expect(output).toContain("AMC is already running in this folder");
    expect(output).toContain("http://127.0.0.1:3481/console");
    expect(output).not.toContain("passphrase");
    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines).toContain("default has no requests waiting for approval.");
    expect(lines).toContain("Latest score for default: not checked yet. To score this folder: amc run");
    expect(output).toContain("amc down");
    expect(output).not.toMatch(/report card|Advanced endpoints|IntegrityIndex|Verified artefacts/);
    // T-143: an unpinned key gets the pin step (both routes, the fingerprint) after the running notice.
    const fingerprint = workspaceMonitorKey(root).fingerprint;
    expect(output).toContain(`This workspace's monitor key fingerprint is ${fingerprint}`);
    expect(output).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(output.indexOf("AMC_EXPECTED_MONITOR_FINGERPRINT")).toBeGreaterThan(output.indexOf("amc down"));
    // Pinned (here by the expected fingerprint), nothing about the pin is printed.
    const pinned = up({ AMC_EXPECTED_MONITOR_FINGERPRINT: fingerprint });
    expect(pinned.status, pinned.output).toBe(0);
    expect(pinned.output).toContain("AMC is already running in this folder");
    expect(pinned.output).not.toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(pinned.output).not.toContain("monitor key");
    // This folder has no signed desktop owner. A live pid and matching
    // recorder cannot turn that into a trusted automatic desktop sign-in.
    const desktop = up({ AMC_STUDIO_DESKTOP: "1", AMC_EXPECTED_MONITOR_FINGERPRINT: fingerprint,
      AMC_VAULT_PASSPHRASE: "synthetic-up-running-passphrase" });
    expect(desktop.status, desktop.output).toBe(1);
    expect(desktop.output).toMatch(/desktop.*settings/i);
    expect(desktop.output).not.toContain("AMC is already running");
    expect(desktop.output).not.toContain("http://127.0.0.1:3481/console");
  }, 240_000);
});
