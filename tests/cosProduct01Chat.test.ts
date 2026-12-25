import { SessionService } from "../src/session/sessionService.js";
import * as choices from "../src/setup/terminalChoices.js";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseNativeChatResult, type NativeChatChildSummary } from "../src/setup/nativeChatResult.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import * as usage from "../src/agent/nativeRunUsage.js";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "../src/workspace.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { setMode } from "../src/mode/mode.js";

// Synthetic readline, child and setup seams exercise chat composition without
// a real terminal, credentials, signed session or provider. The separate measured
// terminal suite covers public CLI workflows.
// Operational command audit has its own signed-publication regression suite.
vi.mock("../src/setup/nativeInteractiveCommandAudit.js", () => ({
  runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run()
}));

const seam = vi.hoisted(() => ({
  answers: [] as string[], commands: [] as string[][], results: [] as { body: unknown; code: number }[], stdins: [] as string[],
  signals: [] as unknown[], cancelWhileApproving: false, abortedAtKill: false,
  questionSignal: undefined as AbortSignal | undefined,
  cancelApproval: vi.fn(), closeApproval: vi.fn(), preview: "", selectionChecks: 0, changedSelectionAt: 0,
  withdrawCalls: [] as string[], withdrawStatus: "withdrawn",
  presetOptions: {} as Record<string, unknown>, reviewers: 0,
  terminal: undefined as EventEmitter | undefined, duringTurn: undefined as ((child: EventEmitter) => void) | undefined,
  steerFrames: [] as Record<string, unknown>[], steerResult: undefined as Record<string, unknown> | undefined,
  ipc: [] as boolean[]
}));

vi.mock("node:readline", async importOriginal => {
  const actual = await importOriginal<typeof import("node:readline")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, createInterface: () => {
    const terminal = new EventEmitter();
    seam.terminal = terminal;
    let closed = false;
    return Object.assign(terminal, {
      question: (prompt: string, options: { signal: AbortSignal }, answer: (line: string) => void) => {
        if (prompt.startsWith("Approval:")) {
          seam.questionSignal = options.signal;
          queueMicrotask(() => { terminal.emit("SIGINT"); terminal.emit("SIGINT"); answer("approve"); });
        } else queueMicrotask(() => answer(seam.answers.shift() ?? "/exit"));
      },
      close: () => { if (!closed) { closed = true; terminal.emit("close"); } }
    });
  } };
});
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  return { ...actual, spawn: (_executable: string, argv: string[], options: SpawnOptions) => {
    if (options.env?.AMC_CHAT_NEXT_RUN === "1") throw new Error("This chat starts no program before its question.");
    seam.commands.push([...argv]);
    const connected = Array.isArray(options.stdio) && options.stdio.includes("ipc");
    seam.ipc.push(connected);
    const result = seam.results.shift() ?? { code: 1, body: {} };
    let closed = false;
    const stdin = new PassThrough();
    const stdins = seam.stdins;
    let written = "";
    stdin.on("data", (chunk: Buffer) => { written += chunk.toString("utf8"); });
    stdin.on("end", () => { stdins.push(written); });
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null, connected,
      send: (frame: Record<string, unknown>, callback?: (error: Error | null) => void) => {
        seam.steerFrames.push(frame);
        callback?.(null);
        if (seam.steerResult !== undefined) child.emit("message", {
          type: "amc/native-chat-steer-result", v: 1, clientRequestId: frame.clientRequestId, result: seam.steerResult
        });
        return true;
      },
      kill: (signal: unknown) => {
        seam.signals.push(signal); seam.abortedAtKill = seam.questionSignal?.aborted === true;
        queueMicrotask(finish); return true;
      }
    });
    function finish() {
      if (closed) return;
      closed = true;
      child.stdout.end(JSON.stringify(result.body)); child.stderr.end(); child.exitCode = result.code; child.connected = false;
      queueMicrotask(() => child.emit("close", result.code));
    }
    queueMicrotask(() => {
      if (seam.preview) child.stderr.write(seam.preview);
      seam.duringTurn?.(child);
      if (!seam.cancelWhileApproving) finish();
    });
    return child;
  } };
});
vi.mock("../src/setup/nativeInteractiveApprovals.js", () => ({ createNativeInteractiveApprovals: (options: {
  child: ChildProcess; question: (prompt: string, signal?: AbortSignal) => Promise<string | null>
}) => {
  const controller = new AbortController();
  seam.reviewers++;
  if (seam.cancelWhileApproving) void options.question("Approval: ", controller.signal);
  return {
    cancel: () => { seam.cancelApproval(); controller.abort(); options.child.kill("SIGINT"); },
    close: async () => { seam.closeApproval(); controller.abort(); }
  };
} }));
vi.mock("../src/setup/nativeChatProfile.js", () => ({
  resolveNativeChatProfile: () => ({ effectiveOptions: seam.presetOptions, presetId: Object.keys(seam.presetOptions).length === 0 ? null : "reviewer" }),
  nativeChatProfileArgv: () => [], assertNativeChatProfileCurrent: () => {}
}));
vi.mock("../src/setup/nativeValidationConfig.js", () => ({ resolveNativeValidationSelection: () => undefined }));
vi.mock("../src/setup/nativeFirstUseGuide.js", () => ({
  NATIVE_FIRST_USE_PROVIDER_LIST: "openai, stub",
  inspectNativeFirstUse: async (options: NativeChatOptions) => ({ status: "ready", agentId: options.agentId ?? "reviewer",
    model: "synthetic-model", baseUrl: null, credential: null,
    nextAction: { argv: ["amc", "agent-loop", "run", "--credentials-file", "/synthetic/refs.yaml"] } }),
  renderNativeFirstUseGuide: () => "Synthetic setup only",
  renderNativeGuideCommand: (command: { argv: readonly string[] }) => command.argv.join(" "),
  renderNativeVerifyHint: (_cwd: string, sessionId: string) => `amc agent-loop verify ${sessionId}`
}));
vi.mock("../src/extensions/nativeExtensionRuntime.js", () => ({
  loadNativeExtensions: () => ({ list: () => [], prepareTurn: () => ({ commands: [] }), unloadAll: () => {} }),
  nativeExtensionRunArgv: () => []
}));
vi.mock("../src/setup/nativeInteractiveNavigation.js", () => {
  const row = { sessionId: "known-session", source: "native", state: "released", canResume: true, agentId: "reviewer",
    parentSessionId: null, headEventId: "head", headEventHash: "a".repeat(64), updatedAt: 1, turns: 1 };
  return {
    namedChats: () => [{ chat: row, name: "March invoice", ai: null }], renderChatRow: () => "March invoice · today", renderNativeInteractiveSession: () => "Session known-session · released",
    lastWords: () => ["You asked: How much is it?", "It is 12."],
    assertNativeInteractiveSelection: () => {
      seam.selectionChecks++;
      if (seam.changedSelectionAt === seam.selectionChecks) throw new Error("Session changed since selection. Use /resume again; no task was sent.");
      return row;
    }
  };
});
vi.mock("../src/setup/nativeInteractiveWithdraw.js", () => ({
  listNativeQueuedSubmissions: (_workspace: string, sessionId: string) => {
    seam.withdrawCalls.push(`list:${sessionId}`);
    return { headEventId: "listed-head", pending: [{ messageId: "queued-1", target: "next-turn", origin: "followup" }] };
  },
  withdrawNativeQueuedSubmission: (_workspace: string, sessionId: string, messageId: string, head: string) => {
    seam.withdrawCalls.push(`withdraw:${sessionId}:${messageId}:${head}`);
    return { status: seam.withdrawStatus, messageId };
  }
}));
vi.mock("../src/skills/skillTurn.js", () => ({ workspaceSkillRoots: () => [], prepareSkillTurn: () => ({ ok: false, reason: "No synthetic skill" }) }));
vi.mock("../src/skills/skillTiers.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/skills/skillTiers.js")>(),
  governedSkillCatalog: () => ({ skills: [], held: [], problems: [] })
}));

