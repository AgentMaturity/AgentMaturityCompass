import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { openLedger } from "../src/ledger/ledger.js";
import { SessionService } from "../src/session/sessionService.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { createDriverRunner, type DriverRunnerInit } from "../src/agent/subagentRunner.js";
import { delegateTool } from "../src/agent/delegateTool.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { runComposedTurn, type ComposedToolSession } from "../src/kernel/agentLoopRunner.js";
import { rootIdentity } from "../src/agent/delegationIdentity.js";
import { loadHandoffPacket } from "../src/fleet/handoffPacket.js";
import { manifestDigest } from "../src/lifecycle/versionManifest.js";
import { installNativeUpdatePolicy } from "../src/lifecycle/nativeUpdatePolicy.js";
import { verifiedUpdatePolicyRows } from "../src/lifecycle/updatePolicyEvidence.js";
import { harnessRowsOf } from "../src/harness/harnessRows.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { loginAs } from "./governor/governanceFixture.js";
import { manifest } from "./lifecycle/lifecycleFixture.js";
import { intersectDelegationScopes } from "../src/agent/delegationScope.js";
import type { SubagentRunContext, SubagentRunner } from "../src/agent/subagentSpawn.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { ANTHROPIC_CAPABILITIES } from "../src/llm/adapter/providerCapabilities.js";
import type { HttpTransport } from "../src/llm/adapter/transport.js";
import type { ApprovalAnswerer } from "../src/approvals/seam/approvalSeamTypes.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, textStep, toolStep } from "./helpers/agentLoopHarness.js";

