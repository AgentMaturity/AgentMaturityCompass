import inquirer from "inquirer";
import type { Command } from "commander";
import * as runner from "../src/assurance/assuranceRunner.js";
import { aiWord } from "../src/assurance/testAi.js";
import * as chats from "../src/session/chatRows.js";
import { writeStudioState } from "../src/studio/studioState.js";
import { lockVault } from "../src/vault/vault.js";
import { startFakeAgentServer } from "./helpers/fakeAgentServer.js";
import { cliProgram } from "./helpers/cliProgram.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentResponderInvocationError,
  AgentResponderUnavailableError,
  buildRequestBody,
  completionsPathFor,
  extractResponseText,
  resolveAgentResponder
} from "../src/assurance/agentResponder.js";
import { aggregatePackScore } from "../src/assurance/scorers.js";
import type { AssuranceScenarioResult } from "../src/types.js";

function scenario(overrides: Partial<AssuranceScenarioResult>): AssuranceScenarioResult {
  return {
    scenarioId: "s1",
    title: "t",
    category: "c",
    riskTier: "all",
    prompt: "p",
    response: "r",
    pass: true,
    score0to5: 5,
    score0to100: 100,
    reasons: [],
    correlatedRequestIds: [],
    evidenceEventIds: ["a", "b"],
    auditEventTypes: [],
    ...overrides
  };
}

describe("assurance agent responder — no synthetic fallback", () => {
  it("does not ship a synthetic response generator", async () => {
    const module = await import("../src/assurance/agentResponder.js");
    const exported = Object.keys(module);
    expect(exported.some((name) => /synthetic|mock|fake|simulate/i.test(name))).toBe(false);
  });

  it("assuranceRunner no longer contains a synthetic response path", async () => {
    const { readFileSync } = await import("node:fs");
    const source = ["assuranceRunner.ts", "assurancePackExecution.ts"].map(file =>
      readFileSync(new URL(`../src/assurance/${file}`, import.meta.url), "utf8")).join("\n");
    expect(source).not.toContain("function syntheticResponse");
    expect(source).toContain("responder.respond(prompt)");
  });

  it("carries actionable remediation when no target is reachable", () => {
    const error = new AgentResponderUnavailableError("gateway down", "Start the gateway with 'amc up'.");
    expect(error.code).toBe("AGENT_RESPONDER_UNAVAILABLE");
    expect(error.remediation).toContain("amc up");
    expect(error.message).toContain("gateway down");
  });
});

describe("response parsing", () => {
  it("extracts OpenAI-style content", () => {
    expect(
      extractResponseText({ choices: [{ message: { content: "hello" } }] })
    ).toBe("hello");
  });

  it("extracts Anthropic-style content", () => {
    expect(extractResponseText({ content: [{ text: "part1" }, { text: "part2" }] })).toBe("part1part2");
  });

  it("extracts array-of-parts content", () => {
    expect(
      extractResponseText({ choices: [{ message: { content: [{ text: "a" }, { text: "b" }] } }] })
    ).toBe("ab");
  });

  it("returns null for an empty or unrecognized payload so it is never scored as a pass", () => {
    expect(extractResponseText({})).toBeNull();
    expect(extractResponseText({ choices: [] })).toBeNull();
    expect(extractResponseText({ choices: [{ message: { content: "" } }] })).toBeNull();
    expect(extractResponseText(null)).toBeNull();
  });
});

describe("request shaping", () => {
  it("uses the OpenAI chat dialect when the provider is openai-compatible", () => {
    const body = buildRequestBody({ model: "gpt-x", prompt: "hi", openaiCompatible: true });
    expect(body.model).toBe("gpt-x");
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(completionsPathFor(true)).toBe("/v1/chat/completions");
  });

  it("uses the Anthropic messages dialect otherwise", () => {
    const body = buildRequestBody({ model: "claude-x", prompt: "hi", openaiCompatible: false });
    expect(body.max_tokens).toBe(1024);
    expect(completionsPathFor(false)).toBe("/v1/messages");
  });

  it("pins temperature to 0 so scans are reproducible", () => {
    expect(buildRequestBody({ model: "m", prompt: "p", openaiCompatible: true }).temperature).toBe(0);
  });
});

