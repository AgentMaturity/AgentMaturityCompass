/** P07 authored regressions — not executed during implementation.
 * Controlled pipes exercise SDK scheduling only, not provider work or signed evidence.
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  AMCNativeClient, AMCNativeTurn, AMCNativeInputError, AMCNativeLimitError,
  AMCNativeProcessError, AMCNativeProtocolError, AMCNativeRefusedError,
  AMC_NATIVE_EVENT_LIMITS, type AMCNativeUpdate, type AMCNativeClientOptions
} from "../src/sdk/nativeAgentClient.js";
import { AMCAgent } from "../src/sdk/amcAgent.js";
import { createAcpConnection } from "../src/acp/acpConnection.js";
import { LlmError } from "../src/llm/llmFailure.js";
import { TrustListError } from "../src/trust/trustList.js";
import { TRUST_LIST_NEXT_STEP } from "../src/session/startRefusal.js";

const processMock = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async original => ({
  ...await original<typeof import("node:child_process")>(), spawn: processMock.spawn
}));

type Frame = { jsonrpc: "2.0"; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
const update = (text: string, sessionId = "unit-session"): AMCNativeUpdate => ({
  sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
});
const notification = (event: AMCNativeUpdate): Frame => ({ jsonrpc: "2.0", method: "session/update", params: { ...event } });

class ControlledInput extends EventEmitter {
  writableLength = 0;
  writableEnded = false;
  blocked = false;
  constructor(private readonly peer: ControlledPeer) { super(); }
  write(line: string, callback?: (error?: Error | null) => void): boolean {
    if (this.writableEnded) throw new Error("write after end");
    const frame = JSON.parse(line) as Frame;
    this.peer.frames.push(frame);
    if (this.blocked) this.writableLength += Buffer.byteLength(line);
    queueMicrotask(() => { this.peer.receive(frame); callback?.(); });
    return !this.blocked;
  }
  drain(): void { this.blocked = false; this.writableLength = 0; this.emit("drain"); }
  end(): void { this.writableEnded = true; queueMicrotask(() => this.peer.finish(0, null)); }
  destroy(): void { this.writableEnded = true; }
}

class ControlledPeer extends EventEmitter {
  readonly stdin = new ControlledInput(this);
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly frames: Frame[] = [];
  readonly prompts = new Map<string, Frame>();
  readonly kill = vi.fn((signal: NodeJS.Signals) => { queueMicrotask(() => this.finish(null, signal)); return true; });
  onPrompt: ((frame: Frame) => void) | undefined;
  onLoad: ((frame: Frame) => void) | undefined;
  onNew: ((frame: Frame) => void) | undefined;
  onSteer: ((frame: Frame) => void) | undefined;
  capabilities: Record<string, unknown> = { loadSession: true, promptCapabilities: { image: false },
    _meta: { "dev.agentmaturity.amc": { releaseSession: true, executionApi: 1, lineageFork: "verified-parent-reference" } } };
  private sequence = 0;
  private ended = false;
  send(...frames: Frame[]): void { this.stdout.write(Buffer.from(frames.map(frame => JSON.stringify(frame) + "\n").join(""))); }
  reply(frame: Frame, result: unknown): void { this.send({ jsonrpc: "2.0", id: frame.id, result }); }
  finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.ended) return;
    this.ended = true; this.emit("close", code, signal); this.stdout.destroy(); this.stderr.destroy();
  }
  receive(frame: Frame): void {
    if (this.ended) return;
    const sessionId = frame.params?.sessionId as string;
    switch (frame.method) {
      case "initialize": this.reply(frame, { protocolVersion: 1,
        agentInfo: { name: "agent-maturity-compass" }, agentCapabilities: this.capabilities }); break;
      case "session/new": if (this.onNew) this.onNew(frame); else this.reply(frame, { sessionId: `controlled-${++this.sequence}` }); break;
      case "session/prompt": this.prompts.set(sessionId, frame); this.onPrompt?.(frame); break;
      case "session/cancel": {
        const active = this.prompts.get(sessionId);
        if (active) { this.prompts.delete(sessionId); this.reply(active, { stopReason: "cancelled" }); }
        break;
      }
      case "session/load": if (this.onLoad) this.onLoad(frame); else this.reply(frame, {}); break;
      case "_amc/session/release": this.reply(frame, {}); break;
      case "_amc/session/fork": this.reply(frame, { sessionId: `forked-${++this.sequence}` }); break;
      case "_amc/session/steer": this.onSteer?.(frame); break;
    }
  }
}

const clients: AMCNativeClient[] = [];
async function connect(peer = new ControlledPeer(), options: Partial<AMCNativeClientOptions> = {}) {
  processMock.spawn.mockReturnValueOnce(peer);
  const client = await AMCNativeClient.start({ workspace: process.cwd(), provider: "stub", timeoutMs: 1000, ...options });
  clients.push(client); return { peer, client };
}
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  processMock.spawn.mockReset();
});

describe("P07 bounded native turn iteration", () => {
  test("return interrupts a pending next without waiting for a peer event or inventing a result", async () => {
    const cancel = vi.fn(), turn = new AMCNativeTurn("unit-session", cancel);
    const iterator = turn[Symbol.asyncIterator](), waiting = iterator.next();
    await expect(iterator.return!()).resolves.toEqual({ done: true, value: undefined });
    await expect(waiting).resolves.toEqual({ done: true, value: undefined });
    turn.cancel(); await iterator.return!(); expect(cancel).toHaveBeenCalledTimes(1);
    expect(turn.state).toBe("cancel-requested");
    turn.finish({ stopReason: "max_tokens" });
    expect(await turn.result).toMatchObject({ stopReason: "max_tokens", verification: "not-verified" });
  });
  test("return before the first next also requests one cancellation", async () => {
    const cancel = vi.fn(), turn = new AMCNativeTurn("unit-session", cancel), iterator = turn[Symbol.asyncIterator]();
    await iterator.return!(); expect(cancel).toHaveBeenCalledTimes(1);
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
    turn.finish({ stopReason: "cancelled" }); await turn.result;
  });
  test("throw and simultaneous reads are bounded without losing the original waiter", async () => {
    const cancel = vi.fn(), turn = new AMCNativeTurn("unit-session", cancel), iterator = turn[Symbol.asyncIterator]();
    const waiting = iterator.next();
    await expect(iterator.next()).rejects.toThrow(/one native update read/i);
    turn.receive(update("first")); expect((await waiting).done).toBe(false);
    const error = new Error("consumer failure"); await expect(iterator.throw!(error)).rejects.toBe(error);
    expect(cancel).toHaveBeenCalledTimes(1); turn.finish({ stopReason: "cancelled" }); await turn.result;
  });
  test("cancel transport errors settle result rather than escaping an AbortSignal listener", async () => {
    const error = new AMCNativeProtocolError("broken input"), turn = new AMCNativeTurn("unit-session", () => { throw error; });
    expect(() => turn.cancel()).not.toThrow(); await expect(turn.result).rejects.toBe(error);
    expect(turn.state).toBe("failed");
  });
  test("retained snapshots cannot be changed through iteration or caller-owned update objects", async () => {
    const turn = new AMCNativeTurn("unit-session", vi.fn()), original = update("original");
    turn.receive(original); (original.update.content as { text: string }).text = "caller mutation";
    const iterator = turn[Symbol.asyncIterator](), item = await iterator.next();
    expect(Object.isFrozen(item.value.update.content)).toBe(true);
    expect(() => { (item.value.update.content as { text: string }).text = "iterator mutation"; }).toThrow();
    turn.finish({ stopReason: "end_turn" });
    const result = await turn.result;
    expect(result.text).toBe("original"); expect(Object.isFrozen(result.updates)).toBe(true);
    expect(result.validation.status).toBe("unavailable"); expect(result.verification).toBe("not-verified");
    expect(() => turn[Symbol.asyncIterator]()).toThrow(/one update iterator/);
    await iterator.return!();
  });
  test("an awaited result needs no iterator and retains ordered events within the exact count boundary", async () => {
    const turn = new AMCNativeTurn("unit-session", vi.fn(), { maxEvents: 2 });
    turn.receive(update("a")); turn.receive(update("b")); turn.finish({ stopReason: "end_turn" });
    expect(await turn.result).toMatchObject({ text: "ab", updates: [update("a"), update("b")] });
  });
  test("overflow is explicit and already delivered prefix remains available before the stream error", async () => {
    const turn = new AMCNativeTurn("unit-session", vi.fn(), { maxEvents: 1 });
    turn.receive(update("prefix")); expect(() => turn.receive(update("overflow"))).toThrow(AMCNativeLimitError);
    await expect(turn.result).rejects.toMatchObject({ resource: "turn-events", limit: 1 });
    const iterator = turn[Symbol.asyncIterator](); expect((await iterator.next()).value).toEqual(update("prefix"));
    await expect(iterator.next()).rejects.toBeInstanceOf(AMCNativeLimitError);
    turn.finish({ stopReason: "end_turn" }); expect(turn.state).toBe("failed");
  });
  test("byte ceilings count UTF-8 encoded updates, not JavaScript character length", async () => {
    const event = update("ગુજરાતી 🌏"), size = Buffer.byteLength(JSON.stringify(event));
    const exact = new AMCNativeTurn("unit-session", vi.fn(), { maxBytes: size });
    exact.receive(event); exact.finish({ stopReason: "end_turn" }); expect((await exact.result).text).toBe("ગુજરાતી 🌏");
    const small = new AMCNativeTurn("unit-session", vi.fn(), { maxBytes: size - 1 });
    expect(() => small.receive(event)).toThrow(AMCNativeLimitError);
    await expect(small.result).rejects.toMatchObject({ resource: "turn-bytes", limit: size - 1 });
  });
  test.each([0, -1, 1.5, NaN, Infinity, AMC_NATIVE_EVENT_LIMITS.maxEvents + 1])("rejects invalid event limit %s", value => {
    expect(() => new AMCNativeTurn("unit-session", vi.fn(), { maxEvents: value })).toThrow(AMCNativeInputError);
  });
  test.each([
    { stopReason: "success" }, { stopReason: "end_turn", _meta: [] },
    { stopReason: "end_turn", _meta: { "dev.agentmaturity.amc": "passed" } },
    { stopReason: "end_turn", _meta: { "dev.agentmaturity.amc": { validation: { status: "passed" } } } }
  ])("malformed completion cannot resolve as completed: %j", async value => {
    const turn = new AMCNativeTurn("unit-session", vi.fn());
    expect(() => turn.finish(value)).toThrow(AMCNativeProtocolError);
    await expect(turn.result).rejects.toBeInstanceOf(AMCNativeProtocolError);
  });
  test("valid operator-check failure remains independent from turn completion and verification", async () => {
    const turn = new AMCNativeTurn("unit-session", vi.fn());
    const validation = { status: "failed", turn: 1, configSha256: "a".repeat(64), checks: [{
      id: "check", title: "Operator check", status: "failed", callId: "call", exitCode: 2,
      timedOut: false, reason: "nonzero-exit", outputEventId: "output"
    }] };
    turn.finish({ stopReason: "end_turn", _meta: { "dev.agentmaturity.amc": { validation } } });
    expect(await turn.result).toMatchObject({ state: "completed", validation, verification: "not-verified" });
    validation.checks[0]!.exitCode = 0;
    expect((await turn.result).validation.checks[0]!.exitCode).toBe(2);
  });
});

describe("P07 controlled native lifecycle and transport", () => {
  test("steers only the exact active turn through the negotiated extension", async () => {
    const fixture = new ControlledPeer();
    fixture.capabilities = { _meta: { "dev.agentmaturity.amc": { executionApi: 1, steerTurn: true, steerPromptId: true } } };
    const { client, peer } = await connect(fixture);
    const session = await client.newSession(), one = session.prompt("first");
    const promptId = peer.frames.find(frame => frame.method === "session/prompt")!.id;
    expect(promptId).toBeTypeOf("number");
    const receipt = { status: "consumed", turn: 1, requestEventId: "signed-request" };
    peer.onSteer = frame => peer.reply(frame, receipt);
    await expect(one.steer("\u0000".repeat(45_000))).resolves.toMatchObject({ status: "refused", turn: null });
    await expect(one.steer("include the test")).resolves.toEqual(receipt);
    one.cancel(); await expect(one.result).resolves.toMatchObject({ stopReason: "cancelled" });
    const two = session.prompt("second");
    await expect(one.steer("late")).resolves.toMatchObject({ status: "not-consumed", turn: null });
    two.cancel(); await two.result;
    expect(peer.frames.filter(frame => frame.method === "_amc/session/steer").map(frame => frame.params)).toEqual([
      { sessionId: session.sessionId, text: "include the test", promptId }
    ]);
  });

  test("steering requires negotiated support before sending text", async () => {
    const { client, peer } = await connect(), session = await client.newSession(), turn = session.prompt("first");
    await expect(turn.steer("no extension")).rejects.toMatchObject({ code: -32601 });
    turn.cancel(); await turn.result;
    expect(peer.frames.some(frame => frame.method === "_amc/session/steer")).toBe(false);
  });

  test("rejects a malformed steer receipt and reports pending steering that cancellation drops", async () => {
    const fixture = new ControlledPeer();
    fixture.capabilities = { _meta: { "dev.agentmaturity.amc": { executionApi: 1, steerTurn: true } } };
    const { client, peer } = await connect(fixture), session = await client.newSession(), turn = session.prompt("work");
    peer.onSteer = frame => peer.reply(frame, { status: "consumed", turn: 0, requestEventId: "" });
    await expect(turn.steer("malformed receipt")).rejects.toBeInstanceOf(AMCNativeProtocolError);
    let sent: Frame | undefined;
    peer.onSteer = frame => { sent = frame; };
    const pending = turn.steer("cancel pending");
    await vi.waitFor(() => expect(sent?.params?.text).toBe("cancel pending"));
    turn.cancel(); await expect(turn.result).resolves.toMatchObject({ stopReason: "cancelled" });
    const receipt = { status: "not-consumed", turn: 1, reason: "The turn was cancelled." };
    peer.reply(sent!, receipt);
    await expect(pending).resolves.toEqual(receipt);
  });

  test("stdin backpressure preserves prompt/cancel ordering and close waits for drain", async () => {
    const { client, peer } = await connect(), first = await client.newSession(), second = await client.newSession();
    peer.stdin.blocked = true;
    const one = first.prompt("one"), two = second.prompt("two");
    one.cancel(); one.cancel(); const closing = client.close(); expect(client.close()).toBe(closing);
    expect(peer.frames.filter(frame => frame.method === "session/prompt")).toHaveLength(1);
    expect(peer.stdin.writableEnded).toBe(false); expect(client.processClosed).toBe(false);
    expect(() => first.prompt("after close")).toThrow(/closed/);
    peer.stdin.drain();
    await expect(one.result).resolves.toMatchObject({ stopReason: "cancelled" });
    await expect(two.result).resolves.toMatchObject({ stopReason: "cancelled" }); await closing;
    const sent = peer.frames.filter(frame => ["session/prompt", "session/cancel"].includes(frame.method ?? ""));
    expect(sent.map(frame => [frame.method, frame.params?.sessionId])).toEqual([
      ["session/prompt", first.sessionId], ["session/prompt", second.sessionId],
      ["session/cancel", first.sessionId], ["session/cancel", second.sessionId]
    ]);
    expect(client.processClosed).toBe(true); expect(client.processExit).toEqual({ exitCode: 0, signal: null });
  });
  test.each(["result", "error"] as const)("retires the prompt update window on the %s reader frame", async kind => {
    const { client, peer } = await connect(), session = await client.newSession();
    peer.onPrompt = frame => peer.send({ jsonrpc: "2.0", id: frame.id,
      ...(kind === "result" ? { result: { stopReason: "end_turn" } }
        : { error: { code: -32007, message: "signed refusal remains exact", data: { reason: "signed-policy" } } })
    }, notification(update("late output", session.sessionId)));
    const turn = session.prompt("prompt");
    if (kind === "result") await expect(turn.result).rejects.toBeInstanceOf(AMCNativeProtocolError);
    else await expect(turn.result).rejects.toMatchObject({ code: -32007, message: "signed refusal remains exact", data: { reason: "signed-policy" } });
    await client.close(); expect(client.state).toBe("failed"); expect(client.processClosed).toBe(true);
  });
  test("return after the reader retired a prompt does not emit a stale session cancellation", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    peer.onPrompt = frame => peer.send(notification(update("last", session.sessionId)),
      { jsonrpc: "2.0", id: frame.id, result: { stopReason: "end_turn" } });
    const turn = session.prompt("prompt"), iterator = turn[Symbol.asyncIterator]();
    await iterator.next(); await iterator.return!(); await turn.result;
    expect(peer.frames.filter(frame => frame.method === "session/cancel")).toEqual([]);
  });
  test("released handles cannot regain authority when the same client resumes the ID", async () => {
    const { client, peer } = await connect(), original = await client.newSession();
    const releasing = original.release(); expect(original.release()).toBe(releasing); expect(original.lifecycle).toBe("releasing");
    await releasing; expect(original.lifecycle).toBe("released");
    const resumed = await client.resumeSession(original.sessionId); expect(resumed.lifecycle).toBe("accepted");
    expect(() => original.prompt("stale handle")).toThrow(/has been released/);
    await expect(original.closeAndVerify()).rejects.toThrow(/has been released/);
    await original.release(); expect(peer.frames.filter(frame => frame.method === "_amc/session/release")).toHaveLength(1);
    peer.onPrompt = frame => peer.reply(frame, { stopReason: "end_turn" });
    expect((await resumed.prompt("new handle").result).verification).toBe("not-verified");
  });
  test("resume returns the ACP workspace notice as read-only session metadata", async () => {
    const { client, peer } = await connect();
    peer.onLoad = frame => peer.reply(frame, { _meta: { "dev.agentmaturity.amc": { orphanSessions: { count: 1, sessionIds: ["other-session"] } } } });
    const resumed = await client.resumeSession("resumed");
    expect(resumed.orphanSessions).toEqual({ count: 1, sessionIds: ["other-session"] });
    expect(Object.isFrozen(resumed.orphanSessions?.sessionIds)).toBe(true);
  });
  test("new session exposes the ACP workspace notice on the existing read-only field", async () => {
    const { client, peer } = await connect();
    const orphanSessions = { count: 1, sessionIds: ["older-session"] };
    peer.onNew = frame => peer.reply(frame, { sessionId: "new-session", _meta: { "dev.agentmaturity.amc": { orphanSessions } } });
    const session = await client.newSession();
    expect(session.orphanSessions).toEqual(orphanSessions);
    expect(Object.isFrozen(session.orphanSessions?.sessionIds)).toBe(true);
  });
  test("malformed resume notice fails the peer before publishing a live handle", async () => {
    const { client, peer } = await connect();
    peer.onLoad = frame => peer.reply(frame, { _meta: { "dev.agentmaturity.amc": { orphanSessions: { count: 2, sessionIds: ["only-one"] } } } });
    await expect(client.resumeSession("resumed")).rejects.toBeInstanceOf(AMCNativeProtocolError);
    await client.close();
    expect(client.state).toBe("failed");
    expect(client.processClosed).toBe(true);
  });
  test("a session reply arriving during close cannot resurrect a usable handle", async () => {
    const { client } = await connect();
    const pending = client.newSession(), closing = client.close();
    await expect(pending).rejects.toThrow(/closed/); await closing;
    expect(client.processClosed).toBe(true); expect(client.state).toBe("closed");
  });
  test("event flood fails the client with a typed limit rather than truncating a successful result", async () => {
    const { client, peer } = await connect(undefined, { eventBuffer: { maxEvents: 1 } }), session = await client.newSession();
    peer.onPrompt = frame => peer.send(notification(update("one", session.sessionId)), notification(update("two", session.sessionId)),
      { jsonrpc: "2.0", id: frame.id, result: { stopReason: "end_turn" } });
    await expect(session.prompt("prompt").result).rejects.toMatchObject({ resource: "turn-events", limit: 1 });
    await client.close(); expect(client.processClosed).toBe(true);
  });
  test("history has the same event ceiling and never becomes new turn output", async () => {
    const { client, peer } = await connect(undefined, { eventBuffer: { maxEvents: 1 } });
    peer.onLoad = frame => peer.send(notification(update("old1", "resuming")), notification(update("old2", "resuming")),
      { jsonrpc: "2.0", id: frame.id, result: {} });
    await expect(client.resumeSession("resuming")).rejects.toMatchObject({ resource: "history-events", limit: 1 });
    await client.close(); expect(client.state).toBe("failed");
  });
  test("close-event crash details reject the pending result without manufacturing verification", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    const turn = session.prompt("prompt"), iterator = turn[Symbol.asyncIterator](), reading = iterator.next();
    peer.finish(17, null);
    await expect(turn.result).rejects.toBeInstanceOf(AMCNativeProcessError);
    await expect(reading).rejects.toMatchObject({ exitCode: 17, signal: null });
    expect(client.processClosed).toBe(true); expect(client.processExit).toEqual({ exitCode: 17, signal: null });
  });
  test("split UTF-8 is preserved and malformed bytes are refused instead of replacement-decoded", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    peer.onPrompt = frame => {
      const bytes = Buffer.from(JSON.stringify(notification(update("🌏", session.sessionId))) + "\n");
      const at = bytes.indexOf(Buffer.from("🌏")) + 1;
      peer.stdout.write(bytes.subarray(0, at)); peer.stdout.write(bytes.subarray(at)); peer.reply(frame, { stopReason: "end_turn" });
    };
    expect((await session.prompt("valid").result).text).toBe("🌏");
    peer.onPrompt = () => {
      const bytes = Buffer.from(JSON.stringify(notification(update("x", session.sessionId))) + "\n");
      bytes[bytes.indexOf(Buffer.from('"x"')) + 1] = 0xff; peer.stdout.write(bytes);
    };
    await expect(session.prompt("invalid").result).rejects.toThrow(/invalid or uncorrelated/);
  });
  test("oversized local input leaves the existing client and prompt slot usable", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    await expect(session.prompt("x".repeat(262144)).result).rejects.toThrow(/ACP ingress frame limit/);
    expect(peer.frames.some(frame => frame.method === "session/prompt")).toBe(false);
    peer.onPrompt = frame => peer.reply(frame, { stopReason: "end_turn" });
    expect((await session.prompt("still usable").result).verification).toBe("not-verified");
  });
  test("AMCAgent exposes explicit native startup without a bridge lease or default provider", async () => {
    const peer = new ControlledPeer(); processMock.spawn.mockReturnValueOnce(peer);
    const client = await AMCAgent.startNative({ workspace: process.cwd(), provider: "stub" }); clients.push(client);
    expect(await client.newSession()).toMatchObject({ state: "accepted" });
    const count = processMock.spawn.mock.calls.length;
    await expect(AMCAgent.startNative({ workspace: process.cwd(), provider: "" })).rejects.toBeInstanceOf(AMCNativeInputError);
    expect(processMock.spawn.mock.calls).toHaveLength(count);
  });
  test("allowUnconfinedShell: true adds --unsafe-unconfined-shell to the spawned amc acp argv; false or absent does not", async () => {
    for (const allowUnconfinedShell of [true, false, undefined]) {
      await connect(new ControlledPeer(), { command: ["fixture-node", "fixture-cli.js"],
        ...(allowUnconfinedShell === undefined ? {} : { allowUnconfinedShell }) });
    }
    expect(processMock.spawn.mock.calls.map(([executable, argv]) => [executable, argv])).toEqual([
      // The SDK always forwards its provider-wait ceiling (SH-PROVIDERS skeptic fix): its prompt deadline is invisible to the child.
      ["fixture-node", ["fixture-cli.js", "acp", "--provider", "stub", "--retry-max-provider-delay", "10000", "--unsafe-unconfined-shell"]],
      ["fixture-node", ["fixture-cli.js", "acp", "--provider", "stub", "--retry-max-provider-delay", "10000"]],
      ["fixture-node", ["fixture-cli.js", "acp", "--provider", "stub", "--retry-max-provider-delay", "10000"]]
    ]);
  });
  test("several reviewed MCP configs reach amc acp in order, each with its own pin (WP21c)", async () => {
    await connect(new ControlledPeer(), { command: ["fixture-node", "fixture-cli.js"],
      mcpConfig: ["first.json", "second.json"], mcpConfigSha256: ["a".repeat(64), "b".repeat(64)] });
    await connect(new ControlledPeer(), { command: ["fixture-node", "fixture-cli.js"], mcpConfig: "only.json" });
    expect(processMock.spawn.mock.calls.map(([, argv]) => argv)).toEqual([
      ["fixture-cli.js", "acp", "--provider", "stub", "--retry-max-provider-delay", "10000", "--mcp-config", "first.json", "--mcp-config-sha256", "a".repeat(64),
        "--mcp-config", "second.json", "--mcp-config-sha256", "b".repeat(64)],
      ["fixture-cli.js", "acp", "--provider", "stub", "--retry-max-provider-delay", "10000", "--mcp-config", "only.json"]
    ]);
  });
  test.each([
    [{ mcpConfig: ["first.json", "second.json"], mcpConfigSha256: ["a".repeat(64)] }],
    [{ mcpConfigSha256: "a".repeat(64) }],
    [{ mcpConfig: [] as string[] }],
    [{ mcpConfig: ["first.json", ""] }],
    [{ mcpConfig: ["bad\0.json"] }],
    [{ mcpConfig: [7] as unknown as string[] }]
  ])("unpaired or malformed MCP configs are refused before spawn: %j", async options => {
    await expect(AMCNativeClient.start({ workspace: process.cwd(), provider: "stub", ...options })).rejects.toBeInstanceOf(AMCNativeInputError);
    expect(processMock.spawn).not.toHaveBeenCalled();
  });
  test("invalid validation IDs are rejected before spawn, not coerced into CLI flags", async () => {
    await expect(AMCNativeClient.start({ workspace: process.cwd(), provider: "stub", validationConfig: "checks.json",
      validate: [7] as unknown as readonly string[] })).rejects.toBeInstanceOf(AMCNativeInputError);
    expect(processMock.spawn).not.toHaveBeenCalled();
  });
  test("invalid signals and timer overflow are refused before starting a child", async () => {
    await expect(AMCNativeClient.start({ workspace: process.cwd(), provider: "stub",
      startupSignal: { aborted: false } as AbortSignal })).rejects.toBeInstanceOf(AMCNativeInputError);
    await expect(AMCNativeClient.start({ workspace: process.cwd(), provider: "stub", timeoutMs: 2_147_483_648 }))
      .rejects.toBeInstanceOf(AMCNativeInputError);
    expect(processMock.spawn).not.toHaveBeenCalled();
  });
  test("prompt signal validation does not strand an active slot", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    expect(() => session.prompt("invalid", { signal: { aborted: false } as AbortSignal })).toThrow(AMCNativeInputError);
    peer.onPrompt = frame => peer.reply(frame, { stopReason: "end_turn" });
    expect((await session.prompt("usable").result).verification).toBe("not-verified");
  });
  test("a server refusal preserves its original code, message and data", async () => {
    const { client, peer } = await connect(), session = await client.newSession();
    peer.onPrompt = frame => peer.send({ jsonrpc: "2.0", id: frame.id,
      error: { code: -32019, message: "Operator policy refused this request", data: { reason: "policy-digest" } } });
    const turn = session.prompt("refused");
    await expect(turn.result).rejects.toBeInstanceOf(AMCNativeRefusedError);
    await expect(turn.result).rejects.toMatchObject({ code: -32019, message: "Operator policy refused this request", data: { reason: "policy-digest" } });
    expect(client.state).toBe("open");
  });
});

describe("P0-06 SDK native-shell warning delivery", () => {
  // Independent public warning bytes, not an expectation derived from the formatter.
  const warning = "WARNING: the native shell is UNCONFINED on darwin (opt-in: cli-flag). Commands run with your full user rights: files outside the workspace, ~/.ssh and the network are reachable. Receipts record enforcement: none." + "\n";
  afterEach(() => { vi.restoreAllMocks(); });

  test("forwards the complete canonical warning across every byte split", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { peer } = await connect();
    const bytes = Buffer.from(warning, "utf8");
    for (let split = 0; split < bytes.length; split++) {
      peer.stderr.write(bytes.subarray(0, split));
      expect(output).toHaveBeenCalledTimes(split);
      peer.stderr.write(bytes.subarray(split));
      expect(output).toHaveBeenCalledTimes(split + 1);
      expect(output).toHaveBeenLastCalledWith(warning);
    }
  });

  test("does not infer an unconfined warning from an explicit option and a quiet child", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { client, peer } = await connect(new ControlledPeer(), { allowUnconfinedShell: true });
    const session = await client.newSession();
    peer.onPrompt = frame => {
      peer.send(notification(update("ordinary reply", session.sessionId)));
      peer.reply(frame, { stopReason: "end_turn" });
    };
    expect((await session.prompt("hello").result).text).toBe("ordinary reply");
    expect(output).not.toHaveBeenCalled();
    expect(client.state).toBe("open");
  });

  test("does not forward a warning without its newline, including at child closure", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { client, peer } = await connect();
    peer.stderr.write(warning.slice(0, -1));
    expect(output).not.toHaveBeenCalled();
    await client.close();
    expect(output).not.toHaveBeenCalled();
  });

  test("discards unrelated diagnostics and contaminated warning lines without copying their bytes", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { peer } = await connect();
    const line = warning.slice(0, -1);
    for (const diagnostic of ["synthetic-provider-secret", "prefix " + line, line + " suffix",
      line + "\r", line.replace("cli-flag", "sdk-option"), line.replace("darwin", "linux")]) {
      peer.stderr.write(diagnostic + "\n");
    }
    peer.stderr.write(Buffer.from([255, 10]));
    expect(output).not.toHaveBeenCalled();
    peer.stderr.write("synthetic-before\n" + warning + "synthetic-after\n");
    expect(output.mock.calls).toEqual([[warning]]);
  });

  test("skips an overlong diagnostic line and recognizes the next exact line", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { peer } = await connect();
    peer.stderr.write(Buffer.alloc(128 * 1024, 120));
    peer.stderr.write(warning); // Still inside the unrelated line until this newline.
    expect(output).not.toHaveBeenCalled();
    peer.stderr.write(warning);
    expect(output.mock.calls).toEqual([[warning]]);
  });

  test("forwards each actual session warning rather than suppressing later sessions", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { client, peer } = await connect(new ControlledPeer(), { allowUnconfinedShell: true });
    const receive = peer.receive.bind(peer);
    peer.receive = frame => {
      if (frame.method === "session/new") peer.stderr.write(warning);
      receive(frame);
    };
    const first = await client.newSession(), second = await client.newSession();
    expect(first.sessionId).not.toBe(second.sessionId);
    expect(output.mock.calls).toEqual([[warning], [warning]]);
  });

  test("fails through the existing client lifecycle if the operator warning write throws", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => { throw new Error("synthetic output failure"); });
    const { client, peer } = await connect();
    expect(() => peer.stderr.write(warning)).not.toThrow();
    expect(client.state).toBe("failed");
    await expect(client.newSession()).rejects.toThrow("native shell warning output failed");
    await client.close();
  });

  test("operator stderr backpressure queues the warning and keeps the session up", async () => {
    // write() returning false means the bytes are queued, not lost: a healthy client must not fail on it.
    const output = vi.spyOn(process.stderr, "write").mockReturnValue(false);
    const { client, peer } = await connect(new ControlledPeer());
    peer.stderr.write(warning + warning);
    expect(output.mock.calls).toEqual([[warning], [warning]]);
    expect(client.state).toBe("open");
    const session = await client.newSession();
    expect(session.sessionId).toBeTruthy(); expect(client.state).toBe("open");
    await client.close();
  });
});

describe("P2-13 execution verbs on the TypeScript SDK", () => {
  const execution = (sessionId: string) => ({ sessionId, receiptStates: [], recheckFailures: [],
    phases: { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "succeeded", "evidence-verification": "pending" } });

  test.each([
    ["no execution API", { loadSession: true, _meta: { "dev.agentmaturity.amc": { releaseSession: true } } }],
    ["another execution API version", { _meta: { "dev.agentmaturity.amc": { executionApi: 2 } } }]
  ])("start refuses a runtime with %s, before any session", async (_case, capabilities) => {
    const peer = new ControlledPeer(); peer.capabilities = capabilities;
    processMock.spawn.mockReturnValueOnce(peer);
    await expect(AMCNativeClient.start({ workspace: process.cwd(), provider: "stub", timeoutMs: 1000 })).rejects.toThrow("does not speak execution API v1");
    expect(peer.frames.map(frame => frame.method)).toEqual(["initialize"]);
  });

  test("a turn result carries the runtime's phases, and a malformed status fails the connection", async () => {
    const { peer, client } = await connect();
    const session = await client.newSession();
    peer.onPrompt = frame => peer.reply(frame, { stopReason: "end_turn", _meta: { "dev.agentmaturity.amc": { execution: execution(session.sessionId) } } });
    expect((await session.prompt("hello").result).execution).toEqual(execution(session.sessionId));
    peer.onPrompt = frame => peer.reply(frame, { stopReason: "end_turn", _meta: { "dev.agentmaturity.amc": { execution: { ...execution(session.sessionId), extra: true } } } });
    await expect(session.prompt("again").result).rejects.toThrow("invalid execution metadata");
    expect(client.state).toBe("failed");
  });

  test("forkSession sends the lineage fork for the named parent and owns the child; an unadvertised runtime is refused", async () => {
    const { peer, client } = await connect();
    const parent = await client.newSession();
    const child = await client.forkSession(parent.sessionId);
    expect(peer.frames.find(frame => frame.method === "_amc/session/fork")?.params).toEqual({ sessionId: parent.sessionId, cwd: client.workspace, mcpServers: [] });
    expect(child.sessionId).toMatch(/^forked-/);
    await expect(client.forkSession(" ")).rejects.toBeInstanceOf(AMCNativeInputError);
    const plain = new ControlledPeer(); plain.capabilities = { _meta: { "dev.agentmaturity.amc": { executionApi: 1 } } };
    const other = await connect(plain);
    await expect(other.client.forkSession(parent.sessionId)).rejects.toBeInstanceOf(AMCNativeRefusedError);
  });

  test("a session start refused for evidence integrity reaches the SDK caller with its code and next step, never its findings", async () => {
    // The frame the real ACP server writes for that refusal (src/acp/acpConnection.ts), handed to the SDK's peer.
    const written: Frame[] = [];
    const acp = createAcpConnection({ write: frame => { written.push(JSON.parse(frame.toString("utf8")) as Frame); }, handlers: { notification: () => {},
      request: async () => { throw new LlmError("Native session start refused: existing history failed authentication. First failure: Event private-row writer signature invalid.", "AMC_EVIDENCE_INTEGRITY"); } } });
    acp.ingest(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} }) + "\n"));
    await new Promise<void>(resolve => setImmediate(resolve)); acp.close();
    const { client, peer } = await connect();
    peer.onNew = frame => peer.send({ jsonrpc: "2.0", id: frame.id, error: written[0]!.error });
    const refused = client.newSession();
    await expect(refused).rejects.toBeInstanceOf(AMCNativeRefusedError);
    await expect(refused).rejects.toMatchObject({ code: -32603, data: { code: "AMC_EVIDENCE_INTEGRITY" },
      message: "Workspace evidence failed verification, so AMC refused; run amc verify in the workspace to see every finding" });
    expect(client.state).toBe("open");
  });

  test("a session start refused by an unusable AMC home trust list reaches the SDK caller with its code and the renewal step, never the path", async () => {
    const written: Frame[] = [];
    const acp = createAcpConnection({ write: frame => { written.push(JSON.parse(frame.toString("utf8")) as Frame); }, handlers: { notification: () => {},
      request: async () => { throw new TrustListError("TRUST_LIST_EXPIRED", "list \"acme\" expired at 2026-01-01T00:00:00.000Z"); } } });
    acp.ingest(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} }) + "\n"));
    await new Promise<void>(resolve => setImmediate(resolve)); acp.close();
    const { client, peer } = await connect();
    peer.onNew = frame => peer.send({ jsonrpc: "2.0", id: frame.id, error: written[0]!.error });
    await expect(client.newSession()).rejects.toMatchObject({ code: -32603, data: { code: "TRUST_LIST_EXPIRED" },
      message: `The AMC home trust list on this machine cannot be used (TRUST_LIST_EXPIRED), so AMC refused. ${TRUST_LIST_NEXT_STEP}` });
  });

  test("dispose releases each idle writer before closing the process", async () => {
    const { peer, client } = await connect();
    const one = await client.newSession(), two = await client.newSession();
    await client.dispose();
    expect(peer.frames.filter(frame => frame.method === "_amc/session/release").map(frame => frame.params?.sessionId)).toEqual([one.sessionId, two.sessionId]);
    expect(client.processClosed).toBe(true);
  });

  test("approve refuses malformed decisions before anything runs", async () => {
    const { client } = await connect();
    for (const bad of [{ approvalRequestId: "--mode", reason: "r", username: "u", roles: ["APPROVER"] },
      { approvalRequestId: "apr_1", reason: "r", username: "u", roles: ["APPROVER,OWNER"] },
      { approvalRequestId: "apr_1", reason: " ", username: "u", roles: ["APPROVER"] },
      { approvalRequestId: "apr_1", reason: "r", username: "u", roles: ["APPROVER"], mode: "auto" as never }]) {
      await expect(client.approve(bad)).rejects.toBeInstanceOf(AMCNativeInputError);
    }
    expect(processMock.spawn).toHaveBeenCalledTimes(1);
  });
});
