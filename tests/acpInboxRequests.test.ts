import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAcpAgent, type AcpAgent, type AcpAgentInit } from "../src/acp/acpAgentServer.js";
import type { AcpId } from "../src/acp/acpEnvelope.js";
import { bindAcpSteering } from "../src/acp/acpSteering.js";
import { openAgentSession, type AgentPromptOptions, type AgentSession } from "../src/agent/agentSession.js";
import { LoopInbox } from "../src/agent/inbox.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { deriveRequestsFromEvents } from "../src/llm/request/deriveRequest.js";
import { SessionService } from "../src/session/sessionService.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { todoTool } from "../src/tools/builtin/todoTool.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, ok, scriptedAdapter, silentTransport, StubToolSeam, textStep, toolStep } from "./helpers/agentLoopHarness.js";

type Frame = { method?: string; params?: { update?: { sessionUpdate?: string } }; id?: AcpId; result?: Record<string, unknown>; error?: { code: number; message: string } };
let workspace: string;
const agents: AcpAgent[] = [];
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "wp20-acp-inbox-requests");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-wp20-acp-inbox-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.close();
  rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs();
});
const steeringOwner = { surface: "acp", principalRef: "fixture-connection" } as const;
function connectedPeer(sessionFactory: AcpAgentInit["sessionFactory"], owner?: AcpAgentInit["steeringOwner"]) {
  const frames: Frame[] = [], agent = createAcpAgent({ workspace, agentId: "default", sessionFactory,
    ...(owner === undefined ? {} : { steeringOwner: owner }), write: bytes => frames.push(JSON.parse(bytes.toString("utf8")) as Frame) });
  agents.push(agent); let sequence = 0;
  return { frames, async call(method: string, params: unknown, id: AcpId = ++sequence) {
    agent.connection.ingest(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    await vi.waitFor(() => expect(frames.find(frame => frame.id === id)).toBeDefined(), { timeout: 5000, interval: 5 });
    return frames.find(frame => frame.id === id)!;
  } };
}
function peer(supportsRequestIds = true, planOnPrompt = false, steering?: { submit: NonNullable<AgentSession["steer"]>; hold: Promise<void> | (() => Promise<void>) }) {
  const prompts: Array<AgentPromptOptions | undefined> = [];
  let writer!: SessionService, inbox!: LoopInbox;
  const queued: string[] = [];
  const client = connectedPeer(({ sessionId }): AgentSession => {
      writer = new SessionService(workspace);
      writer.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
      inbox = new LoopInbox(writer, () => {});
      for (const text of ["first", "second", "third"]) queued.push(inbox.insert("next-turn", text, "followup", { wake: false, demotedFrom: null }).messageId);
      return { sessionId,
        ...(supportsRequestIds ? { submissionReceipt: (id: string) => inbox.requestReceipt(id) } : {}),
        ...(steering ? { steer: steering.submit } : {}),
        withdraw: id => inbox.withdraw(id),
        prompt: async (_text, _images, options) => {
          prompts.push(options);
          writer.startTurn({ trigger: "user" });
          if (steering) await (typeof steering.hold === "function" ? steering.hold() : steering.hold);
          if (planOnPrompt) await todoTool({ sessionId, record: (execution, receipt) => {
            const meta = { ...receipt, agentId: execution.agentId, sessionId, callId: execution.callId };
            writer.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta });
          } }).body({ name: "todo", token: "plan", callId: "plan", rootCallId: "plan", parentToken: null,
            agentId: "default", workspace, actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
            arguments: { items: [{ id: "one", content: "Signed current plan.", status: "pending" }] } });
          writer.endTurn({ reason: "complete" }); writer.sealTurn();
          return { ok: true, text: "", status: "idle", validation: { status: "not-requested", turn: null, configSha256: null, checks: [] } };
        },
        cancel() {}, readEvents: () => writer.readEvents(),
        close: () => { try { writer.close({ reason: "completed" }); } finally { writer.disposeWithoutClosing(); } }
      };
  }, steering ? steeringOwner : undefined);
  return { queued, prompts, call: client.call, get updates() { return client.frames.filter(frame => frame.method === "session/update"); },
    get inbox() { return inbox; }, get writer() { return writer; } };
}
async function ready(supportsRequestIds = true, negotiatePlans = false, planOnPrompt = false, steering?: Parameters<typeof peer>[2]) {
  const client = peer(supportsRequestIds, planOnPrompt, steering);
  const initialization = await client.call("initialize", { protocolVersion: 1, clientCapabilities: negotiatePlans
    ? { _meta: { "dev.agentmaturity.amc": { currentPlanUpdates: "amc-current-plan-v1" } } } : {} });
  const sessionId = (await client.call("session/new", { cwd: workspace, mcpServers: [] })).result!.sessionId as string;
  return { client, sessionId, initialization };
}

