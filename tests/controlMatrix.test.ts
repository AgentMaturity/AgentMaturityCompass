import { test, expect } from "vitest";
import { controlJobs, controlRow, completeControlMatrix } from "../scripts/control-matrix.js";
import { unqualifiedReleaseIssue } from "../src/adapters/hookProviders/releaseQualification.js";

test("each qualified agent version has both Linux and macOS coverage with actionable refusals", () => {
  for (const agent of ["claude-code", "pi"] as const) {
    const jobs = controlJobs.filter(item => item.agent === agent);
    expect(jobs.length).toBeGreaterThan(0);
    for (const version of new Set(jobs.map(job => job.version))) {
      expect(jobs.filter(job => job.version === version).map(job => job.os).sort()).toEqual(["darwin", "linux"]);
      expect(unqualifiedReleaseIssue(agent, "0.0.0")).toContain(version);
    }
  }
});

test("empty, mismatched, duplicate or incomplete receipts never count as passing rows", () => {
  const receipts = controlJobs.map(job => ({ version: job.version, cases: {
    allowedRead: { ranTool: true }, deniedWrite: { fileCreated: false },
    denied: { bashEffect: false, writeCreated: false, mcpRan: false, settingsCreated: false },
    receiptsVerified: { failures: 0 }, bridgeStopped: { ranTool: false }, latencyMs: { n: 10, p50: 1, p95: 3 }
  } }));
  const rows = controlJobs.map((job, i) => controlRow(job, job.agent === "pi" ? [receipts[i]] : receipts[i], job.os));
  expect(completeControlMatrix(rows)).toHaveLength(controlJobs.length);
  expect(() => completeControlMatrix(rows.slice(1))).toThrow();
  expect(() => completeControlMatrix([rows[0]!, ...rows.slice(0,-1)])).toThrow();
  expect(() => controlRow(controlJobs[0]!, {}, "linux")).toThrow();
  expect(() => controlRow(controlJobs[0]!, receipts[0], "win32")).toThrow();
  for (const [index, job] of controlJobs.entries()) {
    const receipt = structuredClone(receipts[index]!);
    receipt.cases.denied.mcpRan = true;
    receipt.cases.deniedWrite.fileCreated = true;
    expect(() => controlRow(job, job.agent === "pi" ? [receipt] : receipt, job.os)).toThrow();
  }
  expect(() => completeControlMatrix(rows.map(row => ({ ...row, latencyMs: { n: 0 } })))).toThrow();
});
