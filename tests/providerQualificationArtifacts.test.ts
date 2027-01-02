import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { expect, test } from "vitest";

const workflow = YAML.parse(readFileSync(".github/workflows/native-route-qualification.yml", "utf8"));
const probe = workflow.jobs.qualify.steps.find((step: { name?: string }) => step.name?.startsWith("Exercise every native"));
const upload = workflow.jobs.qualify.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/upload-artifact"));

test("qualification uploads only the three checked receipts after screening the log and every artifact", () => {
  const guard = probe.run.slice(probe.run.indexOf("node --input-type"), probe.run.indexOf('exit "$code"'));
  const files = ["qualification/acp.json", "qualification/live.json", "qualification/CAPABILITY_MATRIX.md"];
  const key = "disposable-provider-placeholder";
  const check = (leak?: string) => {
    const temp = mkdtempSync(join(tmpdir(), "amc-provider-screen-"));
    mkdirSync(join(temp, "qualification"));
    for (const file of ["probe.log", ...files]) writeFileSync(join(temp, file), file === leak ? key : "{}");
    const output = join(temp, "output");
    writeFileSync(output, "");
    const result = spawnSync("/bin/bash", ["-eu", "-c", guard], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, RUNNER_TEMP: temp, AMC_CANARY_KEYS: JSON.stringify({ example: key }) },
      encoding: "utf8"
    });
    expect(result.stdout + result.stderr).not.toContain(key);
    return { status: result.status, output: readFileSync(output, "utf8").trim() };
  };
  expect.soft(check()).toEqual({ status: 0, output: "screened=true" });
  for (const file of ["probe.log", ...files]) {
    const blocked = check(file);
    expect.soft(blocked.status, file).not.toBe(0);
    expect.soft(blocked.output, file).toBe("");
  }
  expect(upload.if).toBe("always() && steps.probe.outputs.screened == 'true'");
  expect(probe.id).toBe("probe");
  expect(upload.with.path.trim().split("\n")).toEqual(files.map(file => "${{ runner.temp }}/" + file));
});
