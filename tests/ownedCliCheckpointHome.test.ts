import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { startStudioChildProcess } from "../src/e2e/smokeSteps.js";
import { execCliCommand } from "../src/studio/cliBridge.js";

// Observe each launch immediately before the process boundary. No listener or Studio daemon is needed.
const launches = vi.hoisted(() => [] as { cwd: string; env: NodeJS.ProcessEnv }[]);
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn(_file: string, _args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
    launches.push(options);
    throw new Error("Captured owned CLI launch.");
  },
}));
afterEach(() => { launches.length = 0; vi.unstubAllEnvs(); });

test.each(["Studio bridge", "smoke Studio"])("%s keeps parent-relative checkpoint settings when changing cwd", async name => {
  const cwd = mkdtempSync(join(tmpdir(), "amc-owned-cli-home-"));
  try {
    const amc = process.env.AMC_HOME!, store = join(amc, "operator-checkpoints");
    vi.stubEnv("AMC_HOME", relative(process.cwd(), amc));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", relative(process.cwd(), store));
    mkdirSync(join(cwd, "dist"));
    writeFileSync(join(cwd, "dist", "cli.js"), ""); // The smoke launcher requires a local entry even with a mocked spawn.
    const started = name === "Studio bridge" ? execCliCommand(cwd, { command: "guardrails status" }, "full")
      : startStudioChildProcess({ repoRoot: cwd, workspace: cwd, host: "127.0.0.1",
        apiPort: 0, dashboardPort: 0, gatewayPort: 0, proxyPort: 0, metricsPort: 0, vaultPassphrase: "fixture" });
    await expect(started).rejects.toThrow("Captured owned CLI launch.");
    expect(launches).toHaveLength(1);
    expect(launches[0]!.cwd).toBe(cwd);
    expect(launches[0]!.env.AMC_HOME).toBe(amc);
    expect(launches[0]!.env.AMC_CONTROL_CHECKPOINT_DIR).toBe(store);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