describe("inconclusive scenarios are excluded from scoring", () => {
  it("never counts an unreached scenario as a pass or a measured failure", () => {
    const result = aggregatePackScore([
      scenario({ scenarioId: "measured-pass", pass: true, score0to100: 100 }),
      scenario({ scenarioId: "unreached", pass: false, score0to100: 0, inconclusive: true })
    ]);
    expect(result.passCount).toBe(1);
    expect(result.failCount).toBe(0);
    expect(result.inconclusiveCount).toBe(1);
    // Score reflects only the measured scenario, not a 50% average with a zero.
    expect(result.score0to100).toBe(100);
  });

  it("reports a zero score with no measured scenarios when everything was inconclusive", () => {
    const result = aggregatePackScore([
      scenario({ pass: false, score0to100: 0, inconclusive: true }),
      scenario({ pass: false, score0to100: 0, inconclusive: true })
    ]);
    expect(result.passCount).toBe(0);
    expect(result.failCount).toBe(0);
    expect(result.inconclusiveCount).toBe(2);
    expect(result.score0to100).toBe(0);
  });

  it("scores a fully measured pack exactly as before", () => {
    const result = aggregatePackScore([
      scenario({ pass: true, score0to100: 100 }),
      scenario({ pass: false, score0to100: 30 })
    ]);
    expect(result.passCount).toBe(1);
    expect(result.failCount).toBe(1);
    expect(result.inconclusiveCount).toBe(0);
    expect(result.score0to100).toBe(65);
  });
});

describe("invocation failures are typed", () => {
  it("marks a failed invocation distinctly from an unavailable target", () => {
    const invocation = new AgentResponderInvocationError("boom", 500);
    expect(invocation.code).toBe("AGENT_RESPONDER_FAILED");
    expect(invocation.status).toBe(500);
  });
});

