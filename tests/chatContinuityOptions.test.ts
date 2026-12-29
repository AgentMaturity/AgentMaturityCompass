import { Command } from "commander";
import { expect, test, vi } from "vitest";
import { CleanupUnconfirmed } from "../src/agent/cleanupUnconfirmed.js";
import { answerDespiteCleanup, reportContinueRefusal, reportEvidenceIntegrityRefusal, resolveContinuityRun, withContinuityChatOptions, withContinuityRunOptions, type ContinuityOptions } from "../src/cli/agentLoopContinuityOptions.js";
import { SessionResumeRefused } from "../src/session/sessionResume.js";
import { historyAuthenticationRefusal } from "../src/session/startRefusal.js";
import { at, ownHome } from "./settings/home.js";

ownHome();
const output = () => ({ log: vi.fn(), error: vi.fn(), fail: vi.fn() });
const context = () => ({ workspace: at.project, agentId: "default", wantsDelegation: false, toolMode: "workspace", namedByPreset: false, checks: undefined });

test("the terminal parses a copy and forwards only the finished turns with their plan and limits", async () => {
  const chat = withContinuityChatOptions(new Command().exitOverride().option("--fork-from <id>").action(() => {}));
  await chat.parseAsync(["--fork-from", "chat", "--as-begun", "--ai", "ollama/mini", "--plan"], { from: "user" });
  expect(chat.opts()).toMatchObject({ asBegun: true, provider: "ollama", model: "mini", plan: true });
  const run = withContinuityRunOptions(new Command().option("--fork-from <id>"));
  run.parse(["--fork-from", "chat", "--fork-finished", "--stop", "max-turns:2", "--plan"], { from: "user" });
  const io = output(), flags = run.opts<ContinuityOptions>();
  expect(flags.forkFinished).toBe(true);
  const result = resolveContinuityRun(io, flags, context());
  expect(result).toMatchObject({ planMode: true, runLimits: { maxTurns: 2 } });
  expect(io.fail).not.toHaveBeenCalled();
  expect(result?.listen({} as Parameters<NonNullable<typeof result>["listen"]>[0])()).toBeUndefined();
});

test("an incomplete copy request or a conflicting plan ends before a run starts", () => {
  const invalid: readonly ContinuityOptions[] = [
    { continue: true, session: "chat" }, { forkWords: true }, { forkFinished: true }, { leaveSteps: true },
    { plan: true, validate: ["test"] }, { stop: ["infinite"] }, { plan: true, goalRounds: "3" },
    { stop: ["timeout-ms:2000"], goalRounds: "2" }, { stop: ["max-turns:2"], workflowPlan: "plan" },
    { stop: ["denials:2"], workflowPlan: "plan" }
  ];
  for (const flags of invalid) {
    const io = output();
    expect(resolveContinuityRun(io, flags, context()), JSON.stringify(flags)).toBeNull();
    expect(io.error).toHaveBeenCalledOnce();
    expect(io.fail).toHaveBeenCalledOnce();
  }
});

test("the terminal reports a configuration change and a failed record check separately", () => {
  const io = output(), changed = new SessionResumeRefused("CONFIGURATION_MISMATCH", "settings changed");
  expect(reportContinueRefusal(io, changed, "chat\u001b")).toBe(true);
  expect(io.error.mock.calls[0]?.[0]).toContain("chat\\u001b");
  expect(reportContinueRefusal(io, changed, undefined)).toBe(false);
  expect(reportEvidenceIntegrityRefusal(io, changed, false)).toBe(false);
  const bad = historyAuthenticationRefusal("session", ["record incomplete"]);
  expect(reportEvidenceIntegrityRefusal(io, bad, true)).toBe(true);
  expect(JSON.parse(String(io.log.mock.calls[0]?.[0]))).toMatchObject({ ok: false, refused: { code: "AMC_EVIDENCE_INTEGRITY" } });
  expect(answerDespiteCleanup(io, changed)).toBeNull();
  expect(answerDespiteCleanup(io, new CleanupUnconfirmed("waiting", "recorded answer"))).toBe("recorded answer");
});
