import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { createAcpAgent, type AcpAgent } from "../src/acp/acpAgentServer.js";
import { checkAcpDefinition } from "../src/acp/acpSchema.js";
import type { AgentPromptResult, AgentSession } from "../src/agent/agentSession.js";
import { busyWords, RECORDS_BUSY } from "../src/ledger/recordsBusy.js";
import type { EvidenceEvent } from "../src/types.js";

/**
 * The ACP agent, driven the way a client drives it: bytes in, frames out.
 *
 * The AgentSession is a controllable stub here rather than a real driver. That
 * is deliberate — these tests are about the PROTOCOL (handshake order, refusals,
 * cancellation while a prompt is in flight, what reaches the wire), and a real
 * model turn cannot be paused mid-flight to deliver a cancel. The real driver is
 * covered by tests/agentSessionMultiTurn.test.ts.
 *
 * The last test is the one that keeps the rest honest: every frame this agent
 * emits is validated against the VENDORED SCHEMA. A hand-built response that
 * merely looks right would pass every other assertion in this file.
 */

const dirs: string[] = [];
const agents: AcpAgent[] = [];

interface Harness {
  readonly agent: AcpAgent;
  readonly workspace: string;
  readonly sent: Record<string, unknown>[];
  send(message: Record<string, unknown>): void;
  /** Resolve the pending stub prompt. */
  finish(result: AgentPromptResult): void;
  readonly cancels: string[];
}

/** A session whose prompt resolves only when the test says so. */
function stubSession(sessionId: string, cancels: string[], pending: { resolve?: (r: AgentPromptResult) => void }): AgentSession {
  return {
    sessionId,
    prompt: () => new Promise<AgentPromptResult>((resolve) => { pending.resolve = resolve; }),
    cancel: (_cause, by) => {
      cancels.push(by);
      if (by === "acp-shutdown") pending.resolve?.({ ok: false, reason: "cancelled" });
    },
    readEvents: (): readonly EvidenceEvent[] => [],
    close: () => undefined
  };
}

function harness(orphanSessions?: AgentSession["orphanSessions"]): Harness {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "acp-protocol-fixture-passphrase");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-acp-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });

  const sent: Record<string, unknown>[] = [];
  const cancels: string[] = [];
  const pending: { resolve?: (r: AgentPromptResult) => void } = {};

  const agent = createAcpAgent({
    workspace: dir,
    agentId: "default",
    write: (frame) => {
      for (const line of frame.toString("utf8").split("\n")) {
        if (line.length > 0) sent.push(JSON.parse(line) as Record<string, unknown>);
      }
    },
    sessionFactory: ({ sessionId }) => ({ ...stubSession(sessionId, cancels, pending), ...(orphanSessions === undefined ? {} : { orphanSessions }) })
  });
  agents.push(agent);

  return {
    agent,
    workspace: dir,
    sent,
    cancels,
    send: (message) => agent.connection.ingest(Buffer.from(`${JSON.stringify(message)}\n`, "utf8")),
    finish: (result) => pending.resolve?.(result)
  };
}

/** Let the launched (never awaited) handlers settle. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

const replyTo = (sent: readonly Record<string, unknown>[], id: unknown) =>
  sent.find((m) => m["id"] === id);
const errorOf = (m: Record<string, unknown> | undefined) => m?.["error"] as { code: number; message: string };
const resultOf = (m: Record<string, unknown> | undefined) => m?.["result"] as Record<string, unknown>;

/** Wait for the reply to request `id` (bounded), instead of a fixed pause that a loaded full-suite run can outlast. */
async function replied(h: Harness, id: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (replyTo(h.sent, id) === undefined) {
    if (Date.now() > deadline) throw new Error(`no reply to request ${id} within ${timeoutMs} ms`);
    await settle();
  }
}

async function initialized(orphanSessions?: AgentSession["orphanSessions"]): Promise<Harness> {
  const h = harness(orphanSessions);
  h.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
  await replied(h, 0);
  return h;
}

afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("the handshake", () => {
  it("declares only what it can honour", async () => {
    const h = await initialized();
    const result = resultOf(replyTo(h.sent, 0));
    expect(result["protocolVersion"]).toBe(1);

    const capabilities = result["agentCapabilities"] as Record<string, unknown>;
    // This fixture supplies no verified resume factory, so loading must not
    // be advertised merely because the production host can compose it.
    expect(capabilities["loadSession"]).toBe(false);
    // Absent is normatively unsupported: none of these has a handler.
    for (const never of ["sessionCapabilities", "mcpCapabilities"]) {
      expect(result[never]).toBeUndefined();
    }
    expect(result["authMethods"]).toEqual([]);
  });

  it("refuses session work before initialize, and says which problem it is", async () => {
    const h = harness();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await settle();
    // -32002, not -32601. The method exists; reporting method-not-found would
    // send a client hunting a capability problem it does not have.
    expect(errorOf(replyTo(h.sent, 1)).code).toBe(-32002);
  });

  it("answers an unimplemented method rather than dropping it", async () => {
    const h = await initialized();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/load", params: {} });
    await settle();
    expect(errorOf(replyTo(h.sent, 1)).code).toBe(-32601);
  });
});

