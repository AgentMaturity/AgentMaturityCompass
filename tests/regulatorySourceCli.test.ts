import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";

it("contacts a publisher only on check and gives an offline reviewer JSON and distinct exit codes", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-publisher-cli-")));
  const workspace = join(root, "workspace"), preload = join(root, "responses.mjs");
  const home = join(root, "home"), secret = randomUUID(), checkpoints = join(root, "checkpoints");
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", secret);
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    writeFileSync(preload, `
      import { appendFileSync } from "node:fs";
      globalThis.fetch = async address => {
        appendFileSync("calls.log", new URL(address).hostname + "\\n");
        return new Response("<rss><channel><item><title>AI guidance</title></item></channel></rss>");
      };`);
    const call = (action: string, framework: string, expected: number) => {
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, resolve("dist/amc.js"),
        "compliance", "regulatory-" + action, "--framework", framework, "--json"], {
        cwd: workspace, encoding: "utf8", timeout: 30_000,
        env: { PATH: process.env.PATH, HOME: home, AMC_HOME: home, AMC_CONTROL_CHECKPOINT_DIR: checkpoints,
          AMC_VAULT_PASSPHRASE: secret, NO_COLOR: "1" }
      });
      expect(result.status, result.stderr.slice(0, 200)).toBe(expected);
      return JSON.parse(result.stdout);
    };
    expect(call("gap", "GDPR", 2)).toMatchObject({ state: "unobserved", attempted: 0 });
    const first = call("check", "GDPR", 0);
    expect(first).toMatchObject({ state: "baseline", attempted: 1, newCount: 0, reviewRequired: true });
    expect(first.historyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(call("gap", "GDPR", 2)).toMatchObject({ historyHash: first.historyHash, attempted: 0 });
    expect(call("check", "ISO_42001", 2)).toMatchObject({ state: "manual-only", attempted: 0 });
    expect(call("check", "unknown", 1)).toMatchObject({ state: "error", reviewRequired: true });
    expect(readFileSync(join(workspace, "calls.log"), "utf8")).toBe("www.edpb.europa.eu\n");
  } finally {
    vi.unstubAllEnvs();
  }
}, 140_000);
