import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "@amc/cordis";
import { Command } from "commander";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { SessionService } from "../src/session/sessionService.js";
import { readTurnEndMeta } from "../src/session/turnLifecycleMeta.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import type { HttpResponse, HttpTransport } from "../src/llm/adapter/transport.js";
import type { CredentialsService } from "../src/credentials/credentialsService.js";
import type { CredentialDescription } from "../src/credentials/credentialSources.js";
import {
  AGENT_LOOP_SEAM,
  agentLoopServices,
  type AgentLoopSeamService
} from "../src/kernel/services/agentLoopServices.js";
import {
  STUB_PROVIDER_ID,
  STUB_PROVIDER_MODEL,
  stubProviderRoute,
  stubProviderTransport
} from "../src/agent/stubProvider.js";
import { echoToolSeam } from "../src/agent/echoTool.js";
import { DEFAULT_AGENT_LOOP_CONFIG } from "../src/agent/loopTypes.js";
import { answerSteerFrame, STEER_FRAME } from "../src/agent/steerIpc.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { EvidenceEvent } from "../src/types.js";

/**
 * P3.2 stage 4 — the agent loop on the composed tree.
 *
 * Same shape as the P2.1 / P3.0 / P3.1 service tests: the value of composing a
 * capability is that a consumer declaring `inject: ["amcAgentLoop"]` stays
 * PENDING when nothing provides it, rather than dereferencing undefined the
 * first time somebody asks the agent to do something.
 *
 * The concern unique to THIS service is disposal. Unloading the fiber cancels
 * the live turn as `{kind:"disposed"}` and waits for it to close, and both
 * halves are checked — the cause, because a torn-down composition and a person
 * pressing stop are different facts, and the WAIT, because a dispose that
 * returned early would leave the last turn open and make a tidy shutdown
 * indistinguishable from a crash.
 */
const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 20));

class NoCredentials implements CredentialsService {
  resolve(): string | null {
    return null;
  }

  describe(): CredentialDescription {
    return Object.freeze({ configured: false, source: null, writable: false });
  }

  async set(): Promise<void> {
    throw new Error("not used");
  }

  async unset(): Promise<boolean> {
    throw new Error("not used");
  }
}

function serviceOn(ctx: Context): AgentLoopSeamService {
  return (ctx as unknown as Record<string, AgentLoopSeamService>)[AGENT_LOOP_SEAM.name]!;
}

