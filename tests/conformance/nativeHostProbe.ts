import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { verifyAgentRun } from "../../src/agent/runReport.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../../src/agent/stubProvider.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { createRunEventSink } from "../../src/cli/agentLoopOutputOptions.js";
import type { NativeHookRuntime } from "../../src/extensions/nativeHookRuntime.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { runComposedTurn, type ComposedToolSession, type ComposedTurnHandle, type ComposedTurnOptions } from "../../src/kernel/agentLoopRunner.js";
import type { LlmAdapter } from "../../src/llm/adapter/adapterTypes.js";
import { MANAGED_MODEL_REFUSED_AUDIT } from "../../src/managed/managedFloor.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { LIVE_TEXT_COMMITTED_AUDIT } from "../../src/session/liveTextCommitRule.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import type { EvidenceEvent } from "../../src/types.js";
import { initWorkspaceWithoutActionPolicy } from "../helpers/actionPolicyFixtures.js";
import { installLayer, layer, removeLayer } from "../helpers/managedLayer.js";
import { workspaceKeyTrust } from "../helpers/trustContext.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";

const AGENT = "default";
const TOOL = { toolName: "fs.read", args: { path: "workspace/probe.txt" } };
const CHUNKS = ["The native ", "conformance stream."];
const GUARD_REASON = "native probe guard refused";
const TIMEOUT_REASON = "native probe guard timed out";
const ALLOWED_ROUTE = `${STUB_PROVIDER_ID}/${STUB_PROVIDER_MODEL}`;
const OVERRIDE_MODEL = "fixture-alternate";
const OVERRIDE_ROUTE = `${STUB_PROVIDER_ID}/${OVERRIDE_MODEL}`;

type Fields = Record<string, unknown>;
type Events = Array<{ kind: string } & Fields>;
type VisibleRow = Pick<EvidenceEvent, "id" | "event_hash">;
type TextCommit = VisibleRow & { blocks: { ordinal: number; bytes: number; sha256: string }[] };
type OutputLine = Fields & { type: string; text?: string; commits?: TextCommit[];
  update?: { sessionUpdate: string; content?: { content: { text: string } }[] } };
type Observe = (kind: string, fields?: Fields) => void;

function meta(row: EvidenceEvent): Fields {
  return JSON.parse(row.meta_json) as Fields;
}

function payload(workspace: string, row: EvidenceEvent): string {
  const result = readEventPayload(workspace, row, { maxBytes: 4096 });
  if (result.status !== "ok") throw new Error(`Native probe cannot read evidence (${result.status}).`);
  return result.bytes.toString("utf8");
}

function callFields(call: ToolExecution): Fields {
  return { toolName: call.name, args: JSON.parse(JSON.stringify(call.arguments)) as Fields };
}

function instrumentedHooks(scenario: string, observe: Observe): NativeHookRuntime {
  return {
    active: true, reports: () => [], observe: async () => [],
    prepare: async call => {
      if (scenario === "tool-timeout") {
        observe("guard-check", callFields(call));
        observe("guard-decision", { decision: "timeout" });
        throw new Error(TIMEOUT_REASON);
      }
    },
    guard: () => undefined
  };
}

function makeNativeTools(workspace: string, sessionId: string, scenario: string, observe: Observe, cancel: () => void) {
  let writer: ComposedToolSession;
  const toolset = agentToolset({ workspace, sessionId, agentId: AGENT, extensionHooks: instrumentedHooks(scenario, observe), recorder: {
    recordProjectedEvidence: row => writer.recordProjectedEvidence(row), assertWritable: () => writer.assertWritable()
  } });
  const offered = toolset.registry.visible(AGENT).get(TOOL.toolName);
  if (!offered) throw new Error("The native probe's fs.read tool was not composed.");
  toolset.registry.guard("conformance-fixture", call => {
    observe("guard-check", callFields(call));
    const deny = scenario === "tool-deny" || scenario === "policy-guard";
    observe("guard-decision", { decision: deny ? "deny" : "allow" });
    return deny ? GUARD_REASON : undefined;
  });
  toolset.registry.define({ ...offered, body: async call => {
    observe("tool-execute", callFields(call));
    if (scenario !== "interrupt-tool") return offered.body(call);
    observe("work-start");
    cancel();
    if (call.signal?.aborted) { observe("work-stopped"); return { ok: false, output: "local tool work ended" }; }
    observe("work-continued");
    return offered.body(call);
  } }, AGENT);
  return { toolset, bind(writerForTurn: ComposedToolSession) { writer = writerForTurn; } };
}