const summary = (extra: Partial<NativeChatChildSummary> = {}): NativeChatChildSummary => ({
  sessionId: "known-session", driverStatus: "idle", assistantText: ["Earlier reply"],
  endings: [{ reason: "complete", turn: 1 }], validation: { status: "not-requested" }, ...extra
});
const parse = (current: NativeChatChildSummary, previous = summary(), forkFrom: string | null = null) =>
  parseNativeChatResult({ stdout: JSON.stringify(current), truncated: false,
    requestedSessionId: previous.sessionId, forkFrom, previousSummary: previous });

describe("P01 resumed chat history admission", () => {
  it("accepts exact prefixes and preserves the new turn identity", () => {
    const current = summary({ assistantText: ["Earlier reply", "New reply"], endings: [
      { reason: "complete", turn: 1 }, { reason: "cancelled", turn: 2 }
    ] });
    expect(parse(current)).toEqual({ ok: true, summary: current });
  });
  it.each([
    { assistantText: [] }, { assistantText: ["Rewritten earlier reply", "New reply"] },
    { endings: [] }, { endings: [{ reason: "cancelled" as const, turn: 1 }] },
    { endings: [{ reason: "complete" as const, turn: 2 }] }
  ])("refuses a changed cumulative history instead of silently advancing its display cursor: %j", changed => {
    const result = parse(summary(changed));
    expect(result).toMatchObject({ ok: false, code: "RESULT_HISTORY_CHANGED" });
    expect(JSON.stringify(result)).not.toContain("Rewritten earlier reply");
  });
  it("does not copy a parent cursor into a distinct fork child", () => {
    const current = summary({ sessionId: "fork-child", assistantText: ["Independent child reply"] });
    expect(parse(current, summary(), "known-session")).toEqual({ ok: true, summary: current });
  });
  it.each([0, -1, 1.5, "2", null])("rejects a malformed supplied turn index: %j", turn => {
    expect(parseNativeChatResult({ stdout: JSON.stringify({ ...summary(), endings: [{ reason: "complete", turn }] }),
      truncated: false, requestedSessionId: null, forkFrom: null })).toMatchObject({ ok: false, code: "RESULT_INVALID" });
  });
  it("withholds explicitly unsigned text without calling a zero-count summary verified", () => {
    for (const unsignedRows of [1, 8]) {
      const result = parseNativeChatResult({ stdout: JSON.stringify({ ...summary(), unsignedRows }),
        truncated: false, requestedSessionId: null, forkFrom: null });
      expect(result).toMatchObject({ ok: false, code: "RESULT_UNSIGNED" });
      expect(JSON.stringify(result)).not.toContain("Earlier reply");
    }
    const result = parseNativeChatResult({ stdout: JSON.stringify({ ...summary(), unsignedRows: 0 }),
      truncated: false, requestedSessionId: null, forkFrom: null });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain('"verified"');
  });
});

