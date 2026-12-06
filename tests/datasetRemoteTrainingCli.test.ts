import { Command } from "commander";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc dataset remote …` and `amc dataset training …` in process: the JSON each verb reads and passes on, the output,
 * the bounded read refusal, and the export file the training command writes once and never overwrites.
 * The remote case and training selection modules are tested in reviewedDatasetCasebook.test.ts.
 */
const remote = vi.hoisted(() => ({
  registerRemoteCaseEndpoint: vi.fn(async (..._args: unknown[]) => ({ endpointId: "ep-1" })),
  previewRemoteCase: vi.fn((..._args: unknown[]) => ({ digest: "d1" })),
  remoteCaseStatus: vi.fn((..._args: unknown[]) => ({ state: "done" })),
  runRemoteCase: vi.fn(async (..._args: unknown[]) => ({ state: "submitted" })),
}));
const training = vi.hoisted(() => ({
  previewTrainingSelection: vi.fn((..._args: unknown[]) => ({ digest: "t1", examples: 2 })),
  prepareTrainingSelection: vi.fn(async (..._args: unknown[]) => ({ payload: { examples: [{ id: 1 }, { id: 2 }] }, sha256: "s" })),
}));
vi.mock("../src/eval/remoteReviewedCase.js", () => remote);
vi.mock("../src/eval/trainingSelection.js", () => training);

const { registerRemoteReviewedCaseCli } = await import("../src/eval/remoteReviewedCaseCli.js");
const { registerTrainingSelectionCli } = await import("../src/eval/trainingSelectionCli.js");

const root = mkdtempSync(join(tmpdir(), "amc-dataset-cli-"));
const file = (name: string, text: string) => {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
};
const token = file("token", "session");
let out: string[];
const run = (...argv: string[]) => {
  const dataset = new Command().exitOverride();
  registerRemoteReviewedCaseCli(dataset);
  registerTrainingSelectionCli(dataset);
  return dataset.parseAsync(argv, { from: "user" });
};
const last = () => JSON.parse(out.at(-1)!);

beforeEach(() => {
  out = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  for (const fn of [...Object.values(remote), ...Object.values(training)]) fn.mockClear();
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("dataset remote", () => {
  const request = file("request.json", JSON.stringify({ case: "c1", endpoint: "ep-1" }));

  it("registers an endpoint profile read from the file", async () => {
    await run("remote", "register", file("profile.json", '{"name":"lab"}'), "--session-token-file", token);
    expect(remote.registerRemoteCaseEndpoint).toHaveBeenCalledWith(process.cwd(), token, { name: "lab" });
    expect(last()).toEqual({ endpointId: "ep-1" });
  });

  it("previews, reports status and runs with the confirmed digest", async () => {
    await run("remote", "preview", request, "--session-token-file", token);
    expect(remote.previewRemoteCase).toHaveBeenCalledWith(process.cwd(), token, { case: "c1", endpoint: "ep-1" });
    expect(last()).toEqual({ digest: "d1" });

    await run("remote", "status", request, "--session-token-file", token);
    expect(remote.remoteCaseStatus).toHaveBeenLastCalledWith(process.cwd(), token, { case: "c1", endpoint: "ep-1" }, undefined);
    await run("remote", "status", request, "--session-token-file", token, "--show-provider-id");
    expect(remote.remoteCaseStatus).toHaveBeenLastCalledWith(process.cwd(), token, { case: "c1", endpoint: "ep-1" }, true);
    expect(last()).toEqual({ state: "done" });

    await run("remote", "run", request, "--session-token-file", token, "--confirm", "d1");
    expect(remote.runRemoteCase).toHaveBeenCalledWith(process.cwd(), token, { case: "c1", endpoint: "ep-1" }, "d1");
    expect(last()).toEqual({ state: "submitted" });
  });

  it("refuses a request file over 16 KiB before reaching the endpoint", async () => {
    const big = file("big.json", JSON.stringify({ pad: "x".repeat(17_000) }));
    await expect(run("remote", "preview", big, "--session-token-file", token)).rejects.toThrow();
    expect(remote.previewRemoteCase).not.toHaveBeenCalled();
  });

  it("refuses a run without a confirmation digest", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("remote", "run", request, "--session-token-file", token)).rejects.toThrow(/--confirm/);
    expect(remote.runRemoteCase).not.toHaveBeenCalled();
  });
});

describe("dataset training", () => {
  const scope = ["--project", "p1", "--agent", "a1", "--experiment", "e1", "--policy", "pol.json", "--rights-file", "rights.json", "--session-token-file", token];
  const expected = { workspace: process.cwd(), project: "p1", agent: "a1", experiment: "e1", policy: "pol.json", rightsFile: "rights.json", token };

  it("previews the consent-scoped selection", async () => {
    await run("training", "preview", ...scope);
    expect(training.previewTrainingSelection).toHaveBeenCalledWith(expected);
    expect(last()).toEqual({ digest: "t1", examples: 2 });
  });

  it("exports to a new private file and reports the example count", async () => {
    const outFile = join(root, "export.json");
    await run("training", "export", ...scope, "--confirm", "t1", "--out", outFile);
    expect(training.prepareTrainingSelection).toHaveBeenCalledWith(expected, "t1");
    expect(last()).toEqual({ out: outFile, digest: "t1", examples: 2 });
    expect(JSON.parse(readFileSync(outFile, "utf8"))).toEqual({ payload: { examples: [{ id: 1 }, { id: 2 }] }, sha256: "s" });
    expect(statSync(outFile).mode & 0o777).toBe(0o600);
  });

  it("refuses to overwrite an existing export file", async () => {
    const outFile = file("existing.json", "keep");
    await expect(run("training", "export", ...scope, "--confirm", "t1", "--out", outFile)).rejects.toThrow(/EEXIST/);
    expect(readFileSync(outFile, "utf8")).toBe("keep");
    expect(out).toEqual([]);
  });

  it("writes nothing when the selection is refused", async () => {
    training.prepareTrainingSelection.mockRejectedValueOnce(new Error("The confirmed digest does not match."));
    const outFile = join(root, "never.json");
    await expect(run("training", "export", ...scope, "--confirm", "bad", "--out", outFile)).rejects.toThrow("The confirmed digest does not match.");
    expect(existsSync(outFile)).toBe(false);
  });
});
