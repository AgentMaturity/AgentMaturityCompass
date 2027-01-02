import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandLimits } from "../src/agent/commandLimits.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { approvalModeGatedClasses } from "../src/approvals/approvalModes.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute } from "../src/agent/stubProvider.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { runComposedTurn, type ComposedToolSession } from "../src/kernel/agentLoopRunner.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { shellFence } from "../src/sandbox/fencedRun.js";
import { codingActionPolicy } from "../src/setup/starterProfiles.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { scriptedAdapter, silentTransport, textStep, toolStep } from "./helpers/agentLoopHarness.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/** A command that runs on while the AI goes on working, with the real tools, the real question to a person and the real fence. */
let workspace: string, amcHome: string;
const before = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "background-commands");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-bg-")));
  amcHome = realpathSync(mkdtempSync(join(tmpdir(), "amc-bg-home-")));
  vi.stubEnv("AMC_HOME", amcHome); vi.stubEnv("HOME", amcHome);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  initBudgets(workspace, "default");
  initActionPolicy(workspace, codingActionPolicy());
  initApprovalPolicy(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const config = defaultToolsConfig(), tools = config.tools.allowedTools;
  Object.assign(tools.find(tool => tool.name === "bash")!, { nativeSandbox: { kind: "os-native", writableDirectories: ["."] } });
  tools.push({ name: "job_start", actionClass: "WRITE_HIGH" }, { name: "job_list", actionClass: "READ_ONLY" }, { name: "job_output", actionClass: "READ_ONLY" }, { name: "job_kill", actionClass: "READ_ONLY" });
  initToolsConfig(workspace, config);
  process.chdir(workspace);
});
afterEach(() => {
  process.chdir(before);
  vi.unstubAllEnvs();
  for (const dir of [workspace, amcHome]) rmSync(dir, { recursive: true, force: true });
});

type Step = readonly [tool: string, args: Record<string, unknown>, wait?: () => Promise<unknown>];
const until = (file: string) => () => vi.waitFor(() => { expect(existsSync(join(workspace, file)), file).toBe(true); }, { timeout: 20_000, interval: 50 });

/** One answer of an AI that makes these calls, one after the other. `says` is what two people say to a question. */
async function answer(steps: readonly Step[], says: "APPROVED" | "DENIED" = "APPROVED", commandLimits?: CommandLimits) {
  const sessionId = `background-${Math.random().toString(16).slice(2)}`, asked: string[] = [];
  let writer: ComposedToolSession | undefined;
  const onRaised = (event: { approvalRequestId: string; toolName?: string | null }) => {
    asked.push(event.toolName ?? "?");
    setTimeout(() => { for (const userId of ["approver-1", "approver-2"]) {
      const { approval } = decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace, agentId: "default", approvalId: event.approvalRequestId,
        decision: says, mode: "EXECUTE", reason: "fixture", userId, username: userId, userRoles: ["OWNER"] });
      if (approval.status !== "PENDING") break;
    } }, 50);
  };
  const toolset = agentToolset({ workspace, agentId: "default", sessionId, commandLimits, recorder: { recordProjectedEvidence: row => writer!.recordProjectedEvidence(row) } });
  const script = steps.map(([tool, args, wait], at) => async function* () { await wait?.(); yield* toolStep(`call-${at}`, tool, JSON.stringify(args)); });
  try {
    const outcome = await runComposedTurn({
      workspace, agentId: "default", sessionId, systemPrompt: "You are an AMC-governed agent.", prompt: "Start the server and repair the page.",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } },
      routes: [{ ...stubProviderRoute(), adapter: scriptedAdapter([...script, textStep("Done.")]) }], transport: silentTransport,
      tools: toolset.seam, bindToolSession: selected => { writer = selected; }, credentials: { homeDir: amcHome, env: {}, watch: false, projectDir: null, workspace: null },
      approvalMode: "default", approvalGate: { actionClass: "WRITE_HIGH", riskTier: "high", gatesClasses: approvalModeGatedClasses("default")!, onRaised: onRaised as never }
    });
    const background = toolset.background.list();
    await toolset.shutdown();
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const rows = (ledger.getAllEvents() as EvidenceEvent[]).filter(row => row.session_id === outcome.sessionId).map(row => JSON.parse(row.meta_json) as Record<string, unknown>);
      return { asked, rows, background, ran: (tool: string) => rows.filter(row => row.toolName === tool && (row.auditType === "TOOL_CALL_ALLOWED" || row.auditType === "TOOL_CALL_FAILED")) };
    } finally { ledger.close(); }
  } finally { await toolset.close(); }
}

