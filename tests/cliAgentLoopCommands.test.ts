import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_FRAME_ENV } from "../src/llm/adapter/liveTextPreview.js";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { readTurnEndMeta } from "../src/session/turnLifecycleMeta.js";
import { readLoopRetryMeta } from "../src/session/loopEventMeta.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { runComposedTurn } from "../src/kernel/agentLoopRunner.js";
import {
  STUB_PROVIDER_ID,
  STUB_PROVIDER_MODEL,
  stubProviderRoute,
  stubProviderTransport
} from "../src/agent/stubProvider.js";
import { echoToolSeam } from "../src/agent/echoTool.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import type { AgentRunSummary } from "../src/agent/runReport.js";
import type { EvidenceEvent } from "../src/types.js";
import YAML from "yaml";
import { budgetUsageSnapshot, budgetsPath, loadBudgetsConfig, signBudgetsConfig } from "../src/budgets/budgets.js";
import { sha256Hex } from "../src/utils/hash.js";
import { pinWorkspaceMonitor, workspaceKeyPem } from "./helpers/trustContext.js";

/**
 * P3.2 stage 4 — the operator surface, and the composed path it runs on.
 *
 * These are the VERIFY clauses as an OPERATOR meets them: not a hand-built
 * driver in a test, but the same `runComposedTurn` the CLI calls, over the same
 * keyless stub route an operator gets with no API key.
 *
 *   VERIFY-1  a multi-step turn calling stub tools     → "a turn with a tool …"
 *   VERIFY-2  steering mid-turn                        → "a steer sent mid-turn …"
 *   VERIFY-3  cancel leaves a clean interrupted turn   → "a cancel mid-request …"
 *   VERIFY-4  reconstructable and signed               → "the run verifies …"
 *
 * On VERIFY-3's wording: the plan says "clean INTERRUPTED turn", and what this
 * asserts is a clean CANCELLED turn carrying `{kind:"user"}`. That is the user's
 * binding decision of 2026-08-25 — a live stop and a dead process are two
 * different facts, and `interrupted` is reserved for the second. "Clean" is the
 * part that is unchanged and is what these assertions are really about: the turn
 * is BALANCED, not truncated.
 */
