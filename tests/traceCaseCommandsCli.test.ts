import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc trace case …` in process: what each verb passes to the review module, the label each decision becomes, and the
 * refusals the command itself raises before any review state is read (the review module is tested on its own).
 */
const review = vi.hoisted(() => ({
  createTraceCase: vi.fn(async (..._args: unknown[]) => ({ id: "case-1" })),
  changeTraceCase: vi.fn(async (..._args: unknown[]) => ({ sequence: 2 })),
  enrollTraceCaseHistory: vi.fn(async (..._args: unknown[]) => ({ enrolled: true })),
  publishTraceCase: vi.fn(async (..._args: unknown[]) => ({ published: true })),
  showTraceCase: vi.fn((..._args: unknown[]) => ({ id: "case-1", state: "open" })),
  traceCaseInbox: vi.fn((..._args: unknown[]) => ({ items: [] })),
}));
vi.mock("../src/casebooks/traceCaseReview.js", () => review);

const { registerTraceCaseCommands } = await import("../src/casebooks/traceCaseCommands.js");

const root = mkdtempSync(join(tmpdir(), "amc-trace-case-cli-"));
const file = (name: string, text: string | Buffer) => {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
};
const token = file("token", "session");
const sha = "a".repeat(64);
let out: string[];

function program() {
  const trace = new Command().exitOverride();
  registerTraceCaseCommands(trace);
  return trace;
}
const run = (...argv: string[]) => program().parseAsync(["case", ...argv], { from: "user" });
const last = () => JSON.parse(out.at(-1)!);
const labelArgs = (decision: string, ...extra: string[]) => [
  "label", "case-1", "--session-token-file", token, "--sequence", "4", "--rubric", sha, "--decision", decision, ...extra,
];

beforeEach(() => {
  out = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  for (const fn of Object.values(review)) fn.mockClear();
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("trace case draft", () => {
  const draft = (reviewers: string, ...extra: string[]) => run(
    "draft", "--session-token-file", token, "--agent", "agent-1", "--project", "proj-1", "--lease", "lease-1",
    "--event", "ev-1", "--dataset", "ds", "--head", sha, "--prompt-file", file("prompt.txt", "What is 2+2?"),
    "--reviewers", reviewers, ...extra,
  );

  it("passes the source span, prompt text and both reviewers, without a rubric by default", async () => {
    await draft(" alice , bob ");
    expect(last()).toEqual({ id: "case-1" });
    const [workspace, tokenFile, input] = review.createTraceCase.mock.calls[0]!;
    expect(workspace).toBe(process.cwd());
    expect(tokenFile).toBe(token);
    expect(input).toEqual({
      source: { agentId: "agent-1", projectId: "proj-1", leaseId: "lease-1", eventId: "ev-1" },
      dataset: "ds", expectedHead: sha, prompt: "What is 2+2?", reviewers: ["alice", "bob"],
    });
  });

  it("parses a versioned rubric file when one is given", async () => {
    const definition = { version: 1, subject: "span", instruction: "Rate it", type: "categorical", categories: ["safe", "unsafe"], direction: "nominal" };
    await draft("alice,bob", "--rubric-file", file("rubric-ok.json", JSON.stringify(definition)));
    expect((review.createTraceCase.mock.calls[0]![2] as { rubricDefinition: unknown }).rubricDefinition).toEqual(definition);
  });

  it("refuses a rubric file that is not JSON", async () => {
    const rubric = file("rubric.json", "not json");
    await expect(draft("alice,bob", "--rubric-file", rubric)).rejects.toThrow(SyntaxError);
    expect(review.createTraceCase).not.toHaveBeenCalled();
  });

  it.each(["alice", "alice,bob,carol", "alice,"])("refuses reviewers %j: exactly two are required", async (reviewers) => {
    await expect(draft(reviewers)).rejects.toThrow("Assign exactly two human reviewers.");
    expect(review.createTraceCase).not.toHaveBeenCalled();
  });

  it("refuses a prompt that is not valid UTF-8", async () => {
    const bad = file("bad.txt", Buffer.from([0xff, 0xfe, 0x41]));
    await expect(run(
      "draft", "--session-token-file", token, "--agent", "a", "--project", "p", "--lease", "l", "--event", "e",
      "--dataset", "d", "--head", sha, "--prompt-file", bad, "--reviewers", "a,b",
    )).rejects.toThrow();
    expect(review.createTraceCase).not.toHaveBeenCalled();
  });
});

describe("trace case label and adjudicate", () => {
  it("turns a reference file into an exact reference label", async () => {
    await run(...labelArgs("reference", "--reference-file", file("ref.txt", "  four \n")));
    expect(review.changeTraceCase).toHaveBeenCalledWith(process.cwd(), token, "case-1", 4, sha, {
      action: "label", label: { kind: "reference", value: "  four \n" },
    });
    expect(last()).toEqual({ sequence: 2 });
  });

  it("reads a numeric answer as a finite JSON number", async () => {
    await run(...labelArgs("numeric", "--reference-file", file("num.json", "4.5")));
    expect(review.changeTraceCase.mock.calls[0]![5]).toEqual({ action: "label", label: { kind: "numeric", value: 4.5 } });
  });

  it.each(['"4"', "null", "1e999"])("refuses numeric answer %s", async (text) => {
    await expect(run(...labelArgs("numeric", "--reference-file", file("num-bad.json", text))))
      .rejects.toThrow("The numeric answer must be a finite JSON number.");
    expect(review.changeTraceCase).not.toHaveBeenCalled();
  });

  it("trims a category answer", async () => {
    await run(...labelArgs("category", "--reference-file", file("cat.txt", " safe \n")));
    expect(review.changeTraceCase.mock.calls[0]![5]).toEqual({ action: "label", label: { kind: "category", value: "safe" } });
  });

  it.each(["reject", "abstain"])("accepts %s without a file", async (decision) => {
    await run(...labelArgs(decision));
    expect(review.changeTraceCase.mock.calls[0]![5]).toEqual({ action: "label", label: { kind: decision } });
  });

  it.each([
    ["reference", []],
    ["numeric", []],
    ["category", []],
    ["reject", ["--reference-file", "x"]],
    ["abstain", ["--reference-file", "x"]],
    ["guess", []],
  ] as const)("refuses decision %s with the wrong answer file", async (decision, extra) => {
    await expect(run(...labelArgs(decision, ...extra)))
      .rejects.toThrow("Provide an answer file for a reference, or choose reject or abstain without a file.");
    expect(review.changeTraceCase).not.toHaveBeenCalled();
  });

  it("adjudicates with a label and a reason", async () => {
    await run("adjudicate", "case-1", "--session-token-file", token, "--sequence", "7", "--rubric", sha,
      "--decision", "reject", "--reason", "reviewers disagree");
    expect(review.changeTraceCase).toHaveBeenCalledWith(process.cwd(), token, "case-1", 7, sha, {
      action: "adjudicate", label: { kind: "reject" }, reason: "reviewers disagree",
    });
  });
});

describe("trace case queue verbs", () => {
  it("recuses and reassigns at the read revision", async () => {
    await run("recuse", "case-1", "--session-token-file", token, "--sequence", "1", "--rubric", sha, "--reason", "conflict");
    expect(review.changeTraceCase).toHaveBeenLastCalledWith(process.cwd(), token, "case-1", 1, sha, { action: "recuse", reason: "conflict" });
    await run("reassign", "case-1", "--session-token-file", token, "--sequence", "2", "--rubric", sha,
      "--from", "alice", "--to", "carol", "--reason", "leave");
    expect(review.changeTraceCase).toHaveBeenLastCalledWith(process.cwd(), token, "case-1", 2, sha, {
      action: "reassign", from: "alice", to: "carol", reason: "leave",
    });
  });

  it("enrolls history, pages the inbox, shows and publishes", async () => {
    await run("enroll-history", "case-9", "--session-token-file", token, "--sequence", "0", "--review-digest", sha);
    expect(review.enrollTraceCaseHistory).toHaveBeenCalledWith(process.cwd(), token, "case-9", 0, sha);
    expect(last()).toEqual({ enrolled: true });

    await run("inbox", "--session-token-file", token, "--after", "case-3", "--limit", "25");
    expect(review.traceCaseInbox).toHaveBeenCalledWith(process.cwd(), token, "case-3", 25);
    expect(last()).toEqual({ items: [] });

    await run("show", "case-1", "--session-token-file", token);
    expect(review.showTraceCase).toHaveBeenCalledWith(process.cwd(), token, "case-1");
    expect(last()).toEqual({ id: "case-1", state: "open" });

    await run("publish", "case-1", "--session-token-file", token);
    expect(review.publishTraceCase).toHaveBeenCalledWith(process.cwd(), token, "case-1");
    expect(last()).toEqual({ published: true });
  });

  it("refuses a verb without the tracked session", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(run("show", "case-1")).rejects.toThrow(/session-token-file/);
    expect(review.showTraceCase).not.toHaveBeenCalled();
  });
});
