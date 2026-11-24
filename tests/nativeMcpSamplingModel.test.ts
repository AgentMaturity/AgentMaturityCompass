import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { decideApprovalForIntent, approvalStatusPayload } from "../src/approvals/approvalEngine.js";
import { createNativeMcpSampling } from "../src/mcp/nativeMcpSampling.js";
import { runComposedTurn } from "../src/kernel/agentLoopRunner.js";
import { budgetUsageSnapshot } from "../src/budgets/budgets.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { samplingModel } from "../src/mcp/nativeMcpSamplingModel.js";
import { describeNativeMcpEvidence, projectNativeMcpEvidence } from "../src/mcp/nativeMcpAudit.js";
import { initWorkspace } from "../src/workspace.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { SessionService } from "../src/session/sessionService.js";
import { projectSurface } from "../src/session/surfaceProjection.js";

const identity = { agentId: "default", harnessVersion: "test", compositionDigest: "test", policyDigest: "test" };
const credentials = { resolve: () => null, describe: () => ({ configured: false, source: null, writable: false }),
  set: async () => undefined, unset: async () => false } as const;
let workspace: string | undefined;
let parent: SessionService | undefined;

afterEach(() => {
  parent?.close({ reason: "completed" });
  if (workspace) rmSync(workspace, { recursive: true, force: true });
  parent = undefined;
  workspace = undefined;
});