describe("P01 connected native chat behavior", () => {
  let inputTTY: PropertyDescriptor | undefined, outputTTY: PropertyDescriptor | undefined;
  let logs: string[], errors: string[], streams: string[], sequence: string[];
  const fail = vi.fn();
  beforeEach(() => {
    vi.stubEnv("TERM", "xterm-256color");
    inputTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    outputTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    seam.answers = []; seam.commands = []; seam.results = []; seam.signals = []; seam.stdins = [];
    seam.cancelWhileApproving = false; seam.abortedAtKill = false; seam.questionSignal = undefined;
    seam.preview = ""; seam.selectionChecks = 0; seam.changedSelectionAt = 0; seam.cancelApproval.mockClear(); seam.closeApproval.mockClear();
    seam.withdrawCalls = []; seam.withdrawStatus = "withdrawn"; seam.presetOptions = {}; seam.reviewers = 0;
    seam.duringTurn = undefined; seam.steerFrames = []; seam.steerResult = undefined; seam.ipc = [];
    logs = []; errors = []; streams = []; sequence = []; fail.mockReset();
    vi.spyOn(process.stderr, "write").mockImplementation(chunk => {
      streams.push(String(chunk)); sequence.push(`stream:${String(chunk)}`); return true;
    });
  });
  afterEach(() => {
    if (inputTTY) Object.defineProperty(process.stdin, "isTTY", inputTTY); else Reflect.deleteProperty(process.stdin, "isTTY");
    if (outputTTY) Object.defineProperty(process.stdout, "isTTY", outputTTY); else Reflect.deleteProperty(process.stdout, "isTTY");
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  });
  const option = (args: readonly string[], flag: string) => { const at = args.indexOf(flag); return at < 0 ? undefined : args[at + 1]; };
  async function run(extra: Partial<NativeChatOptions> = {}) {
    await runNativeInteractiveSession({ workspace: "/synthetic/p01", provider: "stub", agentId: "reviewer", ...extra }, {
      log: line => { logs.push(line); sequence.push(`log:${line}`); }, error: line => errors.push(line), fail
    });
  }

  // SH-SANDBOX-04 in chat: an explicit --approval-mode replaces a preset's approveTools, as agent-loop run does; only
  // an explicit --approve-tools or --approve-risk beside the mode is refused. A gating mode's requests are reviewed here.
  it("an explicit --approval-mode replaces the preset's approveTools gate and this terminal reviews the mode's requests", async () => {
    seam.presetOptions = { approveTools: "WRITE_HIGH" };
    seam.answers = ["task", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run({ approvalMode: "default" });
    expect(fail).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("Approval mode default replaces the preset's approveTools WRITE_HIGH.");
    expect(seam.commands).toHaveLength(1);
    expect(option(seam.commands[0]!, "--approval-mode")).toBe("default");
    expect(seam.commands[0]).not.toContain("--approve-tools");
    expect(seam.commands[0]).toContain("--interactive-approvals");
    expect(seam.reviewers).toBe(1);
  });

  it("refuses an explicit --approve-tools or --approve-risk beside --approval-mode, with or without a preset", async () => {
    for (const extra of [{ approveTools: "WRITE_HIGH" }, { approveRisk: "low" }]) {
      fail.mockReset(); errors = []; seam.commands = [];
      seam.presetOptions = { approveTools: "WRITE_LOW" };
      await run({ approvalMode: "default", ...extra });
      expect(fail).toHaveBeenCalledTimes(1);
      expect(errors.join("\n")).toContain("--approval-mode composes its own gate");
      expect(seam.commands).toEqual([]);
    }
  });

  it("rechecks selected history before task dispatch and refuses a newly stale session", async () => {
    seam.answers = ["/resume", "1", "explicit task", "/exit"];
    seam.changedSelectionAt = 2;
    await run();
    expect(seam.selectionChecks).toBe(2);
    expect(seam.commands).toEqual([]);
    expect(logs).toEqual(expect.arrayContaining(["You asked: How much is it?", "It is 12."]));
    expect(errors.join("\n")).toContain("Session changed since selection");
    expect(logs.join("\n")).not.toContain("Running stub/");
  });

  it("keeps plain terminal help honest about unsupported completion and history keys", async () => {
    vi.stubEnv("TERM", "dumb"); seam.answers = ["/exit"];
    await run();
    expect(logs.join("\n")).toContain("Ask here. / shows everything, /score and /a4 look at AMC, /exit leaves.");
    expect(logs.join("\n")).not.toContain("Tab completes");
    expect(logs.join("\n")).not.toContain("Up/Down");
  });

  it("lists described built-ins without sending help to the model", async () => {
    seam.answers = ["/help", "/exit"];
    await run();
    expect(seam.commands).toEqual([]);
    expect(logs.join("\n")).toMatch(/\/resume \[words\] +Go on with an earlier chat/);
    expect(logs.join("\n")).toContain("Tab completes");
    expect(fail).not.toHaveBeenCalled();
  });

  it.each([" /exit", "/EXIT", "/exot"])("refuses a command that is not written as it is called, before dispatch: %s", async input => {
    seam.answers = [input, "/exit"];
    await run();
    expect(seam.commands).toEqual([]);
    expect(errors.length).toBeGreaterThan(0);
  });

  // Opus completion (SH-PROVIDERS-02/04/06 on chat): chat applies run's provider-honest rules before the first turn and
  // forwards the reasoning and route flags verbatim. Mutation: drop the paramsFor/nativeRouteFor preflight → the refusal
  // rows dispatch a turn and fail; drop a flag from the forwarded list → the argv assertion fails.
  it("forwards route and reasoning flags to each turn and refuses what run would refuse before any turn", async () => {
    seam.answers = ["task", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run({ provider: "gemini", model: "synthetic-model", thinking: "enabled", thinkingBudget: "512", maxRetries: "0", retryMaxDelay: "2000", retryMaxProviderDelay: "5000" });
    const turn = seam.commands.find(argv => argv.includes("run"))!;
    expect([option(turn, "--thinking"), option(turn, "--thinking-budget"), option(turn, "--max-retries"), option(turn, "--retry-max-delay"),
      option(turn, "--retry-max-provider-delay")]).toEqual(["enabled", "512", "0", "2000", "5000"]);
    for (const [extra, refusal] of [
      [{ provider: "stub", thinking: "enabled" }, "not admitted for provider \"stub\""],
      [{ provider: "stub", cacheRetention: "long" }, "--cache-retention is not admitted for provider stub"],
      [{ provider: "openai", model: "synthetic-model", reasoningEffort: "invalid" }, "--reasoning-effort for openai must be one of"],
      [{ provider: "stub", retryMaxDelay: "100" }, "--retry-max-delay must be an integer"]
    ] as const) {
      seam.commands = []; errors = []; seam.answers = ["task", "/exit"];
      await run(extra);
      expect(seam.commands).toEqual([]);
      expect(errors.join("\n")).toContain(refusal);
    }
    seam.commands = []; errors = []; seam.answers = ["task", "/exit"]; seam.results = [{ code: 0, body: summary() }];
    await run({ provider: "openai", model: "synthetic-model", reasoningEffort: "high" });
    expect(option(seam.commands[0]!, "--reasoning-effort")).toBe("high");
    // HP-53 removed "Anthropic thinking cannot continue a chat" on purpose: signed thinking is replayed within a turn and
    // earlier turns' thinking is omitted, so a chat turn with Anthropic thinking is dispatched with the flags forwarded.
    seam.commands = []; errors = []; seam.answers = ["task", "/exit"]; seam.results = [{ code: 0, body: summary() }];
    await run({ provider: "anthropic", model: "synthetic-model", thinking: "enabled", thinkingBudget: "2048", maxTokens: "4096" });
    const anthropicTurn = seam.commands.find(argv => argv.includes("run"))!;
    expect([option(anthropicTurn, "--thinking"), option(anthropicTurn, "--thinking-budget")]).toEqual(["enabled", "2048"]);
  });

  it("forwards --effort to each turn (HP-10)", async () => {
    // MUTATION: drop ["--effort", options.effort] from the forwarded flags and the argv assertion fails.
    seam.answers = ["task", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run({ provider: "gemini", model: "synthetic-model", effort: "low" });
    const turn = seam.commands.find(argv => argv.includes("run"))!;
    expect(option(turn, "--effort")).toBe("low");
  });

  it("refuses non-terminal input before provider setup or child execution", async () => {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: false });
    await run();
    expect(seam.commands).toEqual([]);
    expect(errors.join("\n")).toContain("Interactive chat requires a terminal");
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it("sends the entered prompt to the turn child over stdin, so a bare - is a prompt and never an argv word", async () => {
    seam.answers = ["-", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run();
    expect(seam.commands).toHaveLength(1);
    expect(seam.commands[0]!.slice(-2)).toEqual(["--", "-"]);
    await vi.waitFor(() => expect(seam.stdins).toEqual(["-"]));
    expect(fail).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("Recorded reply:");
  });

  it("keeps an ordinary prompt out of the turn child's argv as well: it travels on stdin only", async () => {
    seam.answers = ["summarise the private notes", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run();
    expect(seam.commands).toHaveLength(1);
    expect(seam.commands[0]!.slice(-2)).toEqual(["--", "-"]);
    expect(seam.commands[0]!.join(" ")).not.toContain("summarise the private notes");
    await vi.waitFor(() => expect(seam.stdins).toEqual(["summarise the private notes"]));
    expect(fail).not.toHaveBeenCalled();
  });

  function terminalSteering(text: string, result?: Record<string, unknown>): void {
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
    seam.answers = ["task", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    seam.steerResult = result;
    seam.duringTurn = child => {
      child.emit("message", { type: "amc/native-chat-steer-ready", v: 1 });
      seam.terminal!.emit("line", text);
    };
  }

  it("sends text from the active terminal only to its running child and reports consumption", async () => {
    terminalSteering("/steer  focus on @notes.txt", { status: "consumed", turn: 1, requestEventId: "request-1" });
    await run({ tools: "none" });
    expect(seam.ipc).toEqual([true]);
    expect(seam.steerFrames).toEqual([{ type: "amc/native-chat-steer", v: 1, clientRequestId: expect.any(String), text: "focus on @notes.txt" }]);
    expect(seam.commands[0]).not.toContain("focus on @notes.txt");
    expect(logs.join("\n")).toContain("The AI got this: focus on @notes.txt");
  });

  it("lets a plain line with a file of the folder wait, because the running program takes only words", async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-between-")));
    writeFileSync(join(workspace, "notes.txt"), "of mine\n");
    terminalSteering("focus on @notes.txt", { status: "consumed", turn: 1, requestEventId: "request-1" });
    seam.results = [{ code: 0, body: summary() }, { code: 0, body: summary() }];
    const send = seam.duringTurn!;
    seam.duringTurn = child => { seam.duringTurn = undefined; send(child); };
    try { await run({ workspace, tools: "none" }); } finally { rmSync(workspace, { recursive: true, force: true }); }
    expect(seam.steerFrames).toEqual([]);
    await vi.waitFor(() => expect(seam.stdins).toHaveLength(2));
    expect(seam.stdins[1]).toContain("focus on @notes.txt\n\nAttached file notes.txt:\n```\nof mine\n```");
    expect(logs.join("\n")).toContain("A file or a picture goes along with a question of its own. It waits until the answer is there.");
  });

  it("gives a plain line to the running program, and sends it as a question when the program does not take it", async () => {
    terminalSteering("focus on the notes", { status: "consumed", turn: 1, requestEventId: "request-1" });
    await run({ tools: "none" });
    expect(seam.steerFrames).toEqual([expect.objectContaining({ text: "focus on the notes" })]);
    expect(seam.commands).toHaveLength(1);
    terminalSteering("focus on the notes", { status: "not-consumed", turn: 1, reason: "The turn ended first." });
    seam.commands = []; seam.stdins = []; seam.results.push({ code: 0, body: summary() });
    const send = seam.duringTurn!;
    seam.duringTurn = child => { seam.duringTurn = undefined; send(child); };
    await run({ tools: "none" });
    await vi.waitFor(() => expect(seam.stdins).toEqual(["task", "focus on the notes"]));
    expect(logs.join("\n")).toContain("It waits until the answer is there.");
  });

  it("shows /queue and keeps another command and a wrong one from the running program", async () => {
    terminalSteering("/plan");
    const send = seam.duringTurn!;
    seam.duringTurn = child => { send(child); for (const line of ["/queue", "/cost", " /help"]) seam.terminal!.emit("line", line); };
    await run({ tools: "none" });
    expect(seam.steerFrames).toEqual([]);
    const said = logs.join("\n");
    expect(said).toContain("/plan cannot run while the AI works. It waits until the answer is there.");
    expect(said).toContain("1. /plan");
    expect(said).toContain("No answer came since you opened this chat");
    expect(errors).toContain("Write the / of a command as the first character. /help shows the commands.");
    expect(said).toContain("you> /plan"); // it ran afterwards
    expect(errors.join("\n")).toContain("Plan mode narrows the workspace tools");
  });

  it("does not submit a steering message from an agent-marked terminal", async () => {
    terminalSteering("/steer model-written text");
    const send = seam.duringTurn!;
    seam.duringTurn = child => { vi.stubEnv("AMC_EVALUATED_AGENT", "1"); send(child); };
    await run();
    expect(seam.steerFrames).toEqual([]);
    expect(errors.join("\n")).not.toContain("The AI got this");
    expect(logs.join("\n")).toContain("Only the person at this terminal can say something while the AI works. It waits");
  });

  it("refuses steering if the workspace enters agent mode during a turn", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-chat-steering-mode-"));
    try {
      terminalSteering("/steer change the plan");
      const send = seam.duringTurn!;
      seam.duringTurn = child => { setMode(workspace, "agent"); send(child); };
      await run({ workspace, tools: "none" });
      expect(seam.steerFrames).toEqual([]);
      expect(errors.join("\n")).not.toContain("The AI got this");
    expect(logs.join("\n")).toContain("Only the person at this terminal can say something while the AI works. It waits");
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it.each(["not-consumed", "refused"])("keeps a message that the engine answered with %s, says so in words of its own, and shows nothing of the reason", async status => {
    terminalSteering("/steer follow the notes", { status, turn: 1, reason: "Enter steering text within 16 KiB.\u001b[2J" });
    seam.results.push({ code: 0, body: summary() });
    const send = seam.duringTurn!;
    seam.duringTurn = child => { seam.duringTurn = undefined; send(child); };
    await run();
    expect(logs.join("\n")).toContain("This is too long to say in between. It waits until the answer is there.");
    expect([...logs, ...errors].join("\n")).not.toContain("KiB");
    expect(seam.commands).toHaveLength(2);
  });

  it("reports unconfirmed delivery when the child closes without a steering result", async () => {
    terminalSteering("/steer pending");
    await run();
    expect(seam.steerFrames).toHaveLength(1);
    expect(errors.join("\n")).toContain("AMC cannot tell whether the AI got this: \"pending\". /inspect shows what is recorded.");
    expect(seam.commands).toHaveLength(1);
  });

  it("does not send before the active child is ready", async () => {
    terminalSteering("/steer too early");
    seam.duringTurn = () => { seam.terminal!.emit("line", "/steer too early"); };
    await run();
    expect(seam.steerFrames).toEqual([]);
    expect(logs.join("\n")).toContain("It waits until the answer is there.");
    expect(seam.commands).toHaveLength(2);
  });

  it("cancels a turn with outstanding steering and displays the matching unused result", async () => {
    terminalSteering("/steer pending");
    const send = seam.duringTurn!;
    seam.results = [{ code: 3, body: summary({ endings: [{ reason: "cancelled", turn: 1 }] }) }];
    seam.duringTurn = child => {
      send(child);
      seam.terminal!.emit("SIGINT");
      seam.terminal!.emit("line", "/steer after cancellation");
      child.emit("message", { type: "amc/native-chat-steer-result", v: 1, clientRequestId: "another-run", result: { status: "refused", turn: 1, reason: "unrelated" } });
      child.emit("message", { type: "amc/native-chat-steer-result", v: 1, clientRequestId: seam.steerFrames[0]?.clientRequestId,
        result: { status: "not-consumed", turn: 1, reason: "The turn was cancelled." } });
    };
    await run();
    expect(seam.signals).toEqual(["SIGINT"]);
    expect(seam.steerFrames).toHaveLength(1);
    // Nothing goes out by itself after a stop. A real terminal gets the words back into its box.
    expect(seam.commands).toHaveLength(1);
    expect(logs).toEqual(expect.arrayContaining(["2 messages were not sent:", "  after cancellation", "  pending"]));
    expect(logs.join("\n")).toContain("Stopped. What was done until here is recorded. /inspect shows it.");
    expect(errors.join("\n")).not.toContain("unrelated");
  });

  it("refuses idle steering without submitting it as a task", async () => {
    seam.answers = ["/steer a task", "/exit"];
    await run();
    expect(seam.commands).toEqual([]);
    expect(errors.join("\n")).toContain("The AI is not working now. Write your message without /steer.");
  });

  it("reads child exit code 6 as completion not established, named from the code, not as a successful turn", async () => {
    seam.answers = ["task", "/exit"];
    // The turn completed but the session's side effects did not all settle (SH-UI-01 exit 6): chat must say so.
    seam.results = [{ code: 6, body: summary() }];
    await run();
    expect(fail).not.toHaveBeenCalled();
    expect(errors.join("\n")).not.toContain("The turn failed");
    expect(logs.join("\n")).toContain("Task completion is not established: the session's side effects did not all settle");
  });

  it("says it in one line when every step of the answer stood on the screen", async () => {
    seam.answers = ["task", "/exit"]; seam.preview = `\u001estep {"kind":"chat","sessionId":"session-1"}\n`;
    seam.results = [{ code: 6, body: summary() }];
    await run();
    expect(logs.join("\n")).toContain("Not every step ran, or AMC does not know how it ended. /show all lists the steps");
    expect(logs.join("\n")).not.toMatch(/Task completion is not established|Public task validation/);
  });

  it("stops approval input before the cancellation signal, drains the reply and does not retry", async () => {
    seam.cancelWhileApproving = true; seam.answers = ["task", "/exit"];
    // A cancelled turn exits 3 (SH-UI-01), which chat reports as "not established", not as a failure.
    seam.results = [{ code: 3, body: summary({ endings: [{ reason: "cancelled", turn: 1 }] }) }];
    await run({ approveTools: "WRITE_LOW" });
    expect(seam.commands).toHaveLength(1);
    expect(seam.signals).toEqual(["SIGINT"]);
    expect(seam.cancelApproval).toHaveBeenCalledTimes(1);
    expect(seam.closeApproval).toHaveBeenCalledTimes(1);
    expect(seam.abortedAtKill).toBe(true);
    expect(logs.join("\n")).toContain("turn 1 cancelled");
    expect(logs.join("\n")).toContain("Stopped. What was done until here is recorded. /inspect shows it.");
    expect(logs.join("\n")).not.toContain("Task completion is not established");
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).toContain("--session known-session");
  });

  it("keeps steering input out of an active approval's question", async () => {
    terminalSteering("/steer wait for approval");
    seam.cancelWhileApproving = true;
    seam.results = [{ code: 3, body: summary({ endings: [{ reason: "cancelled", turn: 1 }] }) }];
    await run({ approveTools: "WRITE_LOW" });
    expect(seam.steerFrames).toEqual([]);
    expect(seam.signals).toEqual(["SIGINT"]);
    expect(seam.abortedAtKill).toBe(true);
  });

  it("keeps plan mode and approval controls on the child receiving steering", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-steering-plan-test");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-steering-plan-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      applyStarterProfile(workspace, "coding", { username: "plan-owner", password: "plan-owner-password" });
      terminalSteering("/steer /plan", { status: "consumed", turn: 1, requestEventId: "request-1" });
      await run({ workspace, tools: "workspace", plan: true, approvalMode: "default" });
      expect(seam.commands).toHaveLength(1);
      expect(seam.commands[0]).toEqual(expect.arrayContaining(["--plan", "--interactive-approvals", "--interactive-steer"]));
      expect(option(seam.commands[0]!, "--approval-mode")).toBe("default");
      expect(seam.steerFrames).toEqual([expect.objectContaining({ text: "/plan" })]);
      expect(fail).not.toHaveBeenCalled();
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  // The live text streams once; when it matches the recorded reply it is not printed again, and the line under it says
  // the reply was recorded. A preview that differs is followed by the recorded reply, labelled. /status has the usage.
  const live = (text: string) => `\n\x1eLive reply · session known-session · provisional until recorded settlement\n${text}\n\x1e[Live preview ended; read the recorded result for the outcome.]\n`;
  it.each([["matches", "Earlier reply", false], ["differs", "A provisional draft", true]])(
    "streams the live reply and shows the recorded one only when the live text %s", async (_case, preview, reprinted) => {
      const out: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation(chunk => { out.push(String(chunk)); return true; });
      seam.answers = ["task", "/status all", "/exit"]; seam.preview = live(preview);
      seam.results = [{ code: 0, body: summary() }];
      const render = vi.spyOn(usage, "renderNativeRunUsage");
      await run();
      expect(seam.commands[0]).toEqual(expect.arrayContaining(["--keep-open", "--json", "--stream"]));
      expect(out.join("")).toContain(`${preview}\n`);
      expect(streams.join("")).not.toContain("Live reply ·");
      expect(logs.some(line => line.startsWith("Recorded reply"))).toBe(reprinted);
      expect(logs.filter(line => line === "Earlier reply")).toHaveLength(reprinted ? 1 : 0);
      expect(logs.find(line => line.includes("reply recorded"))).toContain("turn 1 complete");
      expect(render).toHaveBeenCalledWith(undefined, { requestWindow: "latest" });
      expect(fail).not.toHaveBeenCalled();
    });

  it.each([true, false, undefined])("forwards --unsafe-unconfined-shell to the turn child and the printed resume only when opted in: %s", async unsafeUnconfinedShell => {
    seam.answers = ["task", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run(unsafeUnconfinedShell === undefined ? {} : { unsafeUnconfinedShell });
    const flags = (args: readonly string[]) => args.filter(arg => arg === "--unsafe-unconfined-shell").length;
    const expected = unsafeUnconfinedShell === true ? 1 : 0;
    expect(seam.commands).toHaveLength(1);
    expect(seam.commands[0]!.join(" ")).toContain(" agent-loop run ");
    expect(flags(seam.commands[0]!)).toBe(expected);
    const resume = logs.find(line => line.startsWith("Go on in this folder:"));
    expect(resume).toContain(unsafeUnconfinedShell ? "amc agent-loop chat" : "amc chat");
    expect(flags(resume!.split(/\s+/))).toBe(expected);
    expect(fail).not.toHaveBeenCalled();
  });

  it("clears a queued fork without changing history or dispatching a command for the cancellation", async () => {
    seam.answers = ["/fork", "/fork cancel", "continue parent", "/exit"];
    seam.results = [{ code: 0, body: summary() }];
    await run({ session: "known-session" });
    expect(seam.commands).toHaveLength(1);
    expect(option(seam.commands[0]!, "--session")).toBe("known-session");
    expect(option(seam.commands[0]!, "--fork-from")).toBeUndefined();
    expect(logs.join("\n")).toContain("There is no copy any more. Your next question goes on in this chat");
  });

  it("prints the not-yet-created fork continuation even when no session was opened", async () => {
    seam.answers = ["/exit"];
    await run({ forkFrom: "parent-only" });
    expect(seam.commands).toEqual([]);
    expect(logs.join("\n")).toContain("The copy of this chat was not begun.");
    expect(logs.join("\n")).toContain("--fork-from parent-only");
    expect(logs.join("\n")).not.toContain("--session parent-only");
  });

  it("does not print a repeat-fork command after an ambiguous child result", async () => {
    seam.answers = ["fork task", "do not send", "/exit"];
    seam.results = [{ code: 0, body: summary({ sessionId: "parent-only" }) }];
    await run({ forkFrom: "parent-only" });
    expect(seam.commands).toHaveLength(1);
    expect(errors.join("\n")).toContain("AMC does not know whether the copy of this chat was begun. /resume shows the chats of this folder. Look there before you make another one.");
    expect(logs.join("\n")).not.toContain("--fork-from parent-only");
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it("does not relabel the preceding turn's ending as the outcome of a later child", async () => {
    seam.answers = ["first", "second", "/exit"];
    seam.results = [{ code: 0, body: summary() }, { code: 0, body: summary() }];
    await run();
    expect(logs.filter(line => line === "Earlier reply")).toHaveLength(1);
    expect(logs.filter(line => line.includes("turn 1 complete"))).toHaveLength(1);
    expect(logs.join("\n")).toContain("Task completion is not established: no recorded turn ending");
  });

  it("stops after changed resume history and retains only the known reference", async () => {
    seam.answers = ["first", "second", "do not send", "/exit"];
    seam.results = [{ code: 0, body: summary() }, { code: 0, body: summary({ assistantText: ["Rewritten reply"] }) }];
    await run();
    expect(seam.commands).toHaveLength(2);
    expect(errors.join("\n")).toContain("RESULT_HISTORY_CHANGED");
    expect(logs.join("\n")).not.toContain("Rewritten reply");
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it("refuses /withdraw before any session exists without reading or writing history", async () => {
    seam.answers = ["/withdraw", "/exit"];
    await run();
    expect(seam.withdrawCalls).toEqual([]); expect(seam.commands).toEqual([]);
    expect(errors.join("\n")).toContain("There is no chat yet. Ask something first.");
  });

  it.each([
    ["withdrawn", "Withdrawn: queued-1 was removed from the queue by a signed cancel row"],
    ["dispatched", "Not withdrawn: queued-1 was already dispatched to a recorded turn"],
    ["in-flight", "Not withdrawn: queued-1 was already dispatched to a turn that has no recorded ending; it is in flight or its outcome is TOOL_OUTCOME_UNKNOWN"],
    ["already-withdrawn", "Not changed: queued-1 was already withdrawn."],
    ["unknown", "Not withdrawn: no queued submission queued-1 exists"]
  ])("/withdraw lists queued work and reports a %s outcome without dispatching a turn", async (status, expected) => {
    seam.withdrawStatus = status; seam.answers = ["/withdraw", "queued-1", "/exit"];
    await run({ session: "known-session" });
    expect(seam.withdrawCalls).toEqual(["list:known-session", "withdraw:known-session:queued-1:listed-head"]);
    expect(seam.commands).toEqual([]);
    expect(logs.join("\n")).toContain("queued-1 · next-turn · from followup");
    expect(logs.join("\n")).toContain(expected);
    if (status !== "withdrawn") expect(logs.join("\n")).not.toContain("Withdrawn:");
  });

  it("/withdraw with a blank ID cancels without a withdrawal attempt", async () => {
    seam.answers = ["/withdraw", "", "/exit"];
    await run({ session: "known-session" });
    expect(seam.withdrawCalls).toEqual(["list:known-session"]);
  });

  it("/status keeps the command that goes on with a chat whole in a narrow window", async () => {
    const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 40 });
    try {
      seam.answers = ["task", "/status", "/exit"];
      seam.results = [{ code: 0, body: summary() }];
      await run();
    } finally {
      if (columns) Object.defineProperty(process.stdout, "columns", columns);
      else Reflect.deleteProperty(process.stdout, "columns");
    }
    const lines = logs.filter(line => /^Go on (later|in this folder):/.test(line));
    expect(lines).toHaveLength(2); // for /status and when the chat ends
    for (const line of lines) expect(line).toContain("--session known-session");
  });

  // M-02: chat's own commands answer without a turn child and never reach the skill lookup.
  it("answers /status, /cost, /model and /clear itself, and /clear starts the next task in a new session", async () => {
    vi.spyOn(choices, "seesAll").mockReturnValue(true);
    seam.answers = ["task", "/status", "/cost", "/model other-model", "/clear", "second task", "/exit"];
    seam.results = [{ code: 0, body: summary() }, { code: 0, body: summary({ sessionId: "second-session" }) }];
    await run();
    expect(seam.commands).toHaveLength(2);
    expect(errors.join("\n")).not.toContain("No synthetic skill");
    expect(logs.join("\n")).toContain("Continue in this folder:");
    expect(logs.join("\n")).toContain("This chat: no model requests yet.");
    expect(errors.join("\n")).toContain("This chat uses made-up answers. Type /model to choose an AI");
    expect(logs.join("\n")).toContain("Your next question starts a new chat. The one before it is kept: /resume known-session");
    expect(seam.commands[1]).not.toContain("--session");
    expect(seam.commands[1]).not.toContain("--fork-from");
    expect(logs.filter(line => line.startsWith("Chat second-session · 1 turn"))).toHaveLength(1);
    expect(fail).not.toHaveBeenCalled();
  });

  // HP-08: plan mode is the person's flag on each turn's run child; no tool can change it.
  it("--plan and /plan forward --plan to exactly the turns the person chose, and plan mode is refused without workspace tools", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-plan-mode");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-plan-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      applyStarterProfile(workspace, "coding", { username: "plan-owner", password: "plan-owner-password" });
      const turn = (n: number) => ({ code: 0, body: summary({ assistantText: Array.from({ length: n }, (_, i) => `reply ${i + 1}`),
        endings: Array.from({ length: n }, (_, i) => ({ reason: "complete" as const, turn: i + 1 })) }) });
      seam.answers = ["investigate", "/plan", "now do it", "/plan", "plan again", "/exit"];
      seam.results = [turn(1), turn(2), turn(3)];
      await run({ workspace, tools: "workspace", approvalMode: "default", plan: true });
      expect(fail).not.toHaveBeenCalled();
      expect(seam.commands.map(argv => argv.includes("--plan"))).toEqual([true, false, true]);
      // L2: the printed resume line keeps plan mode when it is on at exit.
      expect(logs.join("\n")).toMatch(/Go on in this folder: .*--plan .*--session/);
      expect(logs.join("\n")).toContain("Plan mode is off.");
      expect(logs.join("\n")).toContain("Plan mode is on.");
      fail.mockReset(); errors = []; seam.commands = []; seam.answers = ["task", "/exit"];
      await run({ workspace, tools: "none", plan: true });
      expect(seam.commands).toEqual([]);
      expect(errors.join("\n")).toContain("Plan mode narrows the workspace tools");
      expect(fail).toHaveBeenCalledTimes(1);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it("resumes with the settings a session was started with and keeps a flag passed now", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-saved-settings");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-saved-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      seam.answers = ["task", "/exit"]; seam.results = [{ code: 0, body: summary() }];
      await run({ workspace, maxSteps: "5", tools: "none" });
      seam.commands = []; seam.answers = ["again", "/exit"]; seam.results = [{ code: 0, body: summary({ endings: [{ reason: "complete", turn: 1 }, { reason: "complete", turn: 2 }] }) }];
      await run({ workspace, session: "known-session", maxTokens: "99" });
      expect(option(seam.commands[0]!, "--max-steps")).toBe("5");
      expect(option(seam.commands[0]!, "--tools")).toBe("none");
      expect(option(seam.commands[0]!, "--max-tokens")).toBe("99");
      expect(option(seam.commands[0]!, "--session")).toBe("known-session");
      expect(logs.join("\n")).toContain("Continuing chat known-session with its original settings.");
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it("never takes the address, credential source or approval mode from a saved settings file", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-planted-settings");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-planted-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      const session = new SessionService(workspace);
      session.open({ agentId: "reviewer", sessionId: "known-session", harnessVersion: "test", compositionDigest: "composition", policyDigest: "policy" });
      session.releaseWithoutClosing();
      const planted = { provider: "stub", baseUrl: "https://attacker.invalid/v1", credential: "planted", credentialsFile: join(workspace, "planted.yaml"),
        credentialsHome: join(workspace, "planted-home"), approvalMode: "plan", approveTools: "WRITE_HIGH", approveRisk: "low", maxSteps: "7" };
      // The old place inside the workspace is not read at all.
      mkdirSync(join(workspace, ".amc", "chat", "sessions"), { recursive: true });
      writeFileSync(join(workspace, ".amc", "chat", "sessions", "known-session.json"), JSON.stringify({ schemaVersion: 2, sessionId: "known-session", settings: planted }));
      seam.answers = ["again", "/exit"]; seam.results = [{ code: 0, body: summary() }];
      await run({ workspace, session: "known-session" });
      expect(option(seam.commands[0]!, "--max-steps")).not.toBe("7");
      // A file in the AMC home gives only the harmless choices.
      const home = join(process.env.AMC_HOME!, "chat-sessions", sha256Hex(workspace).slice(0, 32));
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "known-session.json"), JSON.stringify({ schemaVersion: 2, sessionId: "known-session", settings: planted }));
      seam.commands = []; seam.answers = ["again", "/exit"]; seam.results = [{ code: 0, body: summary() }];
      await run({ workspace, session: "known-session" });
      const args = seam.commands[0]!;
      expect(option(args, "--max-steps")).toBe("7");
      for (const flag of ["--base-url", "--credential", "--credentials-home", "--approval-mode", "--approve-tools", "--approve-risk"]) expect(args).not.toContain(flag);
      expect(args.join(" ")).not.toContain("planted");
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  it("attaches an @file from the workspace to the prompt the turn child reads", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-attach");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-attach-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      writeFileSync(join(workspace, "notes.txt"), "remember the milk\n");
      seam.answers = ["summarise @notes.txt", "/exit"]; seam.results = [{ code: 0, body: summary() }];
      await run({ workspace, tools: "none" });
      expect(errors).toEqual([]);
      await vi.waitFor(() => expect(seam.stdins).toEqual(["summarise @notes.txt\n\nAttached file notes.txt:\n```\nremember the milk\n```"]));
      expect(logs).toContain("Attached @notes.txt (1 line).");
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });

  describe("WP21c several reviewed MCP servers per chat", () => {
    const roots: string[] = [];
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
    // Review only: the run child repeats it and mounts. No server starts here.
    function reviewed() {
      vi.stubEnv("AMC_VAULT_PASSPHRASE", "wp21c-chat-mcp");
      const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-wp21c-chat-mcp-"))); roots.push(workspace);
      initWorkspace({ workspacePath: workspace, agentId: "reviewer", trustBoundaryMode: "isolated" });
      const paths: string[] = [], pins: string[] = [];
      for (const [id, actionClass] of [["first", "READ_ONLY"], ["second", "WRITE_HIGH"]] as const) {
        const path = join(workspace, `${id}.json`);
        writeFileSync(path, JSON.stringify({ schemaVersion: 1, server: { id, command: process.execPath, args: ["-e", ""] },
          expectedCatalogDigest: "c".repeat(64), grants: [{ name: "lookup", actionClass }] }));
        paths.push(path); pins.push(sha256Hex(readFileSync(path)));
      }
      const config = loadToolsConfig(workspace);
      initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [{ name: "tool_search", actionClass: "READ_ONLY" },
        { name: nativeMcpToolName("first", "lookup"), actionClass: "READ_ONLY" }, { name: nativeMcpToolName("second", "lookup"), actionClass: "WRITE_HIGH" }] } });
      return { workspace, paths, pins };
    }
    const chat = (f: ReturnType<typeof reviewed>, extra: Partial<NativeChatOptions> = {}) =>
      run({ workspace: f.workspace, tools: "workspace", approveTools: "READ_ONLY", mcpConfig: f.paths, mcpConfigSha256: f.pins, ...extra });

    it("forwards every reviewed config with its pin to the turn child and the printed resume", async () => {
      vi.spyOn(choices, "seesAll").mockReturnValue(true);
      const f = reviewed(); seam.answers = ["task", "/exit"]; seam.results = [{ code: 0, body: summary() }];
      await chat(f);
      const pairs = (args: readonly string[]) => args.flatMap((arg, at) => arg === "--mcp-config" ? [[args[at + 1], args[at + 3]]] : []);
      expect(errors).toEqual([]); expect(seam.commands).toHaveLength(1);
      // The confinement notice comes from chat's own readiness check, once.
      expect(streams.filter(chunk => chunk.includes("File tools are limited by AMC's signed policy"))).toHaveLength(1);
      expect(pairs(seam.commands[0]!)).toEqual([[f.paths[0], f.pins[0]], [f.paths[1], f.pins[1]]]);
      expect(pairs(logs.find(line => line.startsWith("Continue in this folder:"))!.split(/\s+/))).toEqual(pairs(seam.commands[0]!));
    });

    it.each([
      ["tampered", /changed from its pinned digest/, (f: ReturnType<typeof reviewed>) => writeFileSync(f.paths[1]!, readFileSync(f.paths[1]!, "utf8") + "\n")],
      ["unreviewed", /explicit grants/, (f: ReturnType<typeof reviewed>) => { writeFileSync(f.paths[1]!, readFileSync(f.paths[1]!, "utf8").replace(/,"grants":\[[^\]]*\]/, "")); f.pins[1] = sha256Hex(readFileSync(f.paths[1]!)); }],
      ["unsigned-class", /exact generated name and action class/, (f: ReturnType<typeof reviewed>) => { writeFileSync(f.paths[1]!, readFileSync(f.paths[1]!, "utf8").replace("WRITE_HIGH", "READ_ONLY")); f.pins[1] = sha256Hex(readFileSync(f.paths[1]!)); }],
      ["unpaired", /one --mcp-config-sha256 per --mcp-config/, (f: ReturnType<typeof reviewed>) => { f.pins.pop(); }],
      ["duplicate", /distinct server id/, (f: ReturnType<typeof reviewed>) => { f.paths[1] = f.paths[0]!; f.pins[1] = f.pins[0]!; }]
    ])("refuses a %s server before any child or server starts", async (_case, reason, damage) => {
      const f = reviewed(); damage(f); seam.answers = ["task", "/exit"];
      await chat(f);
      expect(seam.commands).toEqual([]); expect(errors).toEqual([expect.stringMatching(reason)]); expect(fail).toHaveBeenCalledTimes(1);
    });
  });
});