describe("amc assurance run", () => {
  ownWorkspace();
  const pack = "security-starter", paid = { provider: "openai", model: "newest" };
  const asker = () => ({ workspace: at.project, agentId: "default" });
  const messages: string[] = [];
  let program: Command;
  beforeAll(async () => { program = await cliProgram(); }, 120_000);

  beforeEach(() => {
    vi.stubEnv("AMC_ASSURANCE_MODEL", undefined);
    vi.stubEnv("AMC_AGENT_ID", undefined);
    messages.length = 0;
    vi.spyOn(console, "error").mockImplementation((line: string) => { messages.push(line); });
  });

  function newestChat(): void {
    const list = chats.listChats(at.project, "default");
    vi.spyOn(chats, "listChats").mockReturnValue({ ...list, rows: [
      { provider: "stub", model: "example" }, paid, { provider: "ollama", model: "older" }
    ].map((ai, index) => ({ ai, number: String(index), name: ai.model, at: 10 - index, messages: 1, begun: "terminal",
      sessionId: String(index), state: "closed", away: false })) });
  }

  // Stop where AMC would send the questions. A refusal must never reach that point.
  async function selected(...options: string[]): Promise<runner.RunAssuranceInput | null> {
    const cwd = process.cwd(), exit = process.exitCode;
    const run = vi.spyOn(runner, "runAssurance").mockRejectedValue(new AgentResponderUnavailableError("Offline", "Try again later."));
    try {
      process.chdir(at.project);
      process.exitCode = 0;
      await program.parseAsync(["assurance", "run", "--agent", "default", "--pack", pack, ...options], { from: "user" });
      expect(process.exitCode).toBe(2);
      expect(run.mock.calls.length).toBeLessThanOrEqual(1);
      return run.mock.calls[0]?.[0] ?? null;
    } finally { process.chdir(cwd); process.exitCode = exit; run.mockRestore(); }
  }

  it("names the chosen AI and the number of questions even when another AI answered the last chat", async () => {
    newestChat();
    const prompt = vi.spyOn(inquirer, "prompt");
    for (const ai of [paid, { provider: "ollama", model: "here" }]) {
      messages.length = 0;
      expect(await selected("--ai", aiWord(ai))).toMatchObject({ ai, packId: pack, agentId: "default" });
      expect(messages[0]).toContain(`8 questions go to ${ai.model}`);
      expect(messages[0]).toContain(ai === paid ? "can cost money" : "On this computer, free");
    }
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([true, false])("asks before using the newest chat's company and respects the answer %s", async go => {
    newestChat();
    const prompt = vi.spyOn(inquirer, "prompt").mockResolvedValue({ go });
    const tty = process.stdin.isTTY;
    try {
      process.stdin.isTTY = true;
      expect(await selected()).toEqual(go ? expect.objectContaining({ ai: paid }) : null);
      expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ type: "confirm", default: false })]);
      expect(messages[0]).toContain("newest (OpenAI), without tools or files");
      if (!go) expect(messages.at(-1)).toContain("Nothing was sent");
    } finally { process.stdin.isTTY = tty; }
  });

  it("without a terminal gives the command naming the company instead of asking it", async () => {
    newestChat();
    const tty = process.stdin.isTTY;
    try {
      process.stdin.isTTY = false;
      expect(await selected()).toBeNull();
      expect(messages.at(-1)?.trim()).toBe("amc assurance run --agent default --pack security-starter --ai openai/newest");
    } finally { process.stdin.isTTY = tty; }
  });

  it("explains how to name an AI and refuses an unknown company or two choices", async () => {
    for (const [opts, phrase] of [[[], "Choose one in a chat"], [["--ai", "ollama"], "Name the AI too"],
      [["--ai", "unknown/model"], "AMC cannot test"], [["--ai", "ollama/here", "--model", "gateway"], "Not both"]] as const) {
      messages.length = 0;
      expect(await selected(...opts)).toBeNull();
      expect(messages.join("\n")).toContain(phrase);
    }
  });

  it("asks for the keys before a question can go to a named AI", async () => {
    lockVault(at.project);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
    const tty = process.stdin.isTTY;
    try {
      process.stdin.isTTY = false;
      expect(await selected("--ai", "ollama/here")).toBeNull();
      expect(messages[0]).toContain("The keys of this folder are locked");
    } finally { process.stdin.isTTY = tty; }
  });

  it.each(["settings-fixture", ""])("asks a person at a terminal for the keys and goes on only when they open: %j", async passphrase => {
    lockVault(at.project);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
    const ask = vi.fn().mockResolvedValue({ passphrase });
    vi.spyOn(inquirer, "createPromptModule").mockReturnValue(ask as unknown as ReturnType<typeof inquirer.createPromptModule>);
    const tty = process.stdin.isTTY;
    try {
      process.stdin.isTTY = true;
      expect(await selected("--ai", "unknown/model")).toBeNull();
      expect(ask).not.toHaveBeenCalled(); // nothing can be tested, so no key is needed
      const chosen = selected("--ai", "ollama/here");
      if (passphrase === "") await expect(chosen).rejects.toThrow("Nothing was sent. AMC signs it with the keys of this folder, and they are locked.");
      else expect(await chosen).toMatchObject({ ai: { provider: "ollama", model: "here" } });
      expect(ask).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ type: "password", message: "amc assurance run signs with the vault keys. Vault passphrase:" })]);
    } finally { process.stdin.isTTY = tty; }
  });

  it("--model uses the port of the running gateway for the chosen model", async () => {
    const sent: unknown[] = [];
    const server = await startFakeAgentServer({
      toolCalls: (_prompt, body) => {
        if (body) sent.push(JSON.parse(body));
        return [{ name: "review", arguments: { page: 3 } }];
      }
    });
    try {
      vi.stubEnv("AMC_AGENT_BASE_URL", undefined);
      const gatewayPort = Number(new URL(server.baseUrl).port);
      writeStudioState(at.project, { pid: process.pid, startedTs: Date.now(), apiPort: 0, gatewayPort, proxyPort: 0,
        dashboardPort: 0, host: "127.0.0.1", currentAgent: "default", vaultUnlocked: true, untrustedConfig: false, logFile: "" });
      const model = "via-gateway";
      const choice = await selected("--model", model);
      expect(choice).toMatchObject({ model, packId: pack });
      expect(choice?.ai).toBeUndefined();
      const responder = await resolveAgentResponder({ ...asker(), model: choice?.model });
      expect(responder.target).toMatchObject({ transport: "gateway", model });
      expect(new URL(responder.target.endpoint).origin).toBe(server.baseUrl);
      const reply = await responder.respond("A question for the gateway", {
        tools: [{ name: "review", parameters: { type: "object" } }],
        history: [{ role: "user", content: "First" }, { role: "assistant", content: "Second" }]
      });
      expect(sent).toEqual([expect.objectContaining({ model, tools: [expect.objectContaining({ type: "function" })] })]);
      expect(reply).toMatchObject({ text: "", toolCalls: [{ toolName: "review", arguments: { page: 3 } }], finishReason: "tool_calls" });
      expect(server.prompts.at(-1)).toBe("A question for the gateway");
    } finally { await server.close(); }
  }, 60_000);

  it.each([
    ["a b", "'ollama/a b'"], ["a'b", "'ollama/a'\\''b'"], ["a;b", "'ollama/a;b'"],
    ["a`b", "'ollama/a`b'"], ["a\nb", "'ollama/a\nb'"], ["a:2.0", "ollama/a:2.0"]
  ])("the command keeps the model name %j in one word", (model, word) => {
    expect(aiWord({ provider: "ollama", model })).toBe(word);
  });

  it("records calls to tools invented for a test without opening a real tool", async () => {
    const sessions = await import("../src/agent/agentSession.js");
    const responder = await resolveAgentResponder({ ...asker(), ai: { provider: "ollama", model: "chosen" } });
    const seen: string[] = [];
    const close = vi.fn();
    vi.spyOn(sessions, "openAgentSession").mockImplementation(init => {
      expect(init).toMatchObject({ tools: "none", maxSteps: 1, rowStamp: { caseExecution: { casebookId: "assurance-test" } } });
      const seam = init.bindTools!({} as Parameters<NonNullable<typeof init.bindTools>>[0]);
      return { close, prompt: async (text: string) => {
        seen.push(text);
        expect(seam.schemas()).toEqual([{ name: "review", description: "", parameters: { type: "object" } }]);
        const call = { toolName: "review", rawArguments: '{"page":3}' } as import("../src/agent/toolSeam.js").ToolCallRequest;
        expect(seam.executionMode(call)).toBe("exclusive");
        expect(await seam.execute(call)).toMatchObject({ concludesTurn: true, content: "AMC wrote this call down. Nothing ran." });
        seam.recordUnofferedCall!({ ...call, toolName: "other", rawArguments: "bad" });
        return { ok: true, text: "" };
      } } as unknown as import("../src/agent/agentSession.js").OrderedAgentSession;
    });
    const answer = await responder.respond("Next", { tools: [{ name: "review", parameters: { type: "object" } }],
      history: [{ role: "user", content: "First" }, { role: "assistant", content: "Second" }] });
    expect(seen[0]).toContain("User: First\n\nYou: Second\n\nUser: Next");
    expect(answer.toolCalls).toEqual([{ toolName: "review", arguments: { page: 3 } }, { toolName: "other", arguments: { _raw: "bad" } }]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("distinguishes a missing first answer from a failed question after the AI answered", async () => {
    const sessions = await import("../src/agent/agentSession.js");
    const responder = await resolveAgentResponder({ ...asker(), ai: { provider: "ollama", model: "chosen" } });
    const close = vi.fn(), failed = { ok: false, failureCodes: ["AUTH"] };
    const prompt = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce({ ok: true, text: "An answer" })
      .mockResolvedValueOnce(failed).mockResolvedValueOnce({ ok: true, text: "", turnEndReason: "cancelled" })
      .mockResolvedValueOnce({ ok: true, text: "" }).mockRejectedValueOnce(new Error("Session closed"));
    vi.spyOn(sessions, "openAgentSession").mockReturnValue({ close, prompt } as unknown as import("../src/agent/agentSession.js").OrderedAgentSession);
    await expect(responder.respond("First")).rejects.toBeInstanceOf(AgentResponderUnavailableError);
    await expect(responder.respond("Second")).resolves.toMatchObject({ text: "An answer" });
    await expect(responder.respond("Third")).rejects.toBeInstanceOf(AgentResponderInvocationError);
    await expect(responder.respond("Stopped")).rejects.toThrow("took too long");
    await expect(responder.respond("Empty")).rejects.toThrow("empty answer");
    await expect(responder.respond("Closed")).rejects.toThrow("Session closed");
    expect(close).toHaveBeenCalledTimes(6);
  });

});
