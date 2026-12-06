/**
 * In-process checks of the `amc prompt pack stage` wrappers. The signed stage store (covered by promptStages.test.ts)
 * and the loopback model preview are replaced, so no provider is contacted.
 */
import { Command } from "commander";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stages = vi.hoisted(() => ({
  requestPromptStageReview: vi.fn(async () => ({ review: "requested" })),
  filePromptStageReview: vi.fn(async () => ({ review: "filed" })),
  applyPromptStage: vi.fn(async () => ({ applied: true })),
  pinPromptStage: vi.fn(() => ({ pinned: true })),
  preparePromptStage: vi.fn(() => ({ prepared: true })),
  promptStageHistory: vi.fn(() => [{ event: "e1" }]),
  previewPromptStage: vi.fn(),
}));
vi.mock("../../src/prompt/promptStages.js", () => ({
  requestPromptStageReview: stages.requestPromptStageReview, filePromptStageReview: stages.filePromptStageReview,
  applyPromptStage: stages.applyPromptStage, pinPromptStage: stages.pinPromptStage,
  preparePromptStage: stages.preparePromptStage, promptStageHistory: stages.promptStageHistory,
}));
vi.mock("../../src/prompt/promptStagePreview.js", () => ({ previewPromptStage: stages.previewPromptStage }));
import { registerPromptStageCommands } from "../../src/prompt/promptStageCommands.js";

const cwd = process.cwd();
let workspace = "";
let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-stage-cli-")));
  process.chdir(workspace);
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.chdir(cwd);
  process.exitCode = undefined;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});
const run = (...args: string[]) => {
  const root = new Command().exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerPromptStageCommands(root);
  return root.parseAsync(["node", "amc", "stage", ...args]);
};
const printed = () => JSON.parse(String(logs.mock.calls.at(-1)?.[0]));
const base = ["--agent", "a1", "--stage", "canary", "--session", "tok"];

describe("stage prepare, apply, history and pin", () => {
  it("maps --expect empty to a null expected head and passes snapshot and rollback", async () => {
    await run("prepare", ...base, "--expect", "empty", "--snapshot", "snap.json");
    expect(stages.preparePromptStage).toHaveBeenCalledWith(workspace, "tok",
      { agent: "a1", stage: "canary", expected: null, candidate: "snap.json", rollbackTo: undefined });
    expect(printed()).toEqual({ prepared: true });
    await run("apply", ...base, "--expect", "e1", "--rollback-to", "e0");
    expect(stages.applyPromptStage).toHaveBeenCalledWith(workspace, "tok",
      { agent: "a1", stage: "canary", expected: "e1", candidate: undefined, rollbackTo: "e0" });
    expect(printed()).toEqual({ applied: true });
    await run("history", ...base);
    expect(stages.promptStageHistory).toHaveBeenCalledWith(workspace, "tok", "a1", "canary");
    expect(printed()).toEqual([{ event: "e1" }]);
    await run("pin", ...base);
    expect(stages.pinPromptStage).toHaveBeenCalledWith(workspace, "tok", "a1", "canary");
    await expect(run("apply", ...base)).rejects.toThrow(/--expect/);
    expect(stages.applyPromptStage).toHaveBeenCalledTimes(1);
  });
});

describe("stage review", () => {
  const review = [...base, "--requester", "u1", "--decision", "approved", "--reason", "ok"];
  it("requests a review with the expected head or an empty stage", async () => {
    await run("request-review", ...review, "--expect", "empty", "--snapshot", "s.json");
    expect(stages.requestPromptStageReview).toHaveBeenLastCalledWith(workspace, "tok",
      { agent: "a1", stage: "canary", expected: null, candidate: "s.json", rollbackTo: undefined }, "u1", "approved", "ok");
    await run("request-review", ...review, "--expect", "e1", "--rollback-to", "e0");
    expect(stages.requestPromptStageReview).toHaveBeenLastCalledWith(workspace, "tok",
      { agent: "a1", stage: "canary", expected: "e1", candidate: undefined, rollbackTo: "e0" }, "u1", "approved", "ok");
    expect(printed()).toEqual({ review: "requested" });
  });

  it("files a review record read as strict UTF-8 JSON and refuses a link or bad bytes", async () => {
    const record = join(workspace, "record.json");
    writeFileSync(record, JSON.stringify({ decision: "approved" }));
    await run("file-review", "--session", "tok", "--record", record);
    expect(stages.filePromptStageReview).toHaveBeenCalledWith(workspace, "tok", { decision: "approved" });
    expect(printed()).toEqual({ review: "filed" });
    const linked = join(workspace, "linked.json");
    symlinkSync(record, linked);
    await expect(run("file-review", "--session", "tok", "--record", linked)).rejects.toThrow();
    writeFileSync(record, Buffer.from([0x7b, 0xff, 0x7d]));
    await expect(run("file-review", "--session", "tok", "--record", record)).rejects.toThrow(TypeError);
    expect(stages.filePromptStageReview).toHaveBeenCalledTimes(1);
  });
});

describe("stage preview", () => {
  const preview = (prompt: string, ...extra: string[]) => {
    const file = join(workspace, "prompt.txt");
    writeFileSync(file, prompt);
    return run("preview", "--agent", "a1", "--stage", "canary", "--expect", "e1", "--session", "tok", "--model", "llama3",
      "--prompt-file", file, "--max-tokens", "16", ...extra);
  };

  it("streams frames, prints the report and leaves the exit code alone when completed", async () => {
    stages.previewPromptStage.mockImplementation(async (_ws, _s, _a, _st, _req, _signal, frame: (f: unknown) => void) => {
      frame({ text: "hi" });
      return { state: "completed" };
    });
    await preview("hello");
    expect(stages.previewPromptStage).toHaveBeenCalledWith(workspace, "tok", "a1", "canary",
      { event: "e1", prompt: "hello", model: "llama3", maxTokens: 16, port: 11434, timeoutMs: 30000 }, expect.any(AbortSignal), expect.any(Function));
    expect(logs.mock.calls.map((c: unknown[]) => c[0])).toEqual(['{"text":"hi"}', '{"state":"completed"}']);
    expect(process.exitCode).toBeUndefined();
    expect(process.listenerCount("SIGINT")).toBe(0);
  });

  it("sets exit code 130 for a stopped run and 1 for a failed run", async () => {
    stages.previewPromptStage.mockResolvedValueOnce({ state: "stopped" });
    await preview("hello", "--port", "4401", "--timeout-ms", "50");
    expect(stages.previewPromptStage).toHaveBeenLastCalledWith(workspace, "tok", "a1", "canary",
      expect.objectContaining({ port: 4401, timeoutMs: 50 }), expect.any(AbortSignal), expect.any(Function));
    expect(process.exitCode).toBe(130);
    stages.previewPromptStage.mockResolvedValueOnce({ state: "failed" });
    await preview("hello");
    expect(process.exitCode).toBe(1);
  });

  it("refuses a prompt file that is not UTF-8 before contacting the model", async () => {
    const file = join(workspace, "bad.txt");
    writeFileSync(file, Buffer.from([0xc3, 0x28]));
    await expect(run("preview", "--agent", "a1", "--stage", "canary", "--expect", "e1", "--session", "tok", "--model", "m",
      "--prompt-file", file, "--max-tokens", "1")).rejects.toThrow(TypeError);
    expect(stages.previewPromptStage).not.toHaveBeenCalled();
  });
});
