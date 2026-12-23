import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";

test("lite-score points to the full bank with its current question count", () => {
  const home = mkdtempSync(join(tmpdir(), "amc-lite-"));
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  try {
    vi.stubEnv("HOME", home);
    vi.stubEnv("AMC_HOME", join(home, "home"));
    vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, "credentials"));
    vi.stubEnv("AMC_AGENT_ID", "");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    vi.stubEnv("AMC_NO_SIGN", "0");
    initWorkspace({ workspacePath: cwd, trustBoundaryMode: "isolated" });
    const output = execFileSync(process.execPath, [resolve("dist/cli.js"), "lite-score"], {
      cwd, encoding: "utf8", env: { ...process.env, AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1" }
    });
    expect(output).toContain(`all ${questionBank.length} questions`);
  } finally {
    lockVault(cwd);
    vi.unstubAllEnvs();
  }
}, 120_000);