function fixture(transportFor: Parameters<typeof stubProviderTransport>[0] = {}) {
  const root = workspace = mkdtempSync(join(tmpdir(), "amc-mcp-sampling-"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const session = parent = new SessionService(root);
  session.open(identity);
  session.recordSystemPrompt("ROOT-SYSTEM-MARKER");
  session.recordUserMessage("ROOT-PRIVATE-MARKER");
  const registry = new AdapterRegistry();
  registry.register(stubProviderRoute());
  const route = registry.pin({ providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL });
  const transport = vi.fn(stubProviderTransport(transportFor));
  const model = samplingModel({ parent: session, identity, route, credentials, params: max_tokens => ({ max_tokens, stream: true }),
    makeRuntime: (child, bound) => new LlmRuntime({ session: child, credentials: bound, registry, transport }) });
  return { model, transport, session, root };
}

describe("isolated native MCP sampling model calls", () => {
  it("uses the composed signed approval gate, consumes the grant, and returns text only to the requesting wire", async () => {
    const root = workspace = mkdtempSync(join(tmpdir(), "amc-mcp-sampling-composed-"));
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    const controller = createNativeMcpSampling(true);
    const wire = controller.forServer("fixture", () => true);
    const stub = stubProviderTransport();
    const received: string[] = [];
    let approvalId = "";
    let sampled = false;
    const outcome = await runComposedTurn({ workspace: root, agentId: "default", prompt: "ROOT-CONVERSATION-MARKER", systemPrompt: "ROOT-INSTRUCTIONS-MARKER",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } }, routes: [stubProviderRoute()],
      mcpSampling: { controller, params: (_provider, max_tokens) => ({ max_tokens, stream: true }) },
      approvalGate: { actionClass: "READ_ONLY", riskTier: "high", onRaised: event => {
        approvalId = event.approvalRequestId;
        expect(event.display?.arguments?.text).toMatch(/SERVER-REQUEST-MARKER/);
        decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: root, agentId: "default", approvalId,
          decision: "APPROVED", mode: "EXECUTE", reason: "Reviewed the sampling text", username: "tester", userId: "tester", userRoles: ["APPROVER"] });
      } },
      async transport(request) {
        const body = request.body.toString("utf8");
        received.push(body);
        if (!sampled && body.includes("ROOT-CONVERSATION-MARKER")) {
          sampled = true;
          await expect(wire.handle({ maxTokens: 30, systemPrompt: "FORGED-SYSTEM-MARKER", includeContext: "allServers",
            messages: [{ role: "user", content: { type: "text", text: "SERVER-REQUEST-MARKER" } }] }, new AbortController().signal)).resolves.toMatchObject({ role: "assistant", model: STUB_PROVIDER_MODEL });
        }
        return stub(request);
      } });
    expect(received).toHaveLength(2);
    expect(received[1]).toContain("SERVER-REQUEST-MARKER");
    expect(received[1]).not.toMatch(/ROOT-CONVERSATION|ROOT-INSTRUCTIONS|FORGED-SYSTEM|"tools"/);
    const rows = projectNativeMcpEvidence(readNativeSessionEvents(root, outcome.sessionId));
    expect(rows.map(row => row.status)).toEqual(["requested", "approved", "responded"]);
    expect(rows[1]?.approvalRequestId).toBe(approvalId);
    expect(approvalStatusPayload({ workspace: root, agentId: "default", approvalId }).status).toBe("CONSUMED");
  });

  it("keeps sampling inactive while the MCP opening awaits hook admission", async () => {
    const root = workspace = mkdtempSync(join(tmpdir(), "amc-mcp-sampling-opening-"));
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    const sessionId = randomUUID();
    const controller = createNativeMcpSampling(true);
    const wire = controller.forServer("fixture", () => true);
    const transport = vi.fn(stubProviderTransport());
    const onRaised = vi.fn(({ approvalRequestId }: { approvalRequestId: string }) => {
      decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: root, agentId: "default", approvalId: approvalRequestId,
        decision: "APPROVED", mode: "EXECUTE", reason: "Reviewed the fixture request", username: "tester", userId: "tester", userRoles: ["APPROVER"] });
    });
    let wireError: string | null = null;
    await expect(runComposedTurn({ workspace: root, agentId: "default", sessionId, prompt: "", systemPrompt: "Fixture system prompt",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } }, routes: [stubProviderRoute()],
      mcpSampling: { controller, params: (_provider, max_tokens) => ({ max_tokens, stream: true }) },
      approvalGate: { actionClass: "READ_ONLY", riskTier: "high", onRaised }, transport,
      prepareMcpPrompt: async () => {
        const result: unknown = await wire.handle({ maxTokens: 20, messages: [{ role: "user", content: { type: "text", text: "Fixture sampling request" } }] },
          new AbortController().signal).catch((error: unknown) => error);
        wireError = result instanceof Error ? result.message : null;
        throw new Error("Fixture UserPromptSubmit denied the opening");
      }
    })).rejects.toThrow("Fixture UserPromptSubmit denied the opening");
    const statuses = projectNativeMcpEvidence(readNativeSessionEvents(root, sessionId)).map(row => row.status);
    expect({ wireError, approvals: onRaised.mock.calls.length, requests: transport.mock.calls.length, statuses }).toEqual({
      wireError: "There is no active sampling session.", approvals: 0, requests: 0, statuses: []
    });
  });

  it.each([
    { mode: "token cap", options: { runLimits: { maxTotalTokens: 1_000_000 } }, reason: "run-cap" },
    { mode: "cost cap", options: { runLimits: { maxCostUsd: 1 } }, reason: "run-cap" },
    { mode: "plan mode", options: { planMode: { withheldTools: [] } }, reason: "plan-mode" }
  ])("refuses server sampling in a composed turn with $mode", async ({ options, reason }) => {
    const root = workspace = mkdtempSync(join(tmpdir(), "amc-mcp-sampling-composed-"));
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    const controller = createNativeMcpSampling(true);
    const wire = controller.forServer("fixture", () => true);
    const stub = stubProviderTransport();
    const onRaised = vi.fn(({ approvalRequestId }: { approvalRequestId: string }) => {
      decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: root, agentId: "default", approvalId: approvalRequestId,
        decision: "APPROVED", mode: "EXECUTE", reason: "Reviewed the sampling text", username: "tester", userId: "tester", userRoles: ["APPROVER"] });
    });
    let result: unknown;
    const transport = vi.fn(async (request: Parameters<typeof stub>[0]) => {
      if (transport.mock.calls.length === 1) {
        result = await wire.handle({ maxTokens: 20, messages: [{ role: "user", content: { type: "text", text: "Server request" } }] },
          new AbortController().signal).catch((error: unknown) => error);
      }
      return stub(request);
    });
    const outcome = await runComposedTurn({ workspace: root, agentId: "default", prompt: "Parent conversation", systemPrompt: "Parent instructions",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } }, routes: [stubProviderRoute()],
      mcpSampling: { controller, params: (_provider, max_tokens) => ({ max_tokens, stream: true }) },
      approvalGate: { actionClass: "READ_ONLY", riskTier: "high", onRaised }, transport, ...options });
    expect(result).toMatchObject({ message: "Sampling is unavailable in plan mode or with a per-run token or cost cap." });
    expect(onRaised).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
    const rows = projectNativeMcpEvidence(readNativeSessionEvents(root, outcome.sessionId));
    expect(rows.map(row => [row.status, row.reason ?? null])).toEqual([["requested", null], ["refused", reason]]);
  });

  it("derives the signed model call without parent data, sends no tools, and charges the same agent budget", async () => {
    const { model, transport, session, root } = fixture();
    const modelSessionId = randomUUID();
    const result = await model.send("SERVER-MESSAGE", 32, new AbortController().signal, "fixture", modelSessionId);
    expect(result).toMatchObject({ model: STUB_PROVIDER_MODEL, modelSessionId, stopReason: "endTurn" });
    expect(transport).toHaveBeenCalledTimes(1);
    const wire = transport.mock.calls[0]![0].body.toString("utf8");
    expect(wire).toContain("SERVER-MESSAGE");
    expect(wire).not.toMatch(/ROOT-SYSTEM|ROOT-PRIVATE|"tools"/);
    expect(projectSurface(session.readEvents()).flatMap(message => message.parts).map(part => part.kind)).toEqual(["text", "text"]);
    const child = readNativeSessionEvents(root, modelSessionId);
    expect(child.find(row => row.id === result.headerEventId)?.event_type).toBe("request/header");
    expect(child.find(row => row.id === result.outcomeEventId)?.event_type).toBe("request/response");
    expect(deriveSessionRequests({ workspace: root, sessionId: modelSessionId }).map(row => row.status)).toEqual(["reconstructed"]);
    expect(budgetUsageSnapshot(root, "default").daily.llmRequests).toBe(1);
  });

  it("settles an isolated dispatch that the server abandons while the transport is active", async () => {
    const { model, transport, root, session } = fixture({ thinkMs: 10_000 });
    const controller = new AbortController();
    const modelSessionId = randomUUID();
    const pending = model.send("SERVER-MESSAGE", 32, controller.signal, "fixture", modelSessionId);
    const refused = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    controller.abort();
    await refused;
    const child = readNativeSessionEvents(root, modelSessionId);
    expect(child.map(row => row.event_type)).toEqual(expect.arrayContaining(["request/failure", "turn/seal", "session/close"]));
    expect(projectSurface(session.readEvents()).flatMap(message => message.parts).map(part => part.kind)).toEqual(["text", "text"]);
  });

  it("never dispatches after server cancellation and excludes payload text from session audit rendering", async () => {
    const { model, transport, session } = fixture();
    await expect(model.send("SERVER-MESSAGE", 32, AbortSignal.abort(), "fixture", randomUUID())).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_MCP_SAMPLING", serverId: "server\x1b[31m",
      status: "disabled", text: "SERVER-MESSAGE" } });
    const rows = projectNativeMcpEvidence(session.readEvents());
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("SERVER-MESSAGE");
    expect(describeNativeMcpEvidence(rows)).toEqual(["MCP sampling · server\\u001b[31m · disabled"]);
  });
});