describe("the agent loop on the composed tree", () => {
  let dir: string;
  let session: SessionService;
  let systemPromptEventId: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "amc-agent-seam-"));
    initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
    session = new SessionService(dir);
    session.open({
      agentId: "default",
      harnessVersion: "3.2.0",
      compositionDigest: "composition-digest",
      policyDigest: "policy-digest"
    });
    systemPromptEventId = session.recordSystemPrompt("You are terse.").eventId;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      session.close({ reason: "completed" });
    } catch {
      // Already closed, or the driver failed. Cleanup, not an assertion.
    }
    rmSync(dir, { recursive: true, force: true });
  });

  function runtimeOver(transport: HttpTransport): LlmRuntime {
    const registry = new AdapterRegistry();
    registry.register(stubProviderRoute());
    return new LlmRuntime({ session, credentials: new NoCredentials(), registry, transport });
  }

  function events(): EvidenceEvent[] {
    const ledger = openLedger(dir);
    try {
      return ledger.getAllEvents().filter((event) => event.session_id === session.sessionId);
    } finally {
      ledger.close();
    }
  }

  const route = {
    providerId: STUB_PROVIDER_ID,
    model: STUB_PROVIDER_MODEL,
    params: { max_tokens: 256, stream: true }
  };

  it("gates a consumer until an agent loop is composed", async () => {
    const ctx = new Context();
    const seen: string[] = [];
    ctx.plugin({
      name: "agent-consumer",
      inject: [AGENT_LOOP_SEAM.name],
      apply: () => {
        seen.push("applied");
      }
    });
    await settle();
    // PENDING, not "applied with an undefined service": a consumer that ran here
    // would be one that could ask an agent to act with no session behind it.
    expect(seen).toEqual([]);

    const fiber = ctx.plugin(agentLoopServices, {
      session,
      llm: runtimeOver(stubProviderTransport()),
      route,
      systemPromptEventId
    });
    await fiber.await();
    await settle();
    expect(seen).toEqual(["applied"]);
    expect(serviceOn(ctx).sessionId).toBe(session.sessionId);
    await fiber.dispose();
  });

  it("runs a multi-step, tool-calling turn through the composed service", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, {
      session,
      llm: runtimeOver(stubProviderTransport()),
      route,
      systemPromptEventId,
      tools: echoToolSeam()
    });
    await fiber.await();
    const loop = serviceOn(ctx);

    loop.followup("hello");
    await loop.whenIdle();
    await fiber.dispose();

    const rows = events();
    // The stub asks for the echo tool on the first step and answers in text on
    // the second, so this is a genuine multi-step turn — VERIFY-1, driven from
    // the composed tree rather than from a hand-built driver.
    expect(rows.filter((row) => row.event_type === "step/start")).toHaveLength(2);
    expect(rows.filter((row) => row.event_type === "tool/call")).toHaveLength(1);
    expect(rows.filter((row) => row.event_type === "tool/result")).toHaveLength(1);
    const ending = readTurnEndMeta(rows.find((row) => row.event_type === "turn/end")!.meta_json);
    expect(ending?.reason).toBe("complete");
    expect(loop.status).toBe("idle");
    expect(loop.agent.disposed).toBe(true);
    expect(() => loop.followup("late after disposal")).toThrow(/disposed/);
    // Disposing an idle driver with an empty inbox stops nothing, so it must
    // write nothing. A `loop/cancel` on every clean shutdown would make the one
    // row an auditor scans for ("was this agent stopped?") worthless.
    expect(rows.filter((row) => row.event_type === "loop/cancel")).toHaveLength(0);
  });

  it("disposal cancels the live turn as `disposed` AND waits for it to close", async () => {
    // The transport hangs until the request is aborted, and then takes a real
    // macrotask to unwind. That gap is the point: a `shutdown` that cancelled
    // without awaiting `whenIdle` would return before the turn closed, and the
    // assertions below would find an open turn.
    const hanging: HttpTransport = (request) =>
      new Promise<HttpResponse>((_resolve, reject) => {
        request.signal?.addEventListener(
          "abort",
          () => {
            setTimeout(() => {
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            }, 25);
          },
          { once: true }
        );
      });

    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, {
      session,
      llm: runtimeOver(hanging),
      route,
      systemPromptEventId
    });
    await fiber.await();
    const loop = serviceOn(ctx);

    loop.followup("hello");
    await settle();
    expect(loop.status).toBe("running");

    await fiber.dispose();

    const rows = events();
    const closer = rows.find((row) => row.event_type === "turn/end");
    expect(closer, "disposal returned before the turn was closed").toBeDefined();
    const ending = readTurnEndMeta(closer!.meta_json);
    // A LIVE cancellation with the teardown's own cause — not `interrupted`,
    // which is crash repair's word and would claim this process died.
    expect(ending?.reason).toBe("cancelled");
    expect(ending?.cancelCause).toEqual({ kind: "disposed" });
    expect(ending?.interrupted).toBe(false);
    // Balanced one level down too, and the request that was in flight settled.
    expect(rows.filter((row) => row.event_type === "step/start")).toHaveLength(1);
    expect(rows.filter((row) => row.event_type === "step/end")).toHaveLength(1);
    expect(rows.filter((row) => row.event_type === "request/failure")).toHaveLength(1);
    // Attribution survives independently of the closer: the request to stop is
    // its own signed row, written before anything unwound.
    const cancelRow = rows.find((row) => row.event_type === "loop/cancel");
    expect(cancelRow).toBeDefined();
    expect(JSON.parse(cancelRow!.meta_json).cause).toEqual({ kind: "disposed" });
  });

  it("disposal DOES cancel an idle driver that still holds queued work", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, {
      session,
      llm: runtimeOver(stubProviderTransport()),
      route,
      systemPromptEventId
    });
    await fiber.await();
    const loop = serviceOn(ctx);

    // `inject` queues model-facing context WITHOUT waking, so the driver stays
    // idle with real work committed to its inbox.
    loop.inject("context nobody will ever show the model");
    expect(loop.status).toBe("idle");
    await fiber.dispose();

    const rows = events();
    // This work IS being abandoned, so the abandonment is recorded — the other
    // half of the rule that a clean shutdown writes nothing.
    const cancelRow = rows.find((row) => row.event_type === "loop/cancel");
    expect(cancelRow, "queued work was dropped with no row saying so").toBeDefined();
    const meta = JSON.parse(cancelRow!.meta_json) as { cause: unknown; phase: string };
    expect(meta.cause).toEqual({ kind: "disposed" });
    expect(meta.phase).toBe("idle");
    // And the drop itself is a splice marked `cancelled`, not a claim: nothing
    // consumed it.
    const drop = rows
      .filter((row) => row.event_type === "loop/inbox")
      .map((row) => JSON.parse(row.meta_json) as { op: string; outcome: string | null })
      .find((inbox) => inbox.op === "cancel");
    expect(drop?.outcome).toBe("cancelled");
  });

  it("returns the driver's typed shutdown result through the composed service", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    const queued = loop.inject("pending");
    const result = await loop.shutdown();
    expect(result).toMatchObject({ state: "settled", sessionId: session.sessionId, cancelledMessageIds: [queued.messageId], unknown: [] });
    expect(() => loop.followup("late")).toThrow(/shut/i);
    await fiber.dispose();
  });

  it("reports incomplete shutdown through the composed disposal error channel", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    const result = await loop.shutdown();
    vi.spyOn(loop, "shutdown").mockResolvedValue({ ...result, state: "incomplete", errors: ["owned work is still running"] });
    await fiber.dispose();
    // Cordis records effect-disposal errors in its public logger rather than rejecting fiber.dispose().
    const errors = ctx.logger.buffer.filter(message => message.type === "error").flatMap(message => message.args).map(String).join("\n");
    expect(errors).toContain("Native driver shutdown incomplete: owned work is still running");
  });

  it("passes the loop config to the driver: a one-step cap ends a tool-calling turn at max_steps", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId,
      tools: echoToolSeam(), config: { ...DEFAULT_AGENT_LOOP_CONFIG, maxStepsPerTurn: 1 } });
    await fiber.await();
    const loop = serviceOn(ctx);
    loop.followup("hello");
    await loop.whenIdle();
    await fiber.dispose();
    const rows = events();
    expect(rows.filter((row) => row.event_type === "step/start")).toHaveLength(1);
    expect(readTurnEndMeta(rows.find((row) => row.event_type === "turn/end")!.meta_json)?.reason).toBe("max_steps");
  });

  it("steer wakes an idle driver for a turn; send without wakeup only queues", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    const steered = loop.steer("look at the README first");
    await loop.whenIdle();
    expect(events().filter((row) => row.event_type === "turn/end")).toHaveLength(1);
    const queued = loop.send("background context", "next-turn", false);
    expect(loop.status).toBe("idle");
    expect(queued.messageId).not.toBe(steered.messageId);
    const result = await loop.shutdown();
    expect(result.cancelledMessageIds).toEqual([queued.messageId]);
    await fiber.dispose();
  });

  it("refuses an invalid inbox target, records why and keeps the host usable", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    const reason = "Message refused. Choose next-step or next-turn as the inbox target.";
    try {
      expect(() => loop.send("private prompt", "unknown" as never, true)).toThrow(new RangeError(reason));
      expect(() => loop.agent.sendParts([], "__proto__" as never, false)).toThrow(new RangeError(reason));
      expect(() => loop.agent.sendAudioParts([], null as never, true)).toThrow(new RangeError(reason));
      // A JavaScript host can misroute an otherwise well-formed frame.
      const handle = { steer: (text: string) => loop.send(text, "private-target" as never, true),
        queue: (text: string) => loop.followup(text), withdraw: (id: string) => loop.agent.withdraw(id) };
      const steer = { type: STEER_FRAME, v: 1, lane: "next-step", text: "private prompt", clientRequestId: "r1" };
      expect(answerSteerFrame(handle, steer)).toMatchObject({ ok: false, refused: reason, clientRequestId: "r1" });
      expect(loop.status).toBe("idle");
      expect(loop.agent.inbox.hasPending).toBe(false);
      expect(events().filter(row => row.event_type === "loop/inbox" || row.event_type === "turn/start")).toEqual([]);
      const refusals = events().filter(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "INBOX_TARGET_REFUSED");
      expect(refusals).toHaveLength(4);
      expect(JSON.stringify(refusals)).not.toContain("private");
      for (const row of refusals) {
        expect(row.writer_sig).toMatch(/^[A-Za-z0-9+/]{86}==$/);
        expect(row.payload_sha256).toBe(sha256Hex(""));
      }
      expect(answerSteerFrame(handle, { ...steer, lane: "next-turn", text: "continue" })).toMatchObject({ ok: true });
      await loop.whenIdle();
      expect(events().filter(row => row.event_type === "turn/end")).toHaveLength(1);
    } finally {
      await fiber.dispose();
    }
    const program = new Command();
    registerSessionCommands(program);
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    await program.parseAsync(["session", "show", session.sessionId], { from: "user" });
    expect(output.mock.calls.filter(([line]) => line === reason)).toHaveLength(4);
    output.mockClear();
    await program.parseAsync(["session", "show", session.sessionId, "--json"], { from: "user" });
    const spine = JSON.parse(String(output.mock.calls[0]![0])).spine as { refusal?: string }[];
    expect(spine.filter(row => row.refusal === reason)).toHaveLength(4);
  });

  it("refuses an invalid inbox target during cancellation before it can wake another turn", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    try {
      loop.followup("cancel this turn");
      loop.cancel({ kind: "user" });
      expect(() => loop.send("must never run", null as never, true)).toThrow(RangeError);
      await loop.whenIdle();
      expect(loop.agent.inbox.hasPending).toBe(false);
      expect(events().filter(row => row.event_type === "turn/start")).toHaveLength(1);
    } finally {
      await fiber.dispose();
    }
  });

  it("moves a valid waking steer to the next turn during cancellation exactly once", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await fiber.await();
    const loop = serviceOn(ctx);
    try {
      loop.followup("cancel this turn");
      loop.cancel({ kind: "user" });
      const send = () => loop.agent.send("continue", "next-step", true, undefined, "steer-retry");
      const receipt = send();
      expect(receipt).toMatchObject({ target: "next-turn", demotedFrom: "next-step" });
      expect(send()).toEqual(receipt);
      await loop.whenIdle();
      const rows = events();
      expect(rows.filter(row => row.event_type === "turn/end").map(row => readTurnEndMeta(row.meta_json)?.reason)).toEqual(["cancelled", "complete"]);
      const inserts = rows.filter(row => row.event_type === "loop/inbox").map(row => JSON.parse(row.meta_json))
        .filter(meta => meta.op === "insert" && meta.clientRequestId === "steer-retry");
      expect(inserts).toEqual([expect.objectContaining({ target: "next-turn", demotedFrom: "next-step", messageIds: [receipt.messageId] })]);
    } finally {
      await fiber.dispose();
    }
  });

  it("reports a disposal that timed out, and an incomplete shutdown with no named error, through the disposal error channel", async () => {
    const errorsOf = (ctx: Context) => ctx.logger.buffer.filter(message => message.type === "error").flatMap(message => message.args).map(String).join("\n");
    const timedOut = new Context();
    const first = timedOut.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await first.await();
    vi.spyOn(serviceOn(timedOut).agent, "dispose").mockResolvedValue(false);
    await first.dispose();
    expect(errorsOf(timedOut)).toContain("Agent loop disposal timed out; cleanup remains unknown.");

    const silent = new Context();
    const second = silent.plugin(agentLoopServices, { session, llm: runtimeOver(stubProviderTransport()), route, systemPromptEventId });
    await second.await();
    const loop = serviceOn(silent);
    const result = await loop.shutdown();
    vi.spyOn(loop, "shutdown").mockResolvedValue({ ...result, state: "incomplete", errors: [] });
    await second.dispose();
    expect(errorsOf(silent)).toContain("Native driver shutdown incomplete: pending work remains");
  });

  it("refuses a cancellation that names no cause", async () => {
    const ctx = new Context();
    const fiber = ctx.plugin(agentLoopServices, {
      session,
      llm: runtimeOver(stubProviderTransport()),
      route,
      systemPromptEventId
    });
    await fiber.await();
    const loop = serviceOn(ctx);
    // "Who stopped this agent" is the auditor's question, and an unattributed
    // stop is refused at the door rather than signed as an anonymous one.
    expect(() => loop.cancel({ kind: "nonsense" } as never)).toThrow(/must name its cause/);
    await fiber.dispose();
  });
});
