import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { approvalModeGatedClasses } from "../src/approvals/approvalModes.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { runComposedTurn, type ComposedToolSession } from "../src/kernel/agentLoopRunner.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { renderSessionTranscript } from "../src/session/sessionTranscript.js";
import { codingActionPolicy } from "../src/setup/starterProfiles.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { pinnedHook, swapForLink } from "./helpers/pinnedHook.js";

/**
 * A write refused because a folder was swapped for a link while the call ran is recorded like every other file tool
 * refusal, on the real composed loop: a signed TOOL_CALL_FAILED audit row, and the tool result the loop records, which
 * `amc session show` prints (renderSessionTranscript over readNativeSessionEvents) with the reason in plain words. The swap
 * is armed through the helper's test hook (a module mock adds it; tool arguments cannot).
 */
const armed: { hook?: string } = {};
vi.mock("../src/tools/builtin/pinnedWriteHelper.js", async (original) => {
  const real = await original<typeof import("../src/tools/builtin/pinnedWriteHelper.js")>();
  return { ...real, runPinnedHelper: (job: Parameters<typeof real.runPinnedHelper>[0], options?: Parameters<typeof real.runPinnedHelper>[1]) =>
    real.runPinnedHelper(job, { ...options, ...(armed.hook === undefined ? {} : { hook: armed.hook }) }) };
});

let workspace: string, credentialsHome: string, amcHome: string, outside: string;
const originalCwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "pinned-evidence-fixture");
  [workspace, credentialsHome, amcHome, outside] = ["ws", "cred", "home", "outside"].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `amc-pinned-evidence-${name}-`)))) as [string, string, string, string];
  vi.stubEnv("AMC_HOME", amcHome);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(workspace, "default");
  initActionPolicy(workspace, codingActionPolicy());
  initApprovalPolicy(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  initToolsConfig(workspace, defaultToolsConfig());
  mkdirSync(join(workspace, "workspace", "output"), { recursive: true });
  process.chdir(workspace);
});
afterEach(() => {
  process.chdir(originalCwd);
  delete armed.hook;
  vi.unstubAllEnvs();
  for (const dir of [workspace, credentialsHome, amcHome, outside]) rmSync(dir, { recursive: true, force: true });
});

test("a write refused because a folder moved is a signed audit row and a tool result session show reads", async () => {
  const hook = pinnedHook(/^0:enter:output$/, swapForLink(join(workspace, "workspace", "output"), outside));
  armed.hook = hook.script;
  let writer: ComposedToolSession | undefined;
  const onRaised = (event: { approvalRequestId: string }) => {
    setTimeout(() => {
      for (const userId of ["approver-1", "approver-2"]) {
        const decided = decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace, agentId: "default", approvalId: event.approvalRequestId,
          decision: "APPROVED", mode: "EXECUTE", reason: "pinned evidence fixture", userId, username: userId, userRoles: ["OWNER"] });
        if (decided.approval.status !== "PENDING") break;
      }
    }, 50);
  };
  const toolset = agentToolset({ workspace, agentId: "default", get sessionId() { return writer?.sessionId ?? "pending"; },
    recorder: { recordProjectedEvidence: (row) => writer!.recordProjectedEvidence(row), assertWritable: () => writer!.assertWritable(),
      retainFileCheckpoint: (bytes, callId, cap) => writer!.retainFileCheckpoint(bytes, callId, cap) } });
  let sessionId: string;
  try {
    const outcome = await runComposedTurn({
      workspace, agentId: "default", sessionId: `pinned-${Date.now()}`, systemPrompt: "You are an AMC-governed agent.",
      prompt: JSON.stringify({ tool: "fs.write", arguments: { path: "workspace/output/new.txt", content: "x\n" } }),
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } },
      routes: [stubProviderRoute()], transport: stubProviderTransport(),
      tools: toolset.seam, bindToolSession: (selected) => { writer = selected; },
      credentials: { homeDir: credentialsHome, env: {}, watch: false, projectDir: null, workspace: null },
      approvalMode: "default",
      approvalGate: { actionClass: "WRITE_HIGH", riskTier: "high", gatesClasses: approvalModeGatedClasses("default")!, onRaised: onRaised as never },
      keepOpen: false
    });
    sessionId = outcome.sessionId;
  } finally { toolset.close(); hook.cleanup(); }

  expect(readdirSync(outside)).toEqual([]);
  expect(readdirSync(join(workspace, "workspace", "output.real"))).toEqual([]);
  const events = readNativeSessionEvents(workspace, sessionId);
  const audit = events.filter((row) => row.event_type === "audit").map((row) => ({ row, meta: JSON.parse(row.meta_json) as { auditType?: string; toolName?: string } }))
    .find(({ meta }) => meta.toolName === "fs.write" && meta.auditType?.startsWith("TOOL_CALL_"));
  expect(audit?.meta.auditType).toBe("TOOL_CALL_FAILED");
  expect(audit?.row.writer_sig).toMatch(/\S/);
  const shown = renderSessionTranscript(workspace, events, null).lines.join("\n");
  expect(shown).toContain('"workspace/output/new.txt" changed location while this call ran');
  expect(shown).not.toContain(outside);
}, 120_000);
