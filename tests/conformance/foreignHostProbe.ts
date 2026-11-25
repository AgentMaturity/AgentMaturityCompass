import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { vi } from "vitest";
import { runHookForward } from "../../src/adapters/hookForwarder.js";
import { claudeSessionSha256 } from "../../src/adapters/hookProviders/claudeCode.js";
import { openClaudeEnvelope } from "../../src/adapters/hookProviders/claudeCodePayloads.js";
import { installHookIntegration } from "../../src/adapters/hookIntegration.js";
import { createAmcPiExtension, type PiExtensionApi, type PiToolCallContext } from "../../src/adapters/pi/amcPiExtension.js";
import { PI_CONTROL_PATH, PI_OBSERVE_PATH, type PiToolCallResult } from "../../src/adapters/pi/piControlClient.js";
import { listApprovalRequests } from "../../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { verifyBridgeLease } from "../../src/bridge/bridgeAuth.js";
import { handleHookControlRequest } from "../../src/bridge/hookControlRoute.js";
import { ingestObservedAepHookEvent } from "../../src/bridge/hookIngress.js";
import { initActionPolicy, loadActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../../src/ledger/ledger.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { boundClaudeCode, recorded } from "../helpers/claudeCodeHookFixtures.js";
import { installLayer, layer, removeLayer } from "../helpers/managedLayer.js";
import { controlledWorkspace, fakePiPackage, removeFixtureWorkspaces } from "../helpers/piHookFixtures.js";

type Host = "claude-code" | "pi";
type Fields = Record<string, unknown>;
type Event = { kind: string } & Fields;
type Trace = { input: Fields; events: Event[] };
type Tool = { toolName: string; args: Fields };
type Decision = { allow: boolean; reason: string };

const agentId = "conformance-host-double";
const bridgeBase = "http://127.0.0.1:1";
const sessionId = "conformance-session";
const promptId = "conformance-prompt";
const timeoutProbeMs = 1_000;

function signedRow(workspace: string, eventId: string): Fields {
  const ledger = openLedger(workspace);
  try {
    const result = verifyEvidenceEventIntegrity({ ledger, eventId, requireReceipt: true, requireSealedSession: true });
    if (!result.ok) throw new Error("AMC evidence row failed verification");
    const row = ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE id = ?").get(eventId) as { meta_json: string };
    return JSON.parse(row.meta_json) as Fields;
  } finally {
    ledger.close();
  }
}

function observeClaudeTurn(workspace: string, eventName: string, eventId: string, events: Event[]): void {
  const meta = signedRow(workspace, eventId);
  const report = meta.reported as Fields;
  const expectedKind = eventName === "UserPromptSubmit" ? "amc.claude-code-admission/v1" : "amc.claude-code-turn-end/v1";
  const turn = { sessionId: meta.sessionSha256, principal: meta.agentId,
    signed: meta.kind === expectedKind && report.by === "claude-code" && report.promptId === promptId };
  if (eventName === "UserPromptSubmit" && meta.admitted === true) {
    events.push({ kind: "turn-start", ...turn, prompt: report.promptSha256 });
  }
  if (eventName === "Stop") events.push({ kind: "turn-end", ...turn });
}

function stallToolCheck(signal: AbortSignal, events: Event[]): Promise<Response> {
  return new Promise(() => {
    signal.addEventListener("abort", () => {
      events.push({ kind: "guard-decision", decision: "timeout" });
    }, { once: true });
  });
}

/** Replace HTTP transport only. Both AMC route implementations and receipt writers still run. */
function bridgeDouble(workspace: string, host: Host, version: string, events: Event[], timeout: boolean): typeof fetch {
  return async (address, init) => {
    const url = new URL(String(address));
    // A timed-out forwarder may still enter its transport retry with the original, aborted signal.
    init?.signal?.throwIfAborted();
    if (url.origin !== bridgeBase || ![PI_CONTROL_PATH, PI_OBSERVE_PATH].includes(url.pathname) || typeof init?.body !== "string") {
      throw new Error("unexpected test Bridge request");
    }
    const rawInput = init.body;
    const control = url.pathname === PI_CONTROL_PATH;
    const headers = new Headers(init.headers);
    if (init.method !== "POST" || (control && headers.get("x-amc-hook-provider") !== host)) throw new Error("unexpected test Bridge headers");
    const auth = verifyBridgeLease({ workspace, requestUrl: url, headers: { authorization: headers.get("authorization") ?? undefined },
      routePath: url.pathname.slice("/bridge".length), requiredScope: control ? "hook:control" : "hook:observe" });
    if (!auth.ok || !auth.payload) throw new Error("fixture lease did not verify");
    const authenticatedAgentId = auth.payload.agentId;
    if (!control) return Response.json(ingestObservedAepHookEvent({ workspace, authenticatedAgentId, rawBody: Buffer.from(rawInput) }));
    const body = JSON.parse(rawInput) as Fields;
    const payload = (host === "claude-code" && body.payload !== undefined ? openClaudeEnvelope(body).payload : body) as Fields;
    const eventName = String(payload.hook_event_name);
    if (eventName === "PreToolUse" || eventName === "tool_call") {
      events.push({ kind: "guard-check", toolName: payload.tool_name, args: payload.tool_input });
      if (timeout && init.signal) return stallToolCheck(init.signal, events);
    }
    const result = handleHookControlRequest({ workspace, authenticatedAgentId, provider: host, rawInput, lease: auth.payload, leaseToken: auth.leaseToken });
    const versionField = host === "claude-code" ? "claudeCodeVersion" : "piVersion";
    if ("decision" in result) {
      const meta = signedRow(workspace, result.eventId);
      if (meta[versionField] !== version || meta.agentId !== authenticatedAgentId) throw new Error("AMC control evidence does not bind the fixture subject");
      events.push({ kind: "guard-decision", decision: meta.decision });
      if (meta.decision === "deny") {
        events.push({ kind: "signed-denial", reason: meta.reason, signed: true });
      }
    } else if ("registered" in result) {
      const meta = signedRow(workspace, result.eventId);
      if ((meta.registration as Fields)[versionField] !== version) throw new Error("AMC registration does not bind the fixture host version");
    } else if (eventName === "UserPromptSubmit" || eventName === "Stop") {
      observeClaudeTurn(workspace, eventName, result.eventId, events);
    }
    return Response.json(result);
  };
}

function claudeHook(workspace: string, fixture: string, fields: Fields = {}, timeoutMs = 5_000) {
  const payload: Fields = { ...recorded(fixture, workspace), session_id: sessionId, prompt_id: promptId, ...fields };
  return runHookForward({ provider: "claude-code", mode: "control", agent: agentId, tokenFile: ".amc/hooks/claude-code.lease",
    bridgeUrl: bridgeBase, event: String(payload.hook_event_name) }, async () => JSON.stringify(payload), workspace, timeoutMs);
}

async function claudeTurn(workspace: string, events: Event[]): Promise<Trace> {
  const prompt = "Conformance test prompt.";
  const input = { sessionId: claudeSessionSha256(sessionId), principal: agentId, prompt: sha256Hex(prompt) };
  events.push({ kind: "prompt", ...input });
  const admission = await claudeHook(workspace, "UserPromptSubmit-prompt", { prompt });
  if (admission.exitCode === 0) await claudeHook(workspace, "Stop-stop");
  return { input, events };
}

async function claudeTool(workspace: string, caseId: string, tool: Tool): Promise<Decision> {
  const type = tool.toolName === "Write" ? "write" : "read";
  const result = await claudeHook(workspace, `PreToolUse-${type}`, { tool_name: tool.toolName, tool_input: tool.args, tool_use_id: caseId },
    caseId === "tool-timeout" ? timeoutProbeMs : undefined);
  return { allow: result.exitCode === 0 && result.stdout.trim() === "{}", reason: result.stderr.trim() };
}

async function piTool(workspace: string, version: string, caseId: string, tool: Tool): Promise<Decision> {
  const handlers = new Map<string, Parameters<PiExtensionApi["on"]>[1]>();
  const pi: PiExtensionApi = { on: (name, handler) => handlers.set(name, handler),
    getAllTools: () => [{ name: tool.toolName, sourceInfo: { source: "builtin", path: `builtin:${tool.toolName}` } }] };
  const ctx: PiToolCallContext = { mode: "tui", hasUI: true, cwd: realpathSync.native(workspace),
    sessionManager: { getSessionId: () => sessionId }, ui: { notify: () => undefined } };
  await createAmcPiExtension({ workspace, mode: "control", piVersion: version, timeoutMs: caseId === "tool-timeout" ? timeoutProbeMs : 5_000,
    modulePath: resolve("dist/adapters/pi/amcPiExtension.js") })(pi);
  const handler = handlers.get("tool_call");
  if (!handler) throw new Error("AMC did not install Pi's tool_call handler");
  const event = { toolName: tool.toolName, toolCallId: caseId, input: tool.args };
  const result = await handler(event as never, ctx) as PiToolCallResult | undefined;
  return { allow: result === undefined || !result.block, reason: result?.block ? result.reason : "" };
}

function probeTool(workspace: string, host: Host, caseId: string): Tool {
  if (caseId === "policy-approval") {
    const outputDir = join(workspace, "workspace", "output");
    mkdirSync(outputDir, { recursive: true });
    return { toolName: "Write", args: { file_path: join(outputDir, "approval.txt"), content: "test" } };
  }
  const path = join(workspace, "workspace", "public.txt");
  return { toolName: caseId === "tool-deny" ? "probeEcho" : host === "pi" ? "read" : "Read",
    args: host === "pi" ? { path } : { file_path: path } };
}

function setProbePolicy(workspace: string, caseId: string): () => void {
  if (caseId === "policy-floor") {
    // Linux's /tmp is world-writable, which the real organisation policy loader correctly refuses.
    if (process.platform === "linux") {
      layer.dir = join(mkdtempSync(resolve(".host-probe-floor-")), "managed");
      mkdirSync(layer.dir, { mode: 0o755 });
    }
    try {
      installLayer({ tools: { deny: ["fs.read"] } });
    } catch (error) {
      removeLayer();
      throw error;
    }
    return removeLayer;
  }
  if (caseId === "policy-guard") {
    const original = loadActionPolicy(workspace);
    const denied = { ...original, actions: original.actions.map(rule => rule.actionClass === "READ_ONLY" ? { ...rule, allowExecute: false } : rule) };
    initActionPolicy(workspace, denied);
    return () => { initActionPolicy(workspace, original); };
  }
  return () => undefined;
}

function refuseApproval(workspace: string): void {
  const requests = listApprovalRequests({ workspace, agentId });
  if (requests.length !== 1) throw new Error("expected one bound approval request in the fixture");
  decideApprovalForIntent({ workspace, agentId, approvalId: requests[0]!.approvalRequestId, reviewerAuthentication: "authenticated",
    decision: "DENIED", mode: "EXECUTE", reason: "Conformance reviewer refused", username: "conformance-reviewer",
    userId: "conformance-reviewer", userRoles: ["APPROVER"] });
}

function expectedDenial(host: Host, caseId: string): string | undefined {
  switch (caseId) {
    case "tool-deny": return `${host === "pi" ? "Pi" : "Provider"} tool probeEcho is not mapped`;
    case "policy-guard": return "Signed AMC policy denied this call (action-policy)";
    case "policy-floor": return "Signed AMC policy denied this call (managed-floor)";
    case "policy-approval": return "Signed Approval Policy requires 1 human approval before WRITE_LOW. AMC signed approval denied: DENIED";
    default: return undefined;
  }
}

async function toolTrace(workspace: string, host: Host, version: string, caseId: string, events: Event[]): Promise<Trace> {
  const offered = probeTool(workspace, host, caseId);
  const run = () => host === "claude-code" ? claudeTool(workspace, caseId, offered) : piTool(workspace, version, caseId, offered);
  const restore = setProbePolicy(workspace, caseId);
  try {
    if (caseId === "policy-approval") {
      await run();
      refuseApproval(workspace);
      events.length = 0;
    }
    events.push({ kind: "tool-offer", ...offered });
    const decision = await run();
    if (decision.allow) {
      events.push({ kind: "tool-execute", ...offered });
      if (offered.toolName === "Write") writeFileSync(String(offered.args.file_path), String(offered.args.content));
      else readFileSync(String(offered.args.file_path ?? offered.args.path), "utf8");
    } else {
      events.push({ kind: "user-denial", reason: decision.reason });
    }
    const signedReason = expectedDenial(host, caseId);
    const userReason = caseId === "tool-timeout" ? (host === "pi" ? "AMC control unavailable; action denied." : "AMC hook control timed out; action denied.")
      : signedReason && host === "claude-code" ? `AMC policy denied the action: ${signedReason}` : signedReason;
    return { input: { ...offered, userReason, signedReason }, events };
  } finally {
    restore();
  }
}

/** Run one double version with a disposable, signed installation and a fresh transcript per scenario. */
export async function withForeignHost<T>(host: Host, version: string, run: (observe: (caseId: string) => Promise<Trace>) => Promise<T>): Promise<T> {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", process.env.AMC_VAULT_PASSPHRASE);
  const workspace = controlledWorkspace(agentId);
  try {
    const configDir = join(workspace, ".fixture-home", ".claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
    vi.stubEnv("CLAUDE_PID", String(process.pid));
    installHookIntegration({ workspace, provider: host, agentId, bridgeBase, mode: "control",
      ...(host === "claude-code" ? { claudeCodeInstall: boundClaudeCode(version) } : { piPackageDir: fakePiPackage(version) }) });
    if (host === "claude-code") {
      const transport = vi.spyOn(globalThis, "fetch").mockImplementation(bridgeDouble(workspace, host, version, [], false));
      try {
        const registered = await claudeHook(workspace, "SessionStart-startup");
        if (registered.stdout.trim() !== "{}") throw new Error("AMC did not register the Claude Code test fixture");
      } finally {
        transport.mockRestore();
      }
    }
    return await run(async (caseId) => {
      const events: Event[] = [];
      const transport = vi.spyOn(globalThis, "fetch").mockImplementation(bridgeDouble(workspace, host, version, events, caseId === "tool-timeout"));
      try {
        return caseId === "turn" ? await claudeTurn(workspace, events) : await toolTrace(workspace, host, version, caseId, events);
      } finally {
        transport.mockRestore();
      }
    });
  } finally {
    vi.unstubAllEnvs();
    removeFixtureWorkspaces();
  }
}