describe("session/new", () => {
  it("returns an isolated workspace session notice with the new identity", async () => {
    const orphanSessions = { count: 1, sessionIds: ["older-session"] };
    const h = await initialized(orphanSessions);
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await replied(h, 1);
    expect(resultOf(replyTo(h.sent, 1))).toMatchObject({ sessionId: expect.any(String),
      _meta: { "dev.agentmaturity.amc": { orphanSessions } } });
  });

  it("opens a session", async () => {
    const h = await initialized();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await settle();
    expect(resultOf(replyTo(h.sent, 1))["sessionId"]).toBeTypeOf("string");
  });

  it("refuses a different workspace rather than silently running under the launch directory", async () => {
    const h = await initialized();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: join(h.workspace, "other-root"), mcpServers: [] } });
    await settle();
    expect(errorOf(replyTo(h.sent, 1))).toMatchObject({ code: -32602 });
    expect(errorOf(replyTo(h.sent, 1)).message).toContain("workspace is fixed");
    expect(replyTo(h.sent, 1)?.["result"]).toBeUndefined();
  });

  it("starts a chat without the servers of the client, and says which ones it left out", async () => {
    const h = await initialized();
    h.send({
      jsonrpc: "2.0", id: 1, method: "session/new",
      params: { cwd: h.workspace, mcpServers: [{ name: "github", command: "private-program", args: ["private-word"], env: [{ name: "KEY", value: "private-key" }] }] }
    });
    await replied(h, 1);
    await settle();
    expect(resultOf(replyTo(h.sent, 1))).toMatchObject({ sessionId: expect.any(String), _meta: { "dev.agentmaturity.amc": { serversLeftOut: ["github"] } } });
    const said = JSON.stringify(h.sent);
    expect(said).toContain("AMC did not start 1 server of your editor: `github`.");
    expect(said).not.toContain("private-");
  });

  it("refuses params the schema rejects", async () => {
    const h = await initialized();
    // `cwd` is required by the vendored schema.
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { mcpServers: [] } });
    await settle();
    expect(errorOf(replyTo(h.sent, 1)).code).toBe(-32602);
    expect(errorOf(replyTo(h.sent, 1)).message).toContain("cwd");
  });
});