describe("amc agent-loop — the operator surface", () => {
  let dir: string;
  let home: string;
  let cwd: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "amc-agent-cli-"));
    home = mkdtempSync(join(tmpdir(), "amc-agent-home-"));
    initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
    cwd = process.cwd();
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  function events(sessionId: string): EvidenceEvent[] {
    const ledger = openLedger(dir);
    try {
      return ledger.getAllEvents().filter((event) => event.session_id === sessionId);
    } finally {
      ledger.close();
    }
  }

  const rowsOf = (rows: readonly EvidenceEvent[], type: string): EvidenceEvent[] =>
    rows.filter((row) => row.event_type === type);

  /** The base composition every test here varies. Keyless: the stub needs no credential. */
  function turnOptions(extra: Partial<Parameters<typeof runComposedTurn>[0]> = {}) {
    return {
      workspace: dir,
      agentId: "default",
      systemPrompt: "You are an AMC-governed agent.",
      prompt: "hello",
      route: {
        providerId: STUB_PROVIDER_ID,
        model: STUB_PROVIDER_MODEL,
        params: { max_tokens: 256, stream: true }
      },
      routes: [stubProviderRoute()],
      transport: stubProviderTransport(),
      tools: echoToolSeam(),
      // An isolated home, so the test never reads the developer's own
      // credentials file — and never fails because of its permissions.
      credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null },
      ...extra
    };
  }

  it("VERIFY-1: a turn with a tool call takes two steps and completes", async () => {
    const outcome = await runComposedTurn(turnOptions());
    expect(outcome.status).toBe("idle");

    const rows = events(outcome.sessionId);
    expect(rowsOf(rows, "turn/start")).toHaveLength(1);
    expect(rowsOf(rows, "step/start")).toHaveLength(2);
    expect(rowsOf(rows, "tool/call")).toHaveLength(1);
    expect(rowsOf(rows, "tool/result")).toHaveLength(1);
    expect(readTurnEndMeta(rowsOf(rows, "turn/end")[0]!.meta_json)?.reason).toBe("complete");
    // The session is CLOSED, so the verifier reads it as a finished run rather
    // than as an interrupted one.
    expect(rowsOf(rows, "session/close")).toHaveLength(1);
  });

  it("VERIFY-2: a steer sent mid-turn is claimed by a later step of the SAME turn", async () => {
    // The stub thinks for 40ms per answer, so a steer at 10ms lands while step 1
    // is in flight. Without that gap the turn would finish first and the steer
    // would open a second turn — a different (and much weaker) claim.
    const outcome = await runComposedTurn(
      turnOptions({
        transport: stubProviderTransport({ thinkMs: 40 }),
        onSteer: { afterMs: 10, text: "actually, be brief" }
      })
    );

    const rows = events(outcome.sessionId);
    const prompts = rowsOf(rows, "user/message");
    expect(prompts).toHaveLength(2);
    // Both in turn 1: the steer joined the turn already running, and the second
    // one entered at the NEXT step boundary rather than interrupting the step.
    expect(prompts.map((row) => extractEnvelope(row.meta_json)?.turn)).toEqual([1, 1]);
    expect(prompts.map((row) => extractEnvelope(row.meta_json)?.step)).toEqual([1, 2]);
    // Queued durably before it was claimed: an insert row and a claim row.
    const inbox = rowsOf(rows, "loop/inbox").map(
      (row) => (JSON.parse(row.meta_json) as { op: string; origin: string | null }).op
    );
    expect(inbox.filter((op) => op === "insert")).toHaveLength(2);
    expect(readTurnEndMeta(rowsOf(rows, "turn/end")[0]!.meta_json)?.reason).toBe("complete");
  });

  it("VERIFY-3: a cancel mid-request leaves a BALANCED turn that names who stopped it", async () => {
    const outcome = await runComposedTurn(
      turnOptions({
        transport: stubProviderTransport({ thinkMs: 500 }),
        onReady: (handle) => {
          setTimeout(() => handle.cancel({ kind: "user" }), 20);
        }
      })
    );
    expect(outcome.status).toBe("idle");

    const rows = events(outcome.sessionId);
    // Balanced: every opened bracket is closed. A truncated turn would be
    // indistinguishable from a crashed one.
    expect(rowsOf(rows, "turn/start")).toHaveLength(1);
    expect(rowsOf(rows, "turn/end")).toHaveLength(1);
    expect(rowsOf(rows, "step/start")).toHaveLength(1);
    expect(rowsOf(rows, "step/end")).toHaveLength(1);

    const ending = readTurnEndMeta(rowsOf(rows, "turn/end")[0]!.meta_json);
    expect(ending?.reason).toBe("cancelled");
    expect(ending?.cancelCause).toEqual({ kind: "user" });
    // NOT interrupted. That word belongs to crash repair, and a live stop that
    // borrowed it would say this process died.
    expect(ending?.interrupted).toBe(false);

    // The REQUEST to stop is its own row, written before anything unwound, so
    // attribution survives even if the process had died during the unwind.
    const cancelRow = rowsOf(rows, "loop/cancel")[0];
    expect(cancelRow).toBeDefined();
    const meta = JSON.parse(cancelRow!.meta_json) as { cause: unknown; phase: string };
    expect(meta.cause).toEqual({ kind: "user" });
    expect(meta.phase).toBe("running");
    // The in-flight request settled rather than dangling.
    expect(rowsOf(rows, "request/failure")).toHaveLength(1);
  });

  it("VERIFY-4: the run verifies — signed, chained, and every request re-derived", async () => {
    const outcome = await runComposedTurn(
      turnOptions({ transport: stubProviderTransport({ failFirst: 1 }) })
    );

    const rows = events(outcome.sessionId);
    // The injected 429 produced a retried step: two headers under one step.
    const retried = rowsOf(rows, "request/header").filter(
      (row) => extractEnvelope(row.meta_json)?.step === 1
    );
    expect(retried).toHaveLength(2);
    const retryMeta = readLoopRetryMeta(rowsOf(rows, "loop/retry")[0]!.meta_json);
    expect(retryMeta?.decision).toBe("retry");
    expect(retryMeta?.delaySource).toBe("provider");

    const report = await verifyAgentRun(dir, outcome.sessionId);
    expect(report.ledgerErrors).toEqual([]);
    expect(report.sessionChainErrors).toEqual([]);
    expect(report.unsignedRowIds).toEqual([]);
    expect(report.requests.every((request) => request.status === "reconstructed")).toBe(true);
    expect(report.ok).toBe(true);
  });

  describe("the command wiring", () => {
    interface Captured {
      readonly out: string[];
      readonly errors: string[];
      readonly failures: number[];
    }

    function programWith(): { program: Command; captured: Captured } {
      const out: string[] = [];
      const errors: string[] = [];
      const failures: number[] = [];
      const io: AgentLoopCliIo = {
        log: (line) => out.push(line),
        error: (line) => errors.push(line),
        fail: () => failures.push(1)
      };
      const program = new Command();
      program.exitOverride();
      registerAgentCommands(program, io);
      return { program, captured: { out, errors, failures } };
    }

    const run = (program: Command, argv: string[]): Promise<unknown> =>
      program.parseAsync(argv, { from: "user" });

    it("records the selected native identity and refuses another agent resuming its session", async () => {
      process.chdir(dir);
      const { program, captured } = programWith();
      await run(program, ["agent-loop", "run", "hello", "--agent", "reviewer", "--credentials-home", home, "--keep-open", "--json"]);
      expect(captured.failures).toEqual([]);
      const summary = JSON.parse(captured.out[captured.out.length - 1]!) as AgentRunSummary;
      const before = events(summary.sessionId);
      expect(JSON.parse(before.find(row => row.event_type === "session/open")!.meta_json).agentId).toBe("reviewer");
      const refused = programWith();
      await expect(run(refused.program, ["agent-loop", "run", "second", "--agent", "other", "--session", summary.sessionId, "--credentials-home", home, "--json"])).rejects.toThrow(/AGENT_MISMATCH/);
      expect(events(summary.sessionId)).toEqual(before);
      const resumed = programWith();
      await run(resumed.program, ["agent-loop", "run", "second", "--agent", "reviewer", "--session", summary.sessionId, "--credentials-home", home, "--json"]);
      expect(resumed.captured.failures).toEqual([]);
      expect(events(summary.sessionId).filter(row => row.event_type === "session/resume").map(row => JSON.parse(row.meta_json).agentId)).toEqual(["reviewer"]);
      expect((await verifyAgentRun(dir, summary.sessionId)).ok).toBe(true);
    });

    it("runs a turn from argv and reports what the log recorded", async () => {
      process.chdir(dir);
      const { program, captured } = programWith();
      await run(program, [
        "agent-loop",
        "run",
        "hello",
        "--credentials-home",
        home,
        "--fail-first",
        "1",
        "--json"
      ]);

      expect(captured.failures).toEqual([]);
      const summary = JSON.parse(captured.out[captured.out.length - 1]!) as AgentRunSummary;
      expect(summary.driverStatus).toBe("idle");
      expect(summary.steps).toBe(2);
      // A retried step, so more requests than steps — and the summary says so.
      expect(summary.requests).toBe(3);
      expect(summary.retried).toBe(1);
      expect(summary.toolCalls).toBe(1);
      expect(summary.unsignedRows).toBe(0);
      expect(summary.endings.map((ending) => ending.reason)).toEqual(["complete"]);
      // The model's words are read back out of the signed rows, not remembered.
      expect(summary.assistantText.join(" ")).toContain("stub provider");

      const { program: verifier, captured: verifyOut } = programWith();
      // P0-09: an unanchored run is NOT VERIFIED; the operator pins the monitor key recorded at creation.
      await run(verifier, ["agent-loop", "verify", summary.sessionId, "--expect-monitor", sha256Hex(workspaceKeyPem(dir, "monitor"))]);
      expect(verifyOut.failures).toEqual([]);
      expect(verifyOut.out.join("\n")).toContain(`session ${summary.sessionId}: VERIFIED`);
      const { program: unpinned, captured: unpinnedOut } = programWith();
      await run(unpinned, ["agent-loop", "verify", summary.sessionId]);
      expect(unpinnedOut.failures).toEqual([1]);
      expect(unpinnedOut.out.join("\n")).toContain("NOT VERIFIED: UNANCHORED");
      // Step 9's message, as amc verify and session verify print it, with the full key id to compare.
      expect(unpinnedOut.out.join("\n")).toContain("Ledger verification NOT ANCHORED (UNANCHORED)");
      expect(unpinnedOut.out.join("\n")).toContain(sha256Hex(workspaceKeyPem(dir, "monitor")));
    });

    it("cancels on --cancel-after and still exits with a balanced, attributed turn", async () => {
      process.chdir(dir);
      const { program, captured } = programWith();
      await run(program, [
        "agent-loop",
        "run",
        "hello",
        "--credentials-home",
        home,
        "--think-ms",
        "500",
        "--cancel-after",
        "20",
        "--json"
      ]);

      const summary = JSON.parse(captured.out[captured.out.length - 1]!) as AgentRunSummary;
      expect(summary.endings).toEqual([
        { turn: 1, reason: "cancelled", cancelCause: "user", interrupted: false }
      ]);
      expect(summary.unsignedRows).toBe(0);
      expect(captured.failures).toEqual([]);
    });

    it("attributes SIGTERM cancellation and removes the handler after shutdown", async () => {
      process.chdir(dir);
      const { program, captured } = programWith();
      const before = process.listenerCount("SIGTERM");
      let signalled = false;
      const timer = setInterval(() => {
        if (!signalled && process.listenerCount("SIGTERM") > before) {
          signalled = true;
          process.emit("SIGTERM");
        }
      }, 5);
      try {
        await run(program, ["agent-loop", "run", "hello", "--credentials-home", home, "--think-ms", "500", "--json"]);
      } finally { clearInterval(timer); }
      expect(signalled).toBe(true);
      expect(process.listenerCount("SIGTERM")).toBe(before);
      const summary = JSON.parse(captured.out.at(-1)!) as AgentRunSummary;
      expect(summary.endings).toEqual([{ turn: 1, reason: "cancelled", cancelCause: "parent", interrupted: false }]);
      const row = events(summary.sessionId).find(event => event.event_type === "loop/cancel")!;
      expect(JSON.parse(row.meta_json).requestedBy).toBe("signal:SIGTERM");
      expect(captured.failures).toEqual([]);
    });

    it("fails the CLI for a recorded budget error without changing idle driver semantics or poisoning a later successful resume", async () => {
      process.chdir(dir);
      const invoke = async (extra: string[] = []) => {
        const { program, captured } = programWith();
        await run(program, ["agent-loop", "run", "hello", "--credentials-home", home, "--json", ...extra]);
        return { captured, summary: JSON.parse(captured.out.at(-1)!) as AgentRunSummary };
      };
      // Consume real keyless model admissions first, then sign an exact cap.
      // The next fresh CLI invocation must fail before another dispatch.
      expect((await invoke()).captured.failures).toEqual([]);
      const spent = budgetUsageSnapshot(dir, "default").daily.llmRequests;
      const config = loadBudgetsConfig(dir);
      config.budgets.perAgent.default!.daily.maxLlmRequests = spent;
      writeFileSync(budgetsPath(dir), YAML.stringify(config)); signBudgetsConfig(dir);
      const denied = await invoke(["--keep-open"]);
      expect(denied.captured.failures).toEqual([1]);
      expect(denied.summary.driverStatus).toBe("idle");
      expect(denied.summary.endings.map(ending => ending.reason)).toEqual(["error"]);
      expect(denied.summary.retriesAbandoned).toBe(1);
      expect(denied.summary.assistantText).toEqual([]);
      expect(budgetUsageSnapshot(dir, "default").daily.llmRequests).toBe(spent);

      config.budgets.perAgent.default!.daily.maxLlmRequests = spent + 10;
      writeFileSync(budgetsPath(dir), YAML.stringify(config)); signBudgetsConfig(dir);
      const resumed = await invoke(["--session", denied.summary.sessionId]);
      expect(resumed.captured.failures).toEqual([]);
      expect(resumed.summary.driverStatus).toBe("idle");
      expect(resumed.summary.endings.map(ending => ending.reason)).toEqual(["error", "complete"]);
      expect(resumed.summary.assistantText.join(" ")).toContain("stub provider");
    });

    it.runIf(process.platform !== "win32")("names the credentials-home permission refusal instead of a generic composition error (P0-56)", async () => {
      process.chdir(dir);
      const secret = "p0-56-secret-value-never-printed";
      writeFileSync(join(home, ".credentials.yaml"), `AMC_P056_KEY: ${secret}\n`, { mode: 0o600 });
      chmodSync(home, 0o755);
      const { program, captured } = programWith();
      // A route that names a credential: the keyless stub no longer reads the store at all (smoke L-3).
      const failure = await run(program, ["agent-loop", "run", "hello", "--provider", "anthropic", "--model", "fixture-model",
        "--credential", "AMC_P056_KEY", "--credentials-home", home, "--json"]).then(
        () => null, (error: unknown) => error as Error & { kind?: string; mode?: number; fixCommand?: string });
      expect(failure, "the run must still be refused (fail closed)").not.toBeNull();
      expect(failure).toMatchObject({ name: "CredentialsFilePermissionsError", kind: "directory", mode: 0o755, fixCommand: `chmod 700 ${home}` });
      expect(failure!.message).toContain(home);
      expect(failure!.message).toContain(`chmod 700 ${home}`);
      expect(failure!.message).not.toContain("composition did not provide");
      expect([failure!.message, ...captured.out, ...captured.errors].join("\n")).not.toContain(secret);
      expect(captured.out).toEqual([]);
    });

    it("refuses a run it cannot compose, and names the flag that was wrong", async () => {
      process.chdir(dir);
      for (const [argv, expected] of [
        [["agent-loop", "run"], "a prompt is required"],
        [["agent-loop", "run", "hi", "--provider", "nope"], "unknown provider"],
        [["agent-loop", "run", "hi", "--provider", "anthropic"], "--model is required"],
        [["agent-loop", "run", "hi", "--max-steps", "-3"], "--max-steps"]
      ] as const) {
        const { program, captured } = programWith();
        await run(program, [...argv]);
        // Refused BEFORE anything durable exists: a rejected invocation must not
        // leave a half-opened session behind for the verifier to report.
        expect(captured.failures.length, `${argv.join(" ")} did not fail`).toBe(1);
        expect(captured.errors.join("\n")).toContain(expected);
      }
    });

    it.each([["SIGHUP", "signal:SIGHUP"], ["disconnect", "chat:gone"]] as const)(
      "losing the terminal by %s cancels the answer and releases the chat", async (event, by) => {
        process.chdir(dir);
        const { program, captured } = programWith();
        const before = new Set(process.listeners(event));
        const outputs = [process.stdout, process.stderr].map(stream => ({ stream, earlier: new Set(stream.listeners("error")) }));
        vi.stubEnv(LIVE_FRAME_ENV, "1");
        // Call just this chat's new listener. The test runner has its own connection.
        const timer = setInterval(() => {
          const lost = process.listeners(event).find(listener => !before.has(listener));
          if (lost) {
            clearInterval(timer);
            (lost as () => void)();
          }
        }, 5);
        try {
          await run(program, ["agent-loop", "run", "hello", "--credentials-home", home, "--think-ms", "500", "--keep-open", "--json"]);
        } finally {
          clearInterval(timer);
          vi.unstubAllEnvs();
          for (const { stream, earlier } of outputs) for (const fn of stream.listeners("error")) if (!earlier.has(fn)) stream.removeListener("error", fn);
        }
        expect(captured.failures).toEqual([]);
        expect(new Set(process.listeners(event))).toEqual(before);
        const summary = JSON.parse(captured.out.at(-1)!) as AgentRunSummary;
        expect(summary.endings).toEqual([{ turn: 1, reason: "cancelled", cancelCause: "user", interrupted: false }]);
        expect(summary.unsignedRows).toBe(0);
        const rows = events(summary.sessionId);
        expect(JSON.parse(rowsOf(rows, "loop/cancel")[0]!.meta_json)).toMatchObject({ requestedBy: by, phase: "running" });
        expect(rowsOf(rows, "turn/seal")).toHaveLength(1);
        expect(rows.at(-1)?.event_type).toBe("session/release");
      }
    );

    it("the first request can be checked and saved while a chat waits to continue", async () => {
      process.chdir(dir);
      const { program, captured } = programWith();
      await run(program, ["agent-loop", "run", "hello", "--credentials-home", home, "--keep-open", "--json"]);
      expect(captured.failures).toEqual([]);
      const { sessionId } = JSON.parse(captured.out.at(-1)!) as AgentRunSummary;
      const before = events(sessionId), headers = rowsOf(before, "request/header");
      expect(before.at(-1)?.event_type).toBe("session/release");
      expect(headers).toHaveLength(2);

      const { registerSessionCommands } = await import("../src/cli-session-commands.js");
      const inspect = new Command(), saved = join(home, "first.json");
      registerSessionCommands(inspect);
      const output = vi.spyOn(console, "log").mockImplementation(() => {});
      const problem = vi.spyOn(console, "error").mockImplementation(() => {});
      const exit = vi.spyOn(process, "exit").mockImplementation(code => { throw new Error("session exit " + code); });
      try {
        pinWorkspaceMonitor(dir);
        await expect(run(inspect, ["session", "replay-request", sessionId, "--json", "--out", saved])).rejects.toThrow("session exit 0");
        expect(exit).toHaveBeenCalledExactlyOnceWith(0);
        expect(problem).not.toHaveBeenCalled();
        expect(output).toHaveBeenCalledOnce();
        const first = readFileSync(saved);
        const result = JSON.parse(output.mock.calls[0]![0] as string);
        expect(result).toMatchObject({ sessionId, requests: headers.map(header => ({
          headerEventId: header.id, status: "reconstructed", bytes: expect.any(Number), inconsistencies: []
        })) });
        expect(result.requests[0]).toMatchObject({ bytes: first.length, recordedDigest: sha256Hex(first) });
        expect(events(sessionId).map(row => row.id)).toEqual(before.map(row => row.id));
      } finally {
        exit.mockRestore();
        problem.mockRestore();
        output.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  });
});
