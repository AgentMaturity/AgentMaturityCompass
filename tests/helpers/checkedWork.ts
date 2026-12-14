import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { expect } from "vitest";

export async function checkReport(workspace: string, agentId: string, init = true) {
  const cli = await import(pathToFileURL(resolve("dist/outcomes/outcomeCli.js")).href) as typeof import("../../src/outcomes/outcomeCli.js");
  if (init) cli.outcomesInitCli({ workspace, agentId });
  const result = await cli.outcomesReportCliAsync({ workspace, agentId, window: "1d" });
  const report = JSON.parse(readFileSync(result.jsonPath, "utf8"));
  const md = readFileSync(result.mdPath, "utf8");
  expect(md).toContain("Checked work");
  expect(report.agentId).toBe(agentId);
  const observed = report.observedWork;
  expect(observed).toBeDefined();
  for (const row of [...observed.verdicts, ...observed.actions]) {
    expect(row.eventId).toBeTruthy();
    expect(md).toContain(row.eventId);
  }
  return observed;
}