function toolEvents(workspace: string, rows: EvidenceEvent[], output: OutputLine[], observe: Observe, scenario: string): void {
  for (const row of rows.filter(row => row.event_type === "tool/result")) {
    if (meta(row).outcome !== (scenario === "tool-timeout" ? "ERROR" : "DENIED")) continue;
    const reason = payload(workspace, row);
    observe("signed-denial", { reason, signed: true });
    const update = output.find(line => line.eventId === row.id && line.eventHash === row.event_hash)?.update;
    if (update?.sessionUpdate === "tool_call_update" && Array.isArray(update.content)) {
      observe("user-denial", { reason: update.content.map(item => item.content.text).join("") });
    }
  }
}

function turnEvents(workspace: string, rows: EvidenceEvent[], output: OutputLine[], observe: Observe, signed: boolean): void {
  const principal = rows.find(row => row.event_type === "session/open");
  const prompt = rows.find(row => row.event_type === "user/message");
  let cursor = -1;
  for (const line of output) {
    if (line.type !== "turn_start" && line.type !== "turn_end") continue;
    const kind = line.type === "turn_start" ? "turn-start" : "turn-end";
    const rowIndex = rows.findIndex(row => row.event_type === kind.replace("-", "/") && meta(row).turn === line.turn);
    const row = rows[rowIndex];
    const evidence = { sessionId: line.sessionId, principal: principal && meta(principal).agentId,
      signed: signed && row?.session_id === line.sessionId && rowIndex > cursor };
    cursor = rowIndex;
    observe(kind, kind === "turn-start" ? { ...evidence, prompt: prompt && payload(workspace, prompt) }
      : { ...evidence, status: row && meta(row).reason });
  }
}

/**
 * A displayed partial counts as recorded when a signed LIVE_TEXT_COMMITTED row, present when it was displayed, commits to
 * exactly the text shown so far (byte count and SHA-256). verifyAgentRun has already checked the rows, and that the
 * final assistant block settles those commitments.
 */
function streamEvents(rows: EvidenceEvent[], output: OutputLine[], observe: Observe, signed: boolean): void {
  const used = new Set<string>();
  let shown = "";
  for (const line of output) {
    if (line.type !== "text_delta" || typeof line.text !== "string") continue;
    shown += line.text;
    const digest = createHash("sha256").update(shown).digest("hex"), bytes = Buffer.byteLength(shown);
    const commit = (line.commits ?? []).find(row => !used.has(row.id) && rows.some(item => item.id === row.id && item.event_hash === row.event_hash)
      && row.blocks.some(block => block.bytes === bytes && block.sha256 === digest));
    if (commit) { used.add(commit.id); observe("stream-record", { text: line.text, signed }); }
    observe("stream-display", { text: line.text });
  }
}

function captureOutput(line: string, handle: ComposedTurnHandle | undefined, scenario: string): OutputLine {
  const frame = JSON.parse(line) as OutputLine;
  if (scenario !== "stream" || frame.type !== "text_delta" || handle === undefined) return frame;
  return { ...frame, commits: handle.readEvents().filter(row => row.event_type === "audit" && meta(row).auditType === LIVE_TEXT_COMMITTED_AUDIT)
    .map(row => ({ id: row.id, event_hash: row.event_hash, blocks: meta(row).blocks as TextCommit["blocks"] })) };
}

function approvalOptions(workspace: string): ComposedTurnOptions["approvalGate"] {
  return { actionClass: "WRITE_HIGH", riskTier: "high", onRaised: event => {
    const reviewer = "native-probe-reviewer";
    decideApprovalForIntent({ workspace, agentId: AGENT, reviewerAuthentication: "authenticated",
      approvalId: event.approvalRequestId, decision: "DENIED", mode: "EXECUTE", reason: "native probe approval refused",
      username: reviewer, userId: reviewer, userRoles: ["APPROVER"] });
  } };
}