// Regression fixtures authored now; all execution deferred to the combined phase.
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });
function setup(parent = tmpdir()): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "native-delegation-synthetic-passphrase");
  const dir = realpathSync(mkdtempSync(join(parent, "amc-native-delegation-"))); dirs.push(dir);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(dir, "default"); writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  const config = loadToolsConfig(dir);
  initToolsConfig(dir, { ...config, tools: { ...config.tools,
    allowedTools: [...config.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
  return dir;
}
function rows(workspace: string, sessionId?: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.getAllEvents().filter(row => sessionId === undefined || row.session_id === sessionId); }
  finally { ledger.close(); }
}
function context(signal?: AbortSignal): SubagentRunContext {
  return { childSessionId: "native-child", toolsetAgentId: "default", continuable: false, goal: "Inspect the workspace.",
    identity: { governedAs: "default", runAs: "child", parent: "default", depth: 1 }, ...(signal ? { signal } : {}) };
}
function llmFor(session: SessionService, scripts: ReturnType<typeof textStep>[], transport: HttpTransport = silentTransport) {
  const scripted = scriptedAdapter(scripts);
  const registry = new AdapterRegistry();
  registry.register({ providerId: LOOP_PROVIDER, baseUrl: "https://fixture.invalid", credentialRef: null, models: [LOOP_MODEL],
    adapter: { ...scripted, capabilities: ANTHROPIC_CAPABILITIES,
      envelope: input => ({ ...scripted.envelope(input), signal: input.signal }) } });
  return new LlmRuntime({ session, registry, credentials: new FixedCredentials(), transport });
}
function init(workspace: string, extra: Partial<DriverRunnerInit> = {}): DriverRunnerInit {
  return { workspace, makeLlm: session => llmFor(session, [textStep("done")]),
    route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } },
    systemPrompt: "Respect inherited permissions.", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture", ...extra };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe("native child cancellation and inherited governance", () => {
  test("a child passes the same update admission with its parent's version before dispatch", async () => {
    const workspace = setup();
    const parent = manifest({ agentId: "default" });
    const transport = vi.fn(silentTransport);
    const runner = createDriverRunner(init(workspace, { parentUpdate: { sessionId: "native-root", manifest: () => parent },
      makeLlm: session => llmFor(session, [textStep("must not run")], transport) }));
    writeFileSync(join(workspace, ".amc/update-policy.yaml"), "schema: amc.a4-update-policy/v2\n");

    await expect(runner(context())).rejects.toThrow(/update policy refused/i);
    expect(transport).not.toHaveBeenCalled();
    const audits = rows(workspace, "native-child").filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json));
    const harness = audits.find(meta => meta.auditType === "HARNESS_RECORD");
    expect(harness?.harnessDigest).toMatch(/^(?:sha256:)?[a-f0-9]{64}$/);
    expect(audits).toContainEqual(expect.objectContaining({
      auditType: "AGENT_UPDATE_POLICY_DECISION", decision: "refuse", versionDigest: manifestDigest(parent),
      inheritedFromSessionId: "native-root", harnessDigest: harness.harnessDigest
    }));
  });

  test("a delegated child refuses a signed policy changed after its parent pinned it", async () => {
    const workspace = setup();
    const { digestSha256 } = loadVerifiedToolsConfigSnapshot(workspace);
    expect(digestSha256).toMatch(/^[a-f0-9]{64}$/);
    const transport = vi.fn(silentTransport);
    const runner = createDriverRunner(init(workspace, { expectedToolsDigest: digestSha256!,
      makeLlm: session => llmFor(session, [textStep("must not run")], transport) }));
    const config = loadToolsConfig(workspace);
    initToolsConfig(workspace, { ...config, tools: { ...config.tools, denyByDefault: !config.tools.denyByDefault } });
    const changed = loadVerifiedToolsConfigSnapshot(workspace);
    expect(changed.signatureValid).toBe(true);
    expect(changed.digestSha256).not.toBe(digestSha256);

    expect(await runner(context())).toMatchObject({ ok: false, text: "" });
    expect(transport).not.toHaveBeenCalled();
    expect(rows(workspace, "native-child").some(row => row.event_type === "request/header")).toBe(false);
  });

  test("parent abort reaches the actual request, records parent cause, and removes the listener", async () => {
    const workspace = setup(), controller = new AbortController(), entered = deferred();
    const add = vi.spyOn(controller.signal, "addEventListener"), remove = vi.spyOn(controller.signal, "removeEventListener");
    let requestSignal: AbortSignal | undefined;
    const transport: HttpTransport = async envelope => {
      requestSignal = envelope.signal; entered.resolve();
      return await new Promise((_resolve, reject) => {
        const abort = () => reject(new DOMException("fixture aborted", "AbortError"));
        if (envelope.signal?.aborted) abort(); else envelope.signal?.addEventListener("abort", abort, { once: true });
      });
    };
    const runner = createDriverRunner(init(workspace, { makeLlm: session => llmFor(session, [textStep("unreachable")], transport) }));
    const running = runner(context(controller.signal));
    await entered.promise; controller.abort({ kind: "user" });
    const outcome = await running;
    expect(requestSignal?.aborted).toBe(true); expect(outcome).toMatchObject({ ok: false, text: "" });
    const end = rows(workspace, "native-child").find(row => row.event_type === "turn/end");
    expect(JSON.parse(end!.meta_json)).toMatchObject({ reason: "cancelled", cancelCause: { kind: "parent" } });
    expect(rows(workspace, "native-child").filter(row => row.event_type === "session/close")).toHaveLength(1);
    const subscribed = add.mock.calls.find(([event]) => event === "abort")?.[1];
    expect(remove.mock.calls.some(([event, listener]) => event === "abort" && listener === subscribed)).toBe(true);
  });

  test("aborting an idle continued child prevents later inbox insertion and closes it once", async () => {
    const workspace = setup(), controller = new AbortController();
    const runner = createDriverRunner(init(workspace));
    const first = await runner({ ...context(controller.signal), continuable: true });
    expect(first.ok).toBe(true); expect(first.continuation).toBeDefined();
    controller.abort(); const before = rows(workspace, "native-child").length;
    expect(await first.continuation!.continue("must not start")).toMatchObject({ ok: false, text: "" });
    first.continuation!.close();
    expect(rows(workspace, "native-child")).toHaveLength(before);
    expect(rows(workspace, "native-child").filter(row => row.event_type === "session/close")).toHaveLength(1);
  });

  test("close during a continuation cancels before disposal and never returns partial success", async () => {
    const workspace = setup(), entered = deferred(); let dispatches = 0;
    const transport: HttpTransport = async envelope => {
      if (++dispatches === 1) return silentTransport(envelope);
      entered.resolve();
      return await new Promise((_resolve, reject) => envelope.signal!.addEventListener("abort", () => reject(new DOMException("disposed", "AbortError")), { once: true }));
    };
    const runner = createDriverRunner(init(workspace, { makeLlm: session => llmFor(session, [textStep("first")], transport) }));
    const first = await runner({ ...context(), continuable: true });
    const pending = first.continuation!.continue("second"); await entered.promise;
    first.continuation!.close();
    expect(await pending).toMatchObject({ ok: false, text: "" });
    const events = rows(workspace, "native-child");
    expect(JSON.parse(events.filter(row => row.event_type === "turn/end").at(-1)!.meta_json))
      .toMatchObject({ reason: "cancelled", cancelCause: { kind: "disposed" } });
    expect(events.at(-1)?.event_type).toBe("session/close");
  });

  test("the inherited turn ceiling stops a child before a second model request", async () => {
    const workspace = setup();
    const outcome = await createDriverRunner(init(workspace, {
      config: { maxStepsPerTurn: 1, maxParallelToolCalls: 1, toolAbandonGraceMs: 20 },
      makeLlm: session => llmFor(session, [toolStep("read_a", "fs.read", '{"path":"missing"}'), textStep("unreachable")])
    }))(context());
    expect(outcome).toMatchObject({ ok: false, text: "" });
    expect(outcome.reason).toContain("max_steps");
    expect(rows(workspace, "native-child").filter(row => row.event_type === "request/header")).toHaveLength(1);
  });

  test("grandchildren retain approval gates and a narrowed scope, and depth three is refused", async () => {
    const workspace = setup(), asked: string[] = []; let factories = 0;
    const answerer: ApprovalAnswerer = { name: "fixture-reviewer", answer: async question => {
      asked.push(question.toolName); return question.toolName === "fs.read" ? "deny" : "allow";
    } };
    let runner!: SubagentRunner;
    runner = createDriverRunner(init(workspace, {
      config: { maxStepsPerTurn: 8, maxParallelToolCalls: 1 },
      approvalGate: { actionClass: "READ_ONLY", riskTier: "low", toolNames: ["delegate", "fs.read"], answerers: [answerer] },
      grantDelegation: { runner: child => runner(child), maxDepth: 2, mintSessionId: () => "native-grandchild", delegationScope: ["READ_ONLY", "WRITE_LOW"] },
      makeLlm: session => llmFor(session, ++factories === 1 ? [
        toolStep("delegate_a", "delegate", '{"runAs":"grandchild","goal":"Inspect only."}'), textStep("child done")
      ] : [
        toolStep("read_b", "fs.read", '{"path":"package.json"}'),
        toolStep("write_b", "fs.write", '{"path":"must-not-exist.txt","content":"forbidden"}'),
        toolStep("delegate_b", "delegate", '{"runAs":"great-grandchild","goal":"Do more."}'), textStep("grandchild done")
      ])
    }));
    const result = await runner({ ...context(), delegationScope: ["READ_ONLY"] });
    expect(result.ok).toBe(true); expect(factories).toBe(2);
    // UX-03: the signed allowlist refuses ./package.json before anyone is asked, so only the two delegate calls are put to a person.
    expect(asked).toEqual(["delegate", "delegate"]);
    const childRows = rows(workspace, "native-child"), grandRows = rows(workspace, "native-grandchild");
    expect(childRows.filter(row => row.event_type === "approval/request")).toHaveLength(1);
    expect(grandRows.filter(row => row.event_type === "approval/request")).toHaveLength(1);
    const readResult = grandRows.find(row => row.event_type === "tool/result" && JSON.parse(row.meta_json).toolCallId === "read_b");
    expect(JSON.parse(readResult!.meta_json).denied).toBe(true);
    expect(JSON.parse(childRows.find(row => row.event_type === "agent_delegation_started")!.meta_json)).toMatchObject({ depth: 2 });
    expect(grandRows.some(row => row.event_type === "agent_delegation_started")).toBe(false);
    const writeResult = grandRows.find(row => row.event_type === "tool/result" && JSON.parse(row.meta_json).toolCallId === "write_b");
    expect(JSON.parse(writeResult!.meta_json).denied).toBe(true);
    const depthResult = grandRows.find(row => row.event_type === "tool/result" && JSON.parse(row.meta_json).toolCallId === "delegate_b");
    const payload = readEventPayload(workspace, depthResult!);
    expect(payload.status === "ok" ? payload.bytes.toString() : "missing").toContain("depth 3 exceeds maxDepth 2");
    expect(existsSync(join(workspace, "must-not-exist.txt"))).toBe(false);
  });

  test("scope intersection never interprets an empty restriction as unrestricted", () => {
    expect(intersectDelegationScopes(["READ_ONLY"], ["READ_ONLY", "WRITE_HIGH"])).toEqual(["READ_ONLY"]);
    expect(intersectDelegationScopes(["READ_ONLY"], undefined)).toEqual(["READ_ONLY"]);
    expect(intersectDelegationScopes(["READ_ONLY"], ["WRITE_HIGH"])).toEqual([]);
  });

  test("nested delegation receives numeric minima and snapshots the configured stops", async () => {
    const workspace = setup(), seen: SubagentRunContext[] = [];
    const configured = ["max-turns:8", "timeout-ms:30000"];
    const runner = createDriverRunner(init(workspace, {
      grantDelegation: { runner: async child => { seen.push(child); return { ok: true, text: "grandchild done" }; },
        stopConditions: configured, mintSessionId: () => "bounded-grandchild" },
      makeLlm: session => llmFor(session, [
        toolStep("bounded_delegate", "delegate", '{"runAs":"grandchild","goal":"Answer briefly.","stopConditions":[]}'),
        textStep("child done")
      ])
    }));
    configured.splice(0, configured.length, "max-turns:999", "timeout-ms:999999");
    const parent = new AbortController();
    const result = await runner({ ...context(parent.signal), stopConditions: ["max-turns:2", "timeout-ms:60000"] });
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.stopConditions).toEqual(["max-turns:2", "timeout-ms:30000"]);
    expect(seen[0]!.signal).toBeDefined();
  });

  test("the production kernel grants actual recursive children with child-bound approval rows", async () => {
    const workspace = setup(); let writer: ComposedToolSession | undefined;
    const tools = agentToolset({ workspace, agentId: "default", sessionId: "native-root",
      recorder: { recordProjectedEvidence: row => writer!.recordProjectedEvidence(row) } });
    const scripted = scriptedAdapter([
      toolStep("root_delegate", "delegate", '{"runAs":"child","goal":"Delegate a small subtask."}'),
      toolStep("child_delegate", "delegate", '{"runAs":"grandchild","goal":"Answer briefly."}'),
      textStep("grandchild answer"), textStep("child answer"), textStep("root answer")
    ]);
    try {
      await runComposedTurn({ workspace, agentId: "default", sessionId: "native-root", prompt: "Delegate the work.",
        systemPrompt: "Use only approved tools.", tools: tools.seam, bindToolSession: selected => { writer = selected; },
        route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } },
        routes: [{ providerId: LOOP_PROVIDER, baseUrl: "https://fixture.invalid", credentialRef: null, models: [LOOP_MODEL],
          adapter: { ...scripted, capabilities: ANTHROPIC_CAPABILITIES } }], transport: silentTransport,
        config: { maxStepsPerTurn: 2, maxParallelToolCalls: 1 },
        credentials: { homeDir: join(workspace, "fixture-credentials"), env: {}, watch: false, projectDir: null, workspace: null },
        approvalGate: { actionClass: "READ_ONLY", riskTier: "low", answerers: [{ name: "fixture-reviewer", answer: async () => "allow" }] },
        delegation: { maxDepth: 2, scope: ["READ_ONLY"], stopConditions: ["max-turns:1", "timeout-ms:30000"],
          grant: capability => { tools.registry.define(delegateTool(capability)); } }
      });
      const events = rows(workspace);
      const starts = events.filter(row => row.event_type === "agent_delegation_started");
      expect(starts.map(row => JSON.parse(row.meta_json).depth).sort()).toEqual([1, 2]);
      const approvalSessions = new Set(events.filter(row => row.event_type === "approval/request").map(row => row.session_id));
      expect(approvalSessions.size).toBe(2); expect(approvalSessions.has("native-root")).toBe(true);
      for (const start of starts) {
        const meta = JSON.parse(start.meta_json);
        const child = meta.childSessionId;
        expect(loadHandoffPacket(workspace, meta.packetId).stopConditions).toEqual(["max-turns:1", "timeout-ms:30000"]);
        expect(events.filter(row => row.session_id === child && row.event_type === "session/close")).toHaveLength(1);
      }
    } finally { tools.close(); }
  });

  test.each(["before open", "after open"] as const)("kernel child update admission with a policy installed %s", async timing => {
    const root = mkdtempSync(join(tmpdir(), "amc-kernel-update-owner-")); dirs.push(root);
    const workspace = setup(root), sessionId = "native-root";
    for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
    const { tokenFile } = loginAs(workspace, "kernel-update-owner", ["OWNER"]);
    const install = () => installNativeUpdatePolicy({ workspace, sessionTokenFile: tokenFile,
      bytes: Buffer.from(JSON.stringify({ schema: "amc.a4-update-policy/v2", enforcement: "notify", approvalRequired: false,
        channel: null, versionPin: null, windows: null, autoRollbackOn: [] })) });
    if (timing === "before open") await install();
    let installOnRequest = timing === "after open";
    const transport: HttpTransport = async envelope => {
      if (installOnRequest) { installOnRequest = false; await install(); }
      return silentTransport(envelope);
    };
    let writer: ComposedToolSession | undefined;
    const tools = agentToolset({ workspace, agentId: "default", sessionId,
      recorder: { recordProjectedEvidence: row => writer!.recordProjectedEvidence(row) } });
    const planned = [toolStep("root_delegate", "delegate", '{"runAs":"child","goal":"Answer briefly."}'),
      ...(timing === "before open" ? [textStep("child answer")] : []), textStep("root answer")];
    const adapter = { ...scriptedAdapter(planned), capabilities: ANTHROPIC_CAPABILITIES };
    try {
      const result = await runComposedTurn({ workspace, agentId: "default", sessionId, prompt: "Delegate a small subtask.",
        systemPrompt: "Use only approved tools.", tools: tools.seam, bindToolSession: selected => { writer = selected; },
        route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } },
        routes: [{ providerId: LOOP_PROVIDER, baseUrl: "https://fixture.invalid", credentialRef: null, models: [LOOP_MODEL], adapter }],
        transport, config: { maxStepsPerTurn: 2, maxParallelToolCalls: 1 },
        credentials: { homeDir: join(root, "credentials"), env: {}, watch: false, projectDir: null, workspace: null },
        harness: { amcHome: process.env.AMC_HOME! },
        delegation: { maxDepth: 1, scope: ["READ_ONLY"], grant: capability => { tools.registry.define(delegateTool(capability)); } }
      });
      expect(result.status).toBe("idle");
      const events = rows(workspace);
      const start = events.find(row => row.event_type === "agent_delegation_started");
      const child = JSON.parse(start!.meta_json).childSessionId as string;
      const childEvents = events.filter(row => row.session_id === child);
      const childDecisions = await verifiedUpdatePolicyRows(workspace, { sessionId: child });
      const rootDecisions = await verifiedUpdatePolicyRows(workspace, { sessionId });
      expect(childDecisions).toEqual([expect.objectContaining({ inheritedFromSessionId: sessionId,
        harnessDigest: harnessRowsOf(childEvents)[0]?.harnessDigest })]);
      const childRequests = childEvents.filter(row => row.event_type === "request/header");
      if (timing === "after open") {
        expect(rootDecisions).toEqual([]);
        expect(childDecisions[0]).toMatchObject({ decision: "refuse", versionDigest: null, missing: "The current agent version could not be verified." });
        expect(childRequests).toEqual([]);
      } else {
        expect(rootDecisions).toEqual([expect.objectContaining({ decision: "notify", versionDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) })]);
        expect(childDecisions[0]).toMatchObject({ decision: "notify", versionDigest: rootDecisions[0]!.versionDigest });
        expect(childRequests).toHaveLength(1);
      }
    } finally { tools.close(); }
  });

  test("delegate passes the actual execution abort signal before authorization", async () => {
    const workspace = setup(), controller = new AbortController(); controller.abort();
    const runner = vi.fn(async () => ({ ok: true, text: "must not execute" }));
    const recordLoopEvent = vi.fn(), recordProjectedEvidence = vi.fn();
    const tool = delegateTool({ identity: rootIdentity("default"), runner, session: { recordLoopEvent, recordProjectedEvidence } });
    await tool.body({ workspace, agentId: "default", name: "delegate", actionClass: "READ_ONLY", arguments: { runAs: "child", goal: "g" },
      token: "fixture", callId: "fixture", rootCallId: "fixture", parentToken: null, requestedMode: "EXECUTE", effectiveMode: "EXECUTE", signal: controller.signal });
    expect(runner).not.toHaveBeenCalled(); expect(recordLoopEvent).not.toHaveBeenCalled();
  });
});
