import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc observe model …` in process: the owner check before an export is read, neighbors as JSON or HTML, cohorts,
 * and the `groups` audit verbs. The analysis modules are tested in predictionCohorts, embeddingCohorts and
 * aggregateGroupAudit tests.
 */
const m = vi.hoisted(() => ({
  principal: vi.fn((..._args: unknown[]) => ({ roles: ["OWNER"] as string[] })),
  embeddingCohort: vi.fn((..._args: unknown[]) => ({ anchor: "x1", rows: 3 })),
  embeddingSelectionHtml: vi.fn((..._args: unknown[]) => "<!doctype html><table></table>"),
  predictionCohortReport: vi.fn((..._args: unknown[]) => ({ cohorts: 2 })),
  proposeGroupUse: vi.fn(async (..._args: unknown[]) => ({ proposalId: "g1" })),
  requestGroupUse: vi.fn(async (..._args: unknown[]) => ({ requestId: "r1" })),
  fileGroupUse: vi.fn(async (..._args: unknown[]) => ({ reviewId: "rv1", other: "hidden" })),
  evaluateGroupOutcomes: vi.fn((..._args: unknown[]) => ({ groups: [] })),
}));
vi.mock("../src/auth/observabilityPrincipal.js", () => ({ localObservabilityPrincipal: m.principal }));
vi.mock("../src/monitoring/embeddingCohorts.js", () => ({ embeddingCohort: m.embeddingCohort }));
vi.mock("../src/monitoring/embeddingSelectionHtml.js", () => ({ embeddingSelectionHtml: m.embeddingSelectionHtml }));
vi.mock("../src/monitoring/predictionCohorts.js", () => ({ predictionCohortReport: m.predictionCohortReport }));
vi.mock("../src/monitoring/groupOutcomeAudit.js", () => ({
  proposeGroupUse: m.proposeGroupUse, requestGroupUse: m.requestGroupUse, fileGroupUse: m.fileGroupUse, evaluateGroupOutcomes: m.evaluateGroupOutcomes,
}));

const { registerPredictionCohortCommands } = await import("../src/monitoring/predictionCohortCli.js");

const root = mkdtempSync(join(tmpdir(), "amc-model-cli-"));
const file = (name: string, text: string) => {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
};
const token = file("token", "session");
const exportFile = file("export.json", '{"rows":[1,2,3]}');
let out: string[];
const run = (...argv: string[]) => {
  const observe = new Command().exitOverride();
  registerPredictionCohortCommands(observe);
  return observe.parseAsync(["model", ...argv], { from: "user" });
};
const last = () => out.at(-1)!;

beforeEach(() => {
  out = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  for (const fn of Object.values(m)) fn.mockClear();
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("observe model neighbors and cohorts", () => {
  const neighbors = ["neighbors", exportFile, "--project", "p1", "--session-token-file", token, "--anchor", "x1", "--seed", "7"];

  it("reads the export as the owner and prints the selection with default sizes", async () => {
    await run(...neighbors);
    expect(m.principal).toHaveBeenCalledWith(process.cwd(), token);
    expect(m.embeddingCohort).toHaveBeenCalledWith({ rows: [1, 2, 3] }, { project: "p1", seed: 7, anchor: "x1", neighbors: 10, maxRows: 200 });
    expect(JSON.parse(last())).toEqual({ anchor: "x1", rows: 3 });
    expect(m.embeddingSelectionHtml).not.toHaveBeenCalled();
  });

  it("renders HTML with explicit sizes", async () => {
    await run(...neighbors, "--html", "--neighbors", "4", "--max-rows", "50");
    expect(m.embeddingCohort.mock.calls[0]![1]).toMatchObject({ neighbors: 4, maxRows: 50 });
    expect(m.embeddingSelectionHtml).toHaveBeenCalledWith({ anchor: "x1", rows: 3 });
    expect(last()).toBe("<!doctype html><table></table>");
  });

  it("prints the cohort report", async () => {
    await run("cohorts", exportFile, "--project", "p1", "--session-token-file", token);
    expect(m.predictionCohortReport).toHaveBeenCalledWith({ rows: [1, 2, 3] }, "p1");
    expect(JSON.parse(last())).toEqual({ cohorts: 2 });
  });

  it.each([[["VIEWER"]], [["OWNER", "AGENT"]], [[]]])("refuses principal roles %j before reading the export", async (roles) => {
    m.principal.mockReturnValueOnce({ roles });
    await expect(run("cohorts", join(root, "missing.json"), "--project", "p1", "--session-token-file", token))
      .rejects.toThrow("A tracked human workspace owner is required.");
    expect(m.predictionCohortReport).not.toHaveBeenCalled();
    expect(out).toEqual([]);
  });
});

describe("observe model groups", () => {
  const body = file("groups.json", '{"cohort":"age"}');
  const scoped = ["--project", "p1", "--session-token-file", token];

  it("proposes, requests, files a review and reports", async () => {
    await run("groups", "propose", body, ...scoped);
    expect(m.proposeGroupUse).toHaveBeenCalledWith(process.cwd(), token, "p1", { cohort: "age" });
    expect(JSON.parse(last())).toEqual({ proposalId: "g1" });

    await run("groups", "request", body, ...scoped, "--expires", "2027-01-01T00:00:00Z", "--agent", "a1");
    expect(m.requestGroupUse).toHaveBeenCalledWith(process.cwd(), token, "a1", "p1", { cohort: "age" }, "2027-01-01T00:00:00Z");
    expect(JSON.parse(last())).toEqual({ requestId: "r1" });

    await run("groups", "file-review", body, "--session-token-file", token);
    expect(m.fileGroupUse).toHaveBeenCalledWith(process.cwd(), token, { cohort: "age" });
    expect(JSON.parse(last())).toEqual({ reviewId: "rv1" });

    await run("groups", "report", body, ...scoped);
    expect(m.evaluateGroupOutcomes).toHaveBeenCalledWith(process.cwd(), token, "p1", { cohort: "age" });
    expect(JSON.parse(last())).toEqual({ groups: [] });
  });

  it("refuses a request file that is not JSON", async () => {
    await expect(run("groups", "propose", file("bad.json", "{"), ...scoped)).rejects.toThrow(SyntaxError);
    expect(m.proposeGroupUse).not.toHaveBeenCalled();
  });

  it("propagates a refusal from the audit", async () => {
    m.evaluateGroupOutcomes.mockImplementationOnce(() => { throw new Error("Approved review required."); });
    await expect(run("groups", "report", body, ...scoped)).rejects.toThrow("Approved review required.");
    expect(out).toEqual([]);
  });
});
