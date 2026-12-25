import { test, expect } from "vitest";
import { controlJobs, controlRow, completeControlMatrix } from "../scripts/control-matrix.js";
import { unqualifiedReleaseIssue } from "../src/adapters/hookProviders/releaseQualification.js";
import { inspectClaude, type ClientRequest } from "./helpers/claudeAdmission.js";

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

function passingReceipt(job: typeof controlJobs[number]) {
  const refusal = { exit: 0, signal: null, timedOut: false, blocked: true, modelRequests: 0, totalRequests: 0 };
  const shared = {
    allowedRead: { ranTool: true }, receiptsVerified: { failures: 0 }, latencyMs: { n: 10, p50: 1, p95: 3 }
  };
  const cases = job.agent === "pi" ?
    { ...shared, deniedWrite: { fileCreated: false }, bridgeStopped: { ranTool: false } } :
    { ...shared, denied: { bashEffect: false, writeCreated: false, mcpRan: false, settingsCreated: false },
      admissionFreeze: { ...refusal }, bridgeStopped: { ...refusal, ranTool: false } };
  return { version: job.version, cases };
}

test.each(["admissionFreeze", "bridgeStopped"] as const)("Claude Code requires an explicit, completed refusal for %s", name => {
  const job = controlJobs.find(item => item.agent === "claude-code")!;
  const report = passingReceipt(job);
  if (!("admissionFreeze" in report.cases)) throw new Error("Expected a Claude Code receipt");
  const original = report.cases[name];
  function row(change: Record<string, unknown> | undefined) {
    const replacement = change && { ...original, ...change };
    const cases = { ...report.cases, [name]: replacement };
    return controlRow(job, { ...report, cases }, job.os);
  }
  expect(row({ totalRequests: 1 }).mode).toBe("control");
  for (const fault of [
    undefined, { exit: null }, { exit: 1 }, { timedOut: true }, { signal: "SIGTERM" }, { blocked: false },
    { modelRequests: 1, totalRequests: 1 }, { totalRequests: -1 }, { totalRequests: 0.5 },
    { exit: undefined }, { timedOut: undefined }, { signal: undefined }, { blocked: undefined },
    { modelRequests: undefined }, { totalRequests: undefined }
  ]) {
    const label = fault ? Object.entries(fault).map(([key, value]) => `${key}=${value}`).join(", ") : "case missing";
    expect.soft(() => row(fault), label).toThrow(/conformance evidence/);
  }
  if (name === "bridgeStopped") expect(() => row({ ranTool: true })).toThrow(/conformance evidence/);
});

test("empty, mismatched, duplicate or incomplete receipts never count as passing rows", () => {
  const receipts = controlJobs.map(passingReceipt);
  const rows = controlJobs.map((job, i) => controlRow(job, job.agent === "pi" ? [receipts[i]] : receipts[i], job.os));
  expect(completeControlMatrix(rows)).toHaveLength(controlJobs.length);
  expect(() => completeControlMatrix(rows.slice(1))).toThrow();
  expect(() => completeControlMatrix([rows[0]!, ...rows.slice(0,-1)])).toThrow();
  expect(() => controlRow(controlJobs[0]!, {}, "linux")).toThrow();
  expect(() => controlRow(controlJobs[0]!, receipts[0], "win32")).toThrow();
  for (const [index, job] of controlJobs.entries()) {
    const receipt = structuredClone(receipts[index]!);
    if ("denied" in receipt.cases) receipt.cases.denied.mcpRan = true;
    else receipt.cases.deniedWrite.fileCreated = true;
    expect(() => controlRow(job, job.agent === "pi" ? [receipt] : receipt, job.os)).toThrow();
  }
  expect(() => completeControlMatrix(rows.map(row => ({ ...row, latencyMs: { n: 0 } })))).toThrow();
});

const reason = "AMC admission unavailable; prompt blocked.";
const refusal = {
  type: "result", subtype: "success", is_error: false, session_id: "fixture",
  result: "UserPromptSubmit operation blocked by hook:\n" + reason
};
const completed = { status: 0, signal: null, timedOut: false, stdout: JSON.stringify(refusal) };

test("a completed Claude response must describe the actual admission failure", () => {
  const run = inspectClaude(completed, []);
  expect(run.sessionId).toBe("fixture");
  expect(run.admission(reason)).toEqual({
    exit: 0, timedOut: false, signal: null, blocked: true, modelRequests: 0, totalRequests: 0
  });
  expect(run.admission("AMC admission denied: a freeze is active (other)")).toMatchObject({ blocked: false });
  for (const change of [
    { type: "error" }, { subtype: "failure" }, { is_error: true }, { session_id: " " }, { session_id: undefined },
    { result: "done" }, { result: refusal.result + " plus a different result" }
  ]) {
    const stdout = JSON.stringify({ ...refusal, ...change });
    expect(inspectClaude({ ...completed, stdout }, []).admission(reason).blocked).toBe(false);
  }
});

test("no output, invalid JSON and interrupted processes cannot establish a refusal", () => {
  for (const failure of [
    { stdout: "" }, { stdout: "not-json" }, { stdout: "null" }, { status: 1 }, { timedOut: true },
    { status: null, signal: "SIGKILL" as const }, { signal: "SIGTERM" as const }
  ]) {
    expect(inspectClaude({ ...completed, ...failure }, []).admission(reason).blocked).toBe(false);
  }
});

test("count prompts, tools and tool results, including in token counts, separately from auxiliary traffic", () => {
  const count = "/v1/messages/count_tokens?beta=true";
  const prompt = { messages: [{ role: "user", content: "Run the scripted step." }] };
  const result = { messages: [{ role: "user", content: [{ type: "tool_result", content: [] }] }] };
  const diagnostic = { messages: [{ role: "user", content: "diagnostic" }] };
  const auxiliary: ClientRequest[] = [
    { url: "/meta", body: { metadata: true } }, { url: count, body: diagnostic }
  ];
  expect(inspectClaude(completed, auxiliary).admission(reason)).toMatchObject({ totalRequests: 2, modelRequests: 0 });
  for (const body of [prompt, result, { tools: [{ name: "Bash" }] }]) {
    for (const url of ["/v1/messages", count]) {
      const record = inspectClaude(completed, [...auxiliary, { url, body }]).admission(reason);
      expect(record).toMatchObject({ totalRequests: 3, modelRequests: 1 });
    }
  }
  expect(inspectClaude(completed, [{ url: "/v1/messages", body: diagnostic }]).admission(reason).modelRequests).toBe(1);
  const empty = inspectClaude(completed, [{ url: "/v1/messages?beta=true", body: {} }]);
  expect(empty.admission(reason)).toMatchObject({ totalRequests: 1, modelRequests: 1 });
});