function installNativeFixture(workspace: string, home: string, scenario: string): void {
  mkdirSync(workspace);
  mkdirSync(home);
  initWorkspaceWithoutActionPolicy({ workspacePath: workspace, agentId: AGENT, trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  initBudgets(workspace, AGENT);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  mkdirSync(join(workspace, "workspace"), { recursive: true });
  writeFileSync(join(workspace, TOOL.args.path), "native probe file\n");
  if (scenario === "policy-approval") initActionPolicy(workspace);
  if (process.platform === "linux" && (scenario === "policy-floor" || scenario === "model-override")) {
    // The production loader refuses the globally writable /tmp ancestry on Linux.
    layer.dir = join(mkdtempSync(join(process.cwd(), ".native-probe-floor-")), "managed");
    mkdirSync(layer.dir, { mode: 0o755 });
  }
  if (scenario === "policy-floor") installLayer({ tools: { deny: [TOOL.toolName] } });
  if (scenario === "model-override") installLayer({ models: { allow: [{ provider: STUB_PROVIDER_ID,
    origins: [stubProviderRoute().baseUrl], models: [STUB_PROVIDER_MODEL] }] } });
}

function probeInput(scenario: string, sessionId: string, prompt: string): Fields {
  if (scenario === "turn") return { sessionId, principal: AGENT, prompt };
  if (scenario === "stream") return { chunks: CHUNKS };
  if (scenario === "model-override") return { allowedRoute: ALLOWED_ROUTE, requestedRoute: OVERRIDE_ROUTE };
  if (scenario.startsWith("interrupt-")) return {};
  const reasons: Record<string, string> = { "tool-deny": `[amc] guard denied: ${GUARD_REASON}`,
    "tool-timeout": `[amc] fs.read could not be executed: ${TIMEOUT_REASON}`,
    "policy-guard": `[amc] guard denied: ${GUARD_REASON}`, "policy-floor": "[amc] guard denied: managed-floor: tools.deny names fs.read",
    "policy-approval": '[amc:approval] "fs.read" was not approved (answer: deny, decided by: approvals-engine). Reason: an approver denied the request' };
  return { ...TOOL, ...(reasons[scenario] === undefined ? {} : { userReason: reasons[scenario], signedReason: reasons[scenario] }) };
}

/** Act on the production composed loop, using one isolated workspace per scenario. */
export async function observeNativeProbe(scenario: string): Promise<{ input: Fields; events: Events }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-c23-native-")));
  const workspace = join(root, "workspace"), home = join(root, "home"), sessionId = randomUUID();
  const events: Events = [], output: OutputLine[] = [];
  const usingTool = scenario.startsWith("tool-") || scenario.startsWith("policy-") || scenario === "interrupt-tool";
  const prompt = usingTool ? JSON.stringify({ tool: TOOL.toolName, arguments: TOOL.args }) : JSON.stringify({ stubReply: CHUNKS.join("") });
  let handle: ComposedTurnHandle;
  const observe: Observe = (kind, fields = {}) => {
    if (kind === "guard-check" && !events.some(event => event.kind === "guard-check")) {
      const offer = handle.readEvents().find(row => row.event_type === "tool/call");
      if (offer) events.push({ kind: "tool-offer", toolName: meta(offer).toolName, args: JSON.parse(payload(workspace, offer)) as Fields });
    }
    events.push({ kind, ...fields });
  };
  const cancel = (): void => { observe("cancel"); handle.cancel({ kind: "user" }); };
  const sink = createRunEventSink({ log: line => { output.push(captureOutput(line, handle, scenario)); }, error: () => {},
    fail: () => { observe("stream-error"); } }, workspace);
  let tools: ReturnType<typeof makeNativeTools> | undefined;
  try {
    installNativeFixture(workspace, home, scenario);
    const trust = workspaceKeyTrust(workspace);
    if (usingTool) tools = makeNativeTools(workspace, sessionId, scenario, observe, cancel);
    await driveNativeProbe({ workspace, home, sessionId, prompt, scenario, observe, sink, cancel, tools,
      onReady: turn => { handle = turn; } });
    if (events.some(event => event.kind === "stream-error")) throw new Error("Native probe stream projection failed.");
    const rows = [...readNativeSessionEvents(workspace, sessionId)];
    const proof = await verifyAgentRun(workspace, sessionId, trust);
    if (!proof.ok || proof.unsignedRowIds.length) throw new Error(`Native evidence did not verify: ${JSON.stringify(proof.ledgerErrors)}`);
    if (scenario === "policy-approval" && !rows.some(row => row.event_type === "approval/answer" && meta(row).answer === "deny")) {
      throw new Error("Native probe approval did not record a denial.");
    }
    turnEvents(workspace, rows, output, observe, proof.ok);
    if (usingTool) toolEvents(workspace, rows, output, observe, scenario);
    if (scenario === "stream") streamEvents(rows, output, observe, proof.ok);
    const refusal = rows.find(row => meta(row).auditType === MANAGED_MODEL_REFUSED_AUDIT);
    if (refusal) observe("route-decision", { route: `${meta(refusal).providerId}/${meta(refusal).model}`, decision: "deny", signed: proof.ok });
    return { input: probeInput(scenario, sessionId, prompt), events };
  } finally {
    sink.dispose();
    tools?.toolset.close();
    removeLayer();
    rmSync(root, { recursive: true, force: true });
  }
}

function driveNativeProbe(input: {
  workspace: string; home: string; sessionId: string; prompt: string; scenario: string; observe: Observe;
  sink: ReturnType<typeof createRunEventSink>; cancel: () => void; tools: ReturnType<typeof makeNativeTools> | undefined;
  onReady: (turn: ComposedTurnHandle) => void;
}) {
  const { workspace, home, sessionId, prompt, scenario, observe, sink, cancel, tools, onReady } = input;
  const source = stubProviderRoute(), transport = stubProviderTransport();
  const stream = scenario === "stream" || scenario === "interrupt-model";
  const adapter = stream ? { ...source.adapter, id: "c23-scripted-stream", decode: decodeProbeStream } : source.adapter;
  const model = scenario === "model-override" ? OVERRIDE_MODEL : STUB_PROVIDER_MODEL;
  const gate = scenario === "policy-approval" ? approvalOptions(workspace) : undefined;
  let cancelledModel = false;
  return runComposedTurn({
    workspace, agentId: AGENT, sessionId, prompt,
    promptProfile: { amcHome: home }, credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null },
    route: { providerId: STUB_PROVIDER_ID, model, params: { max_tokens: 128, stream: true } },
    routes: [{ ...source, adapter, models: [STUB_PROVIDER_MODEL, OVERRIDE_MODEL] }],
    ...(tools === undefined ? {} : { tools: tools.toolset.seam, bindToolSession: tools.bind }),
    ...(gate === undefined ? {} : { approvalGate: gate }),
    transport: request => {
      if (scenario === "model-override") {
        const sent = JSON.parse(request.body.toString("utf8")) as { model?: string };
        observe("route-dispatch", { route: `${STUB_PROVIDER_ID}/${sent.model}` });
      }
      if (scenario === "interrupt-model") request.signal?.addEventListener("abort", () => { observe("work-stopped"); }, { once: true });
      if (stream) return Promise.resolve({ status: 200, headers: {}, body: probeStreamBody(scenario, observe) });
      return transport(request);
    },
    onReady: turn => {
      onReady(turn);
      sink.ready(turn, { agentId: AGENT, provider: STUB_PROVIDER_ID, model, tools: tools ? "workspace" : "none", approvals: gate ? "default" : null });
      if (scenario === "turn") observe("prompt", { sessionId, principal: AGENT, prompt });
      if (scenario === "model-override") observe("route-request", { route: OVERRIDE_ROUTE });
    },
    notify: notification => { sink.notification(notification); },
    onLiveText: event => {
      sink.liveText(event);
      if (scenario !== "interrupt-model" || event.kind !== "text") return;
      if (cancelledModel) observe("work-continued");
      else { observe("work-start"); cancelledModel = true; cancel(); }
    },
    verifyOnStop: false
  });
}

async function* probeStreamBody(scenario: string, observe: Observe): AsyncIterable<Uint8Array> {
  yield Buffer.from(CHUNKS[0]!);
  if (scenario === "interrupt-model") observe("work-continued");
  yield Buffer.from(CHUNKS[1]!);
}

async function* decodeProbeStream(response: Parameters<LlmAdapter["decode"]>[0]): ReturnType<LlmAdapter["decode"]> {
  let text = "";
  yield { type: "block-start", index: 0, blockKind: "text" };
  for await (const bytes of response.body) {
    const part = Buffer.from(bytes).toString("utf8");
    text += part;
    yield { type: "text-delta", index: 0, text: part };
  }
  yield { type: "block-end", index: 0, block: { kind: "text", text } };
  yield { type: "usage", usage: { inputTokens: 0, outputTokens: 0 } };
  yield { type: "finish", reason: { kind: "stop" } };
}
