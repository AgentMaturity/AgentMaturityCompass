import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

test("component confidence uses the chosen agent's newest run or the run named by ID", () => {
  const cwd = mkdtempSync(join(tmpdir(), "amc-confidence-"));
  const dir = join(cwd, ".amc", "agents", "alpha", "runs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cwd, ".amc", "agent.config.yaml"), "id: default");
  writeFileSync(join(dir, "..", "agent.config.yaml"), "id: alpha");
  for (const ts of [1, 2]) {
    const runId = "alpha-" + ts;
    writeFileSync(join(dir, runId + ".json"), JSON.stringify({
      agentId: "alpha", runId, ts, status: "UNSIGNED", layerScores: [],
      questionScores: [{ questionId: "test", confidence: ts / 10, evidenceEventIds: [] }]
    }));
  }
  const run = (...args: string[]) => execFileSync(process.execPath, [resolve("dist/cli.js"), "confidence-components", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, HOME: cwd, AMC_HOME: join(cwd, "home"),
      AMC_CREDENTIALS_FILE: join(cwd, "credentials"), AMC_AGENT_ID: "", AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1" }
  });
  expect(run("--agent", "alpha")).toContain("**Overall:** 6.0%");
  expect(run("--run", "alpha-1")).toContain("**Overall:** 3.0%");
}, 60_000);