describe("a JSONL workspace admits one session writer (P0-58)", () => {
  it("refuses a second session up front with a typed reason", async () => {
    vi.stubEnv("AMC_SESSION_STORE", "jsonl");
    const h = await initialized();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await replied(h, 1);
    const first = resultOf(replyTo(h.sent, 1))["sessionId"] as string;
    expect(first).toBeTypeOf("string");
    h.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await replied(h, 2);
    const refused = replyTo(h.sent, 2)?.["error"] as { code: number; message: string; data?: { reason?: string } };
    expect(refused).toMatchObject({ code: -32602, data: { reason: "SESSION_STORE_SINGLE_WRITER" } });
    expect(refused.message).toMatch(/JSONL.*one session writer/);
    expect(replyTo(h.sent, 2)?.["result"]).toBeUndefined();
  });

  it("still opens several sessions on the default SQLite store", async () => {
    const h = await initialized();
    for (const id of [1, 2]) h.send({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await replied(h, 1); await replied(h, 2);
    expect(resultOf(replyTo(h.sent, 2))["sessionId"]).toBeTypeOf("string");
  });
});

describe("session/prompt and cancellation", () => {
  async function promptingHarness(): Promise<{ h: Harness; sessionId: string }> {
    const h = await initialized();
    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: h.workspace, mcpServers: [] } });
    await settle();
    return { h, sessionId: resultOf(replyTo(h.sent, 1))["sessionId"] as string };
  }

  it("returns a stop reason when the turn completes", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({
      jsonrpc: "2.0", id: 2, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "hello" }] }
    });
    await settle();
    h.finish({ ok: true, text: "hi", status: "idle", validation: { status: "not-requested", turn: null, configSha256: null, checks: [] } });
    await settle();
    expect(resultOf(replyTo(h.sent, 2))["stopReason"]).toBe("end_turn");
  });

  it("processes a cancel WHILE the prompt is still running", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({
      jsonrpc: "2.0", id: 2, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "long" }] }
    });
    await settle();
    expect(replyTo(h.sent, 2)).toBeUndefined();

    // The whole reason nothing on the read path is awaited. If reading waited on
    // the handler, this could not arrive until the prompt it cancels finished.
    h.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    await settle();
    expect(h.cancels).toEqual(["acp-client"]);

    // The request is still answered. Dropping it would leave the client waiting
    // forever, which is the failure this wire exists to avoid.
    h.finish({ ok: false, reason: "cancelled" });
    await settle();
    expect(resultOf(replyTo(h.sent, 2))["stopReason"]).toBe("cancelled");
  });

  it("ignores a cancel for a session with nothing running", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    await settle();
    // Cancelling pre-emptively would kill a turn the client never asked to stop.
    expect(h.cancels).toEqual([]);
  });

  it.each([
    ["AMC_NATIVE_BUDGET_REFUSED", "the turn did not complete"],
    [RECORDS_BUSY, busyWords(RECORDS_BUSY)]
  ])("names %s in the error data of a failed turn, and says what a person can do about it (P0-59)", async (code, message) => {
    const { h, sessionId } = await promptingHarness();
    h.send({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "hi" }] } });
    await settle();
    h.finish({ ok: false, reason: "signed turn 1 ended error; idle is not successful completion", failureCodes: [code] });
    await replied(h, 2);
    expect(replyTo(h.sent, 2)?.["error"]).toMatchObject({ code: -32603, message, data: { reason: expect.stringContaining("ended error"), failureCodes: [code] } });
  });

  it("names a protected-data refusal's reason, processor and purpose as recorded, never the content (P2-02)", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "hi" }] } });
    await settle();
    h.finish({ ok: false, reason: "signed turn 1 ended error; idle is not successful completion", failureCodes: ["DATA_FLOW_REFUSED"],
      dataFlow: { reason: "class_not_permitted", processorId: "proc-clinic", purposeId: "triage" } });
    await replied(h, 2);
    expect(replyTo(h.sent, 2)?.["error"]).toMatchObject({ code: -32603, message: "the turn did not complete",
      data: { failureCodes: ["DATA_FLOW_REFUSED"], dataFlow: { reason: "class_not_permitted", processorId: "proc-clinic", purposeId: "triage" } } });
  });

  it("names a residency refusal's fixed codes and channel as recorded, never its message", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "hi" }] } });
    await settle();
    h.finish({ ok: false, reason: "signed turn 1 ended error; idle is not successful completion", failureCodes: ["AMC_RESIDENCY_EGRESS_BLOCKED"],
      residency: { reason: "destination_unregistered", detail: "destination_unregistered", channel: "provider" } });
    await replied(h, 2);
    expect(replyTo(h.sent, 2)?.["error"]).toMatchObject({ code: -32603, message: "the turn did not complete", data: { failureCodes: ["AMC_RESIDENCY_EGRESS_BLOCKED"],
      residency: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", reason: "destination_unregistered", detail: "destination_unregistered", channel: "provider" } } });
  });

  it("refuses a second prompt on a session already running one", async () => {
    const { h, sessionId } = await promptingHarness();
    const body = { sessionId, prompt: [{ type: "text", text: "x" }] };
    h.send({ jsonrpc: "2.0", id: 2, method: "session/prompt", params: body });
    await settle();
    h.send({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: body });
    await settle();
    expect(errorOf(replyTo(h.sent, 3)).code).toBe(-32602);
  });

  it("refuses a prompt carrying nothing it can read", async () => {
    const { h, sessionId } = await promptingHarness();
    h.send({
      jsonrpc: "2.0", id: 2, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "image", data: "AA==", mimeType: "image/png" }] }
    });
    await settle();
    // `promptCapabilities.image` is false, so dropping the block is what the
    // handshake promised -- but answering "end_turn" over an empty prompt would
    // tell the client the agent considered something it never saw.
    expect(errorOf(replyTo(h.sent, 2)).code).toBe(-32602);
  });
});

describe("the frames it emits", () => {
  it("validates every response against the vendored schema", async () => {
    const { h, sessionId } = await (async () => {
      const started = await initialized();
      started.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: started.workspace, mcpServers: [] } });
      await settle();
      return { h: started, sessionId: resultOf(replyTo(started.sent, 1))["sessionId"] as string };
    })();
    h.send({
      jsonrpc: "2.0", id: 2, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "hello" }] }
    });
    await settle();
    h.finish({ ok: true, text: "hi", status: "idle", validation: { status: "not-requested", turn: null, configSha256: null, checks: [] } });
    await settle();

    // The test that keeps the others honest: a hand-built response that merely
    // looked right would satisfy every assertion above.
    const checks: ReadonlyArray<readonly [unknown, string]> = [
      [resultOf(replyTo(h.sent, 0)), "InitializeResponse"],
      [resultOf(replyTo(h.sent, 1)), "NewSessionResponse"],
      [resultOf(replyTo(h.sent, 2)), "PromptResponse"]
    ];
    for (const [value, shape] of checks) {
      const check = await checkAcpDefinition(shape, value);
      expect(check.ok, `${shape}: ${check.ok ? "" : check.reason}`).toBe(true);
    }
  });
});