describe("WP20 ACP inbox ownership and request-id forwarding", () => {
  it.each([false, true])("emits current plan updates only when negotiated: %s", async negotiated => {
    const { client, sessionId } = await ready(true, negotiated, true);
    expect((await client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }] })).error).toBeUndefined();
    expect(client.updates.filter(frame => frame.params?.update?.sessionUpdate === "plan")).toHaveLength(negotiated ? 1 : 0);
  });

  it("passes the admitted request id to the native prompt option", async () => {
    const { client, sessionId } = await ready();
    expect((await client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }],
      _meta: { "dev.agentmaturity.amc": { clientRequestId: "request-1" } } })).error).toBeUndefined();
    expect(client.prompts).toEqual([{ clientRequestId: "request-1" }]);
  });

  it("refuses unsupported factories and malformed ids before calling prompt", async () => {
    const { client, sessionId } = await ready(false);
    for (const clientRequestId of ["request-1", "", "\n", "x".repeat(129)]) {
      expect((await client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }],
        _meta: { "dev.agentmaturity.amc": { clientRequestId } } })).error).toMatchObject({ code: -32602 });
    }
    expect(client.prompts).toEqual([]);
  });

  it("refuses malformed request ids on supported factories before prompt admission", async () => {
    const { client, sessionId } = await ready();
    for (const clientRequestId of ["", "line\nbreak", "x".repeat(129)]) {
      expect((await client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }],
        _meta: { "dev.agentmaturity.amc": { clientRequestId } } })).error).toMatchObject({ code: -32602 });
    }
    expect(client.prompts).toEqual([]);
  });

  it("refuses malformed withdrawal identities before invoking the owned inbox", async () => {
    const { client, sessionId } = await ready();
    for (const messageId of ["", "line\nbreak", "x".repeat(129), 1]) {
      expect((await client.call("_amc/session/withdraw", { sessionId, messageId })).error).toMatchObject({ code: -32602 });
    }
    expect(client.inbox.nextTurn).toHaveLength(3);
  });

  it("withdraws the selected owned queued message and refuses unknown sessions or extra fields", async () => {
    const { client, sessionId } = await ready();
    expect((await client.call("_amc/session/withdraw", { sessionId: "another-session", messageId: client.queued[1] })).error).toMatchObject({ code: -32602 });
    expect((await client.call("_amc/session/withdraw", { sessionId, messageId: client.queued[1], all: true })).error).toMatchObject({ code: -32602 });
    expect(client.inbox.nextTurn).toHaveLength(3);
    expect((await client.call("_amc/session/withdraw", { sessionId, messageId: client.queued[1] })).result).toEqual({ withdrawn: true });
    expect(client.inbox.nextTurn.map(message => message.messageId)).toEqual([client.queued[0], client.queued[2]]);
    expect(new LoopInbox(client.writer, () => {}).nextTurn).toEqual(client.inbox.nextTurn);
    expect((await client.call("_amc/session/withdraw", { sessionId, messageId: client.queued[1] })).result).toEqual({ withdrawn: false });
  });

  it("steers only the connection's active native prompt and forwards the terminal receipt", async () => {
    const receipt = { status: "consumed", turn: 1, requestEventId: "signed-request" };
    const submit = vi.fn().mockResolvedValue(receipt);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const { client, sessionId, initialization } = await ready(true, false, false, { submit, hold });
    const second = await ready(true, false, false, { submit, hold });
    const pending = client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }] });
    const other = second.client.call("session/prompt", { sessionId: second.sessionId, prompt: [{ type: "text", text: "other task" }] });
    try {
      await vi.waitFor(() => expect(client.writer.turnsStarted).toBe(1));
      await vi.waitFor(() => expect(second.client.writer.turnsStarted).toBe(1));
      expect(initialization.result).toMatchObject({ agentCapabilities: { _meta: { "dev.agentmaturity.amc": { steerTurn: true } } } });
      expect((await second.client.call("_amc/session/steer", { sessionId, text: "other connection" })).error).toMatchObject({ code: -32602 });
      expect((await client.call("_amc/session/steer", { sessionId, text: "forged", principalRef: "admin" })).error).toMatchObject({ code: -32602 });
      expect((await client.call("_amc/session/steer", { sessionId, text: "include the test" })).result).toEqual(receipt);
      expect(submit.mock.calls).toEqual([["include the test", steeringOwner, expect.any(Function)]]);
      expect(submit.mock.calls[0]![2]()).toBe(true);
    } finally { release(); await Promise.all([pending, other]); }
    expect((await client.call("_amc/session/steer", { sessionId, text: "late" })).result).toMatchObject({ status: "not-consumed", turn: null });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]).toEqual(["", steeringOwner, expect.any(Function)]);
    expect(submit.mock.calls[1]![2]()).toBe(false);
    expect(submit.mock.calls[0]![2]()).toBe(false);
  });

  it("refuses a stale prompt id on the same connection before steering its next prompt", async () => {
    const receipt = { status: "consumed", turn: 2, requestEventId: "signed-request" } as const;
    const submit = vi.fn<NonNullable<AgentSession["steer"]>>().mockResolvedValue(receipt);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let prompts = 0;
    const client = peer(true, false, { submit, hold: () => ++prompts === 1 ? Promise.resolve() : hold });
    const initialize = await client.call("initialize", { protocolVersion: 1, clientCapabilities: { _meta: { "dev.agentmaturity.amc": { steerPromptId: true } } } });
    expect(initialize.result).toMatchObject({ agentCapabilities: { _meta: { "dev.agentmaturity.amc": { steerTurn: true, steerPromptId: true } } } });
    const { sessionId } = (await client.call("session/new", { cwd: workspace, mcpServers: [] })).result!;
    const prompt = { sessionId, prompt: [{ type: "text", text: "task" }] };
    const first = client.call("session/prompt", prompt, "previous-prompt");
    expect((await first).error).toBeUndefined();
    const next = client.call("session/prompt", prompt, "current-prompt");
    try {
      await vi.waitFor(() => expect(client.writer.turnsStarted).toBe(2));
      expect((await client.call("_amc/session/steer", { sessionId, text: "untargeted" })).error).toMatchObject({ code: -32602 });
      const stale = await client.call("_amc/session/steer", { sessionId, text: "late", promptId: "previous-prompt" });
      expect(stale.result).toEqual({ status: "refused", turn: null, reason: "Steering targets a stale ACP prompt." });
      expect(submit).not.toHaveBeenCalled();
      const current = await client.call("_amc/session/steer", { sessionId, text: "live", promptId: "current-prompt" });
      expect(current.result).toEqual(receipt);
      expect(submit).toHaveBeenCalledOnce();
    } finally { release(); await next; }
  });

  it("does not bind Studio steering in an agent-marked process", () => {
    vi.stubEnv("AMC_EVALUATED_AGENT", "fixture-agent");
    expect(bindAcpSteering({ workspace, agentId: "default", taskId: "1".repeat(64) })).toEqual({});
  });

  it.each([
    ["visible ASCII", "session:LOCAL_USER:task-owner", false],
    ["Unicode", "session:WORKSPACE_ROUTER:José", true],
    ["controls and spaces", "session:WORKSPACE_ROUTER:owner \u001b", true],
    ["over 256 UTF-8 bytes", "é".repeat(129), true],
    ["reserved digest prefix", `sha256:${"0".repeat(64)}`, true]
  ] as const)("binds Studio steering to the authenticated descriptor's owner and pending native session (%s)", (_label, principalId, opaque) => {
    for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
    const descriptors = new NativeTaskDescriptors(workspace);
    mkdirSync(descriptors.directory, { recursive: true });
    const clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId);
    const fixture: NativeTaskDescriptor = { kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
      provider: "stub", model: null, tools: "none", toolsDigest: null, maxSteps: 2, maxTokens: 300, createdAt: 1, updatedAt: 1,
      revision: 1, pendingTurn: true, closed: false, sessionId: null, submissions: [{ clientRequestId, bodyHash: "a".repeat(64), revision: 1 }] };
    descriptors.write(fixture);
    expect(() => bindAcpSteering({ workspace, agentId: "another-agent", taskId })).toThrow(/owner did not authenticate/);
    const binding = bindAcpSteering({ workspace, agentId: "default", taskId });
    const expectedRef = opaque ? `sha256:${createHash("sha256").update(JSON.stringify(principalId)).digest("hex")}` : principalId;
    expect(binding.steeringOwner?.surface).toBe("studio");
    // Compare encodings so the failure output cannot print terminal controls.
    expect(Buffer.from(binding.steeringOwner!.principalRef).toString("hex")).toBe(Buffer.from(expectedRef).toString("hex"));
    expect(binding.steeringSessionAllowed?.("assigned-session")).toBe(false);
    descriptors.write({ ...fixture, sessionId: "assigned-session" });
    expect(binding.steeringSessionAllowed?.("another-session")).toBe(false);
    expect(binding.steeringSessionAllowed?.("assigned-session")).toBe(true);
    descriptors.write({ ...fixture, sessionId: "assigned-session", pendingTurn: false });
    expect(binding.steeringSessionAllowed?.("assigned-session")).toBe(false);
  });

  it("projects owner steering from ACP into the next reconstructable native request", async () => {
    for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const tools = new StubToolSeam({ inspect: async () => { await hold; return ok("checked"); } });
    const registry = new AdapterRegistry();
    registry.register({ providerId: LOOP_PROVIDER, adapter: scriptedAdapter([toolStep("toolu_first", "inspect", "{}"), textStep("done")]),
      baseUrl: "https://api.anthropic.invalid", credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [LOOP_MODEL] });
    let native!: AgentSession;
    const client = connectedPeer(({ sessionId }) => native = openAgentSession({ workspace, agentId: "default", sessionId, steeringOwner,
      tools: "none", bindTools: () => tools, makeLlm: session => new LlmRuntime({ session, registry, credentials: new FixedCredentials(), transport: silentTransport }),
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: {} }, systemPrompt: "Use the fixture tool.",
      harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" }), steeringOwner);
    await client.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = (await client.call("session/new", { cwd: workspace, mcpServers: [] })).result!;
    const idle = await client.call("_amc/session/steer", { sessionId, text: "Private idle attempt" });
    expect(idle.result).toMatchObject({ status: "not-consumed", turn: null });
    const refusal = native.readEvents().find(row => row.event_type === "audit" && JSON.parse(row.meta_json).auditType === "NATIVE_STEERING_REFUSED");
    expect(JSON.parse(refusal?.meta_json ?? "{}")).toMatchObject({ surface: "acp", reasonClass: "no-active-turn" });
    expect(refusal?.meta_json).not.toContain("Private idle attempt");
    const prompt = client.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "task" }] });
    const text = "Review the existing request before finishing.";
    let steering: ReturnType<typeof client.call> | undefined;
    try {
      await vi.waitFor(() => expect(tools.calls).toHaveLength(1));
      steering = client.call("_amc/session/steer", { sessionId, text });
      await vi.waitFor(() => expect(native.readEvents().some(row => row.event_type === "loop/inbox" && JSON.parse(row.meta_json).origin === "steer")).toBe(true));
    } finally { release(); await prompt; }
    const response = await steering;
    const requests = deriveRequestsFromEvents(workspace, native.readEvents());
    expect(requests.map(row => row.status)).toEqual(["reconstructed", "reconstructed"]);
    expect(requests[0]!.bytes!.toString("utf8")).not.toContain(text);
    expect(requests[1]!.bytes!.toString("utf8")).toContain(text);
    expect(response?.result).toEqual({ status: "consumed", turn: 1, requestEventId: requests[1]!.headerEventId });
  });
});