describe.skipIf(!shellFence().available().ok)("a command in the background", () => {
  it("runs on while the AI changes a file and runs another command, with one question for its start, and ends with the answer", async () => {
    const { asked, ran } = await answer([
      ["job_start", { command: "echo up > up.txt; while [ ! -f workspace/output/page.txt ]; do sleep 0.1; done; echo seen > seen.txt; sleep 600; echo late > late.txt" }],
      ["fs.write", { path: "workspace/output/page.txt", content: "repaired\n" }, until("up.txt")],
      ["bash", { command: "cat workspace/output/page.txt" }, until("seen.txt")],
      ["job_list", {}]
    ]);
    expect(asked).toEqual(["bash", "fs.write", "bash"]);
    expect(readFileSync(join(workspace, "seen.txt"), "utf8")).toBe("seen\n");
    expect(existsSync(join(workspace, "late.txt"))).toBe(false);
    expect(ran("fs.write").map(row => row.beside)).toEqual(["a background command was running"]);
    expect(ran("bash").map(row => row.beside).sort()).toEqual(["a background command was running", "other changes did not wait for it"]);
  }, 60_000);

  it("does not run after a no, and the AI reads that it waited for one", async () => {
    const { asked, ran } = await answer([["job_start", { command: "echo up > up.txt" }], ["job_output", { job_id: "x" }, () => new Promise(done => setTimeout(done, 1_500))]], "DENIED");
    expect(asked).toEqual(["bash"]);
    expect(ran("job_start")).toHaveLength(1);
    expect(existsSync(join(workspace, "up.txt"))).toBe(false);
  }, 60_000);

  it("a file that it wrote after the AI read it is not overwritten", async () => {
    const file = "workspace/output/a.txt";
    mkdirSync(join(workspace, "workspace", "output"), { recursive: true });
    writeFileSync(join(workspace, file), "one\n");
    const { rows } = await answer([
      ["fs.read", { path: file }],
      ["job_start", { command: `echo two >> ${file}; echo up > up.txt; sleep 600` }],
      ["fs.edit", { path: file, find: "one", replace: "three" }, until("up.txt")]
    ]);
    expect(readFileSync(join(workspace, file), "utf8")).toBe("one\ntwo\n");
    expect(rows.map(row => row.denialReason).join(" ")).toMatch(/changed/);
  }, 60_000);

  it("the size of an output that the person chose reaches the fence", async () => {
    const lost = async (limits?: CommandLimits) => (await answer([["bash", { command: "head -c 40000 /dev/zero | tr '\\0' x" }]], "APPROVED", limits)).rows
      .filter(row => row.auditType === "NATIVE_SHELL_CONFINEMENT").map(row => row.droppedBytes);
    expect(await lost()).toEqual([0]);
    expect((await lost({ minutes: 10, outputKb: 16 }))[0]).toBeGreaterThanOrEqual(24_000);
  }, 60_000);

  it("background output hides a signed value and keeps the words around it", async () => {
    vi.stubEnv("PROJECT_TEST_VALUE", "eight123");
    const { tools } = loadToolsConfig(workspace);
    initToolsConfig(workspace, { tools: { ...tools, version: 4, allowedTools: tools.allowedTools.map(tool => tool.name === "bash"
      ? { ...tool, nativeSandbox: { ...tool.nativeSandbox!, environmentNames: ["PROJECT_TEST_VALUE"] } } : tool) } });
    const { background } = await answer([
      ["job_start", { command: 'echo "start $PROJECT_TEST_VALUE end"; echo ready > up.txt' }],
      ["job_list", {}, until("up.txt")]
    ]);
    expect(background[0]?.output).toContain("start [amc:redacted] end");
    expect(background[0]?.output).not.toContain("eight123");
  });
});

it.each([true, false])("a background command shows its final notices only when it starts (refused %s)", async refused => {
  const { composeNativeBackground } = await import("../src/agent/nativeBackground.js");
  const { ToolPipeline } = await import("../src/tools/toolPipeline.js");
  const { ToolRegistry, defineTool } = await import("../src/tools/toolRegistry.js");
  const registry = new ToolRegistry(), pipeline = new ToolPipeline({ workspace, registry, authorizeClasses: new Set() });
  const sessionId = "background-notices";
  const owner = composeNativeBackground({ workspace, pipeline: () => pipeline, sessionId: () => sessionId, confinedShell: () => true });
  const notice = "amc: commands start no servers here.";
  registry.define(defineTool({ name: "bash", actionClass: "WRITE_HIGH", description: "Report a stopped server",
    parameters: { type: "object", properties: { command: { type: "string" } } },
    body: async execution => {
      owner.outputShell(execution, "starting\n");
      return { ok: false, output: "starting\n" + notice + "\namc: command ended.\n", exitCode: 1 };
    } }));
  for (const tool of owner.tools) registry.define(tool);
  const execute = pipeline.execute.bind(pipeline);
  if (refused) vi.spyOn(pipeline, "execute").mockImplementationOnce(execute)
    .mockResolvedValueOnce({ denied: { reason: "a person said no" }, ok: false, output: "a person said no", effect: "not_applied" } as Awaited<ReturnType<typeof pipeline.execute>>);
  try {
    const result = await pipeline.execute({ name: "job_start", arguments: { command: "serve" }, agentId: "default", requestedMode: "EXECUTE", callId: "start",
      ownerStep: { sessionId, turn: 1, step: 1, callId: "start" } });
    expect(result.ok, result.output).toBe(true);
    await vi.waitFor(() => expect(owner.person.list()[0]?.state).toBe("ended"));
    const [job] = owner.person.list();
    expect(job?.ended).toBe("failed");
    expect(job?.output).toBe(refused ? "" : "starting\n\n" + notice + "\namc: command ended.\n");
  } finally { await owner.shutdown(); }
});
