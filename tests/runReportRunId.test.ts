/**
 * `loadRunReport` joins the run id into a path (`<runsDir>/<runId>.json`), and `amc bundle export --run` and every other
 * caller hand it the id as typed. Ids outside /^[A-Za-z0-9_-]+$/ are refused with RUN_ID_INVALID before any path is built.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadRunReport, loadVerifiedRunReport, resolveRunReport } from "../src/diagnostic/runReportResolution.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** A workspace whose legacy runs dir holds one run, and a sibling file a `../` id would reach. */
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-run-id-"));
  dirs.push(root);
  const ws = join(root, "ws");
  mkdirSync(join(ws, ".amc", "runs"), { recursive: true });
  writeFileSync(join(ws, ".amc", "runs", "run_ok-1.json"), JSON.stringify({ runId: "run_ok-1", ts: 1 }));
  writeFileSync(join(ws, ".amc", "outside.json"), JSON.stringify({ runId: "outside", ts: 2 }));
  writeFileSync(join(root, "abs.json"), JSON.stringify({ runId: "abs", ts: 3 }));
  return ws;
}
const reasonOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return "no error";
};

describe("loadRunReport run id", () => {
  test("a well-formed id loads", () => {
    expect(loadRunReport(workspace(), "run_ok-1").runId).toBe("run_ok-1");
  });

  test("a missing scoped directory permits the legacy lookup, and absence in both is reported without a path", () => {
    const ws = workspace();
    expect(loadRunReport(ws, "run_ok-1", "other-agent").runId).toBe("run_ok-1");
    expect(() => loadRunReport(ws, "missing", "other-agent")).toThrow(expect.objectContaining({
      statusCode: 404,
      message: "run report not found",
    }));
  });

  test("a non-file at the requested run refuses both exact and display reads even with a legacy copy", () => {
    const ws = workspace();
    mkdirSync(join(ws, ".amc", "agents", "other-agent", "runs", "run_ok-1.json"), { recursive: true });
    const refusal = expect.objectContaining({ statusCode: 409, message: "The stored run report could not be read safely." });
    expect(() => loadRunReport(ws, "run_ok-1", "other-agent")).toThrow(refusal);
    expect(() => resolveRunReport(ws, "run_ok-1", "other-agent")).toThrow(refusal);
  });

  test("latest display refuses a non-directory runs folder without a path", () => {
    const ws = workspace();
    const agentRoot = join(ws, ".amc", "agents", "other-agent");
    mkdirSync(agentRoot, { recursive: true });
    writeFileSync(join(agentRoot, "runs"), "not a directory");
    expect(() => resolveRunReport(ws, "latest", "other-agent")).toThrow(expect.objectContaining({
      statusCode: 409,
      message: "The stored runs folder could not be read safely.",
    }));
  });

  test.each([
    ["{invalid JSON", 400, "invalid JSON body"],
    ["null", 409, "The stored run report has an invalid format."],
  ])("refuses an unreadable report's contents without quoting them", (contents, statusCode, message) => {
    const ws = workspace();
    writeFileSync(join(ws, ".amc", "runs", "run_ok-1.json"), contents);
    expect(() => loadRunReport(ws, "run_ok-1")).toThrow(expect.objectContaining({ statusCode, message }));
  });

  test.each([["../outside"], ["../../abs"], ["/tmp/abs"], ["a/b"], ["a\\b"], ["."], [""], ["run.1"]])("%j is refused with RUN_ID_INVALID", (runId) => {
    const ws = workspace();
    expect(reasonOf(() => loadRunReport(ws, runId))).toBe("RUN_ID_INVALID");
    expect(() => loadRunReport(ws, runId)).toThrow(/^RUN_ID_INVALID: /);
    expect(loadVerifiedRunReport(ws, runId)).toBeNull();
  });

  test("an absolute id naming an existing file is refused, not read", () => {
    const ws = workspace();
    expect(reasonOf(() => loadRunReport(ws, join(ws, "..", "abs")))).toBe("RUN_ID_INVALID");
  });
});
