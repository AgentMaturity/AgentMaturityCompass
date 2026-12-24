import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { EMPTY_TOOL_SEAM, keepToolsClosed } from "../../src/agent/toolSeam.js";
import { stubProviderTransport } from "../../src/agent/stubProvider.js";
import { providerTrialRunner, resolvedTrialRoute } from "../../src/experiments/nativeTrialRunner.js";
import { readAgentRunSummary } from "../../src/agent/runReport.js";
import { recordedExecutionStatus } from "../../src/execution/executionStatus.js";
import { lockVault } from "../../src/vault/vault.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

const LOADED_MS = 120_000;
afterEach(() => vi.unstubAllEnvs());

test("a desktop exercise cannot change its destination, prompt count, model or tool scope", () => {
  const selection = { providerId: "codex", model: "codex-default", maxSteps: 1 };
  expect(resolvedTrialRoute(selection, "codex")).toMatchObject({ model: "codex-default", maxTokens: 1024,
    baseUrl: "https://codex-cli.invalid", credential: null });
  for (const change of [{ providerId: "stub" }, { model: "other" }, { maxTokens: 2 }, { credential: "CUSTOM" }, { baseUrl: "https://other.invalid" }])
    expect(() => resolvedTrialRoute({ ...selection, ...change }, "codex")).toThrow("reviewed Codex connection");
  expect(() => resolvedTrialRoute(selection, true)).toThrow("model included");
  const deviceExercise = { system: "Exercise", prompts: ["one", "two"], codex: true as const };
  const runner = (conversation: string[]) => providerTrialRunner(process.env.HOME!, "default", selection, { conversation, deviceExercise });
  expect(() => runner([])).toThrow("exactly two reviewed prompts");
  expect(() => runner(["changed"])).toThrow("exactly two reviewed prompts");
  expect(() => runner(["two"])).toThrow("reviewed prompts and no tools");
  expect(() => providerTrialRunner(process.env.HOME!, "default", selection, { scriptedApproval: "allow" }))
    .toThrow("scripted stub model");
});

test("an interrupted scripted trial retains the first response and sends no second prompt", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.HOME!, "credentials"));
  const workspace = stubWorkspace();
  try {
    const selection = { providerId: "stub", maxSteps: 1 };
    const script = { conversation: ["Second question"], tools: "none" as const, fixedContext: true, verbatimPrompt: true };
    expect(() => providerTrialRunner(workspace, "default", selection, { ...script, followUp: "third" })).toThrow("tool-free route");
    expect(() => providerTrialRunner(workspace, "default", selection, { stubTransport: stubProviderTransport(), scriptedApproval: "deny" }))
      .toThrow("confined stub");
    const controller = new AbortController();
    const stubTransport = vi.fn(stubProviderTransport());
    let sessionId = "", turns = 0;
    const { runTrial } = providerTrialRunner(workspace, "default", selection, { ...script, stubTransport,
      onSession: id => { sessionId = id; }, assertTurn: () => { if (++turns === 2) controller.abort(); } });
    const input = { view: { caseId: "fruit", prompt: "Count the pears.", context: null, allowedActionClasses: ["READ_ONLY"] },
      config: Buffer.from("Answer briefly."), mode: "supervise" as const, signal: controller.signal,
      stamp: { agentId: "default", caseExecution: { v: 1 as const, casebookId: "book", caseId: "fruit", caseSha256: "a".repeat(64),
        trialId: "trial-one", configDigest: "b".repeat(64) } } };
    expect(await runTrial(input)).toEqual({ ok: false, reason: "trial aborted before its follow-up" });
    expect(stubTransport).toHaveBeenCalledOnce();
    expect(readAgentRunSummary(workspace, sessionId, "idle")).toMatchObject({ turns: 1, requests: 1, toolCalls: 0 });
    expect(recordedExecutionStatus(workspace, sessionId, false).phases).toMatchObject({
      admission: "succeeded", "model-completion": "succeeded", "evidence-verification": "failed" });
    expect(await runTrial(input)).toEqual({ ok: false, reason: "trial aborted before its prompt" });
    expect(stubTransport).toHaveBeenCalledOnce();
    expect(recordedExecutionStatus(workspace, sessionId, null).phases["model-completion"]).toBe("pending");
  } finally {
    lockVault(workspace);
    removeWorkspace(workspace);
  }
}, LOADED_MS);

test("a trial whose evidence or authority fails is never reported as completed", async () => {
  const passphrase = randomUUID();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.HOME!, "credentials"));
  const workspace = stubWorkspace();
  try {
    const stubTransport = vi.fn(stubProviderTransport());
    const trial = (assertTurn: () => void) => providerTrialRunner(workspace, "default", { providerId: "stub", maxSteps: 1 },
      { conversation: ["Second question"], tools: "none", fixedContext: true, verbatimPrompt: true, stubTransport, assertTurn }).runTrial({
        view: { caseId: "fruit", prompt: "Count the pears.", context: null, allowedActionClasses: ["READ_ONLY"] },
        config: Buffer.from("Answer briefly."), mode: "supervise", signal: new AbortController().signal,
        stamp: { agentId: "default", caseExecution: { v: 1, casebookId: "book", caseId: "fruit", caseSha256: "a".repeat(64),
          trialId: "trial-one", configDigest: "b".repeat(64) } } });
    expect(await trial(() => { throw new Error("Permission withdrawn"); })).toEqual({ ok: false, reason: "trial crashed: Permission withdrawn" });
    // Locking the vault takes the signing key away, so nothing after it can be recorded.
    const unsealed = await trial(() => { lockVault(workspace); vi.stubEnv("AMC_VAULT_PASSPHRASE", ""); });
    expect(unsealed).toMatchObject({ ok: false, reason: expect.stringMatching(/^trial session did not seal: /) });
    expect(stubTransport).not.toHaveBeenCalled();
  } finally {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
    lockVault(workspace);
    removeWorkspace(workspace);
  }
}, LOADED_MS);

test("a chat cannot reopen withheld tools, and an invented tool gets an explicit error result", async () => {
  const request = { sessionId: "one", callId: "call", rawArguments: "{}", toolName: "write", parentToken: null,
    dispatch: "native" as const, signal: new AbortController().signal, turn: 1, step: 1 };
  expect(EMPTY_TOOL_SEAM.schemas()).toBeNull();
  expect(EMPTY_TOOL_SEAM.executionMode(request)).toBe("parallel");
  expect(await EMPTY_TOOL_SEAM.execute(request)).toMatchObject({ outcome: "ERROR", content: expect.stringContaining('"write" cannot be executed'),
    denied: false, timedOut: false, exitCode: null });
  const tools = { ...EMPTY_TOOL_SEAM, schemas: () => [{ name: "write", description: "Write a file", parameters: {} }] };
  expect(() => keepToolsClosed(tools, ["write"])).toThrow("cannot close");
  expect(() => keepToolsClosed(tools, ["read"])).not.toThrow();
  expect(() => keepToolsClosed(tools, ["amc:web-only"])).toThrow("read the web");
  expect(() => keepToolsClosed(EMPTY_TOOL_SEAM, ["amc:web-only"])).not.toThrow();
  const withhold = vi.fn();
  keepToolsClosed({ ...tools, withhold }, []);
  keepToolsClosed({ ...tools, withhold }, ["write"]);
  expect(withhold).toHaveBeenCalledExactlyOnceWith(["write"]);
});
