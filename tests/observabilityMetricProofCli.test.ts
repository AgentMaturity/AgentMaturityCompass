import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, test } from "vitest";

const runtime = resolve("node_modules/tsx/dist/cli.mjs");
const cli = resolve("src/cli.ts");
const root = mkdtempSync(join(tmpdir(), "amc-proof-cli-"));
const workspace = join(root, "workspace");
mkdirSync(workspace);
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a required evaluation claim exits nonzero and persists its refusal in the scored report", () => {
  const child = spawnSync(
    process.execPath,
    [runtime, cli, "run", "--score-only", "--require-observability-evaluation-proof", "--json"],
    {
      cwd: workspace,
      env: {
        ...process.env,
        HOME: root,
        AMC_HOME: join(root, "home"),
        AMC_CONTROL_CHECKPOINT_DIR: join(root, "control"),
        AMC_NO_AUTO_REBUILD: "1",
        NO_COLOR: "1",
      },
      encoding: "utf8",
      timeout: 100_000,
    }
  );
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr).toBe(1);
  const result = JSON.parse(child.stdout);
  expect(result.claimEligible).toBe(false);
  expect(result.observabilityEvaluationProof).toMatchObject({ passed: false, coverage: 0, sampleSize: 0 });
  const report = JSON.parse(readFileSync(join(workspace, ".amc", "runs", result.runId + ".json"), "utf8"));
  expect(report.metricValidation.observabilityEvaluationProofRequired).toBe(true);
  expect(report.metricValidation.rows[0]).toMatchObject({ status: "fail", observabilityEvaluationCoverage: 0 });
  expect(report.metricValidation.evalPack.rows[0].rowHash).toMatch(/^[a-f0-9]{64}$/);
}, 120_000);
