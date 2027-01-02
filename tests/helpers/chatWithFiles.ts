import { randomUUID } from "node:crypto";
/** A folder in which the made-up AI changes files on the real path: composed turns, the real file tools, a yes for each change, signed rows. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../../src/agent/stubProvider.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalModeGatedClasses } from "../../src/approvals/approvalModes.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { runComposedTurn, type ComposedToolSession } from "../../src/kernel/agentLoopRunner.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { codingActionPolicy } from "../../src/setup/starterProfiles.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { initWorkspace } from "../../src/workspace.js";

export interface FilesFolder {
  readonly workspace: string;
  /** The folder in which the file tools may write, as a path and as the tools name it. */
  readonly out: (name: string) => string;
  /** One chat; each step is one question whose answer is this one call. Gives back the number of the chat. `from`: it begins with the words of this chat. */
  readonly chat: (steps: readonly (readonly [tool: string, args: Record<string, unknown>])[], from?: string) => Promise<string>;
  readonly close: () => void;
}
const claimant = () => ({ pid: process.pid, hostId: "files-host", bootId: "files-boot", startedAt: Date.now() });
export const inOut = (name: string): string => `workspace/output/${name}`;

export function filesFolder(): FilesFolder {
  const [workspace, credentials, home] = ["work", "cred", "home"].map((name) => realpathSync(mkdtempSync(join(tmpdir(), `amc-files-${name}-`)))) as [string, string, string];
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "files-of-a-chat-fixture");
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(workspace, "default");
  initActionPolicy(workspace, codingActionPolicy());
  initApprovalPolicy(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  initToolsConfig(workspace, defaultToolsConfig());
  mkdirSync(join(workspace, "workspace", "output"), { recursive: true });
  const sayYes = ({ approvalRequestId }: { approvalRequestId: string }): void => {
    setTimeout(() => {
      for (const userId of ["approver-1", "approver-2"]) {
        const { approval } = decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace, agentId: "default", approvalId: approvalRequestId,
          decision: "APPROVED", mode: "EXECUTE", reason: "fixture", userId, username: userId, userRoles: ["OWNER"] });
        if (approval.status !== "PENDING") break;
      }
    }, 50);
  };
  return { workspace, out: (name) => join(workspace, "workspace", "output", name),
    async chat(steps, from) {
      let writer: ComposedToolSession | undefined;
      const sessionId = `files-${Date.now()}-${randomUUID()}`;
      const toolset = agentToolset({ workspace, agentId: "default", get sessionId() { return writer?.sessionId ?? sessionId; },
        recorder: { recordProjectedEvidence: (row) => writer!.recordProjectedEvidence(row), assertWritable: () => writer!.assertWritable(),
          retainFileCheckpoint: (bytes, callId, cap) => writer!.retainFileCheckpoint(bytes, callId, cap) } });
      try {
        for (const [index, [tool, args]] of steps.entries()) {
          await runComposedTurn({ workspace, agentId: "default", sessionId, systemPrompt: "You are an AMC-governed agent.", prompt: JSON.stringify({ tool, arguments: args }),
            route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } }, routes: [stubProviderRoute()], transport: stubProviderTransport(),
            tools: toolset.seam, bindToolSession: (selected) => { writer = selected; }, credentials: { homeDir: credentials, env: {}, watch: false, projectDir: null, workspace: null },
            approvalMode: "default", approvalGate: { actionClass: "WRITE_HIGH", riskTier: "high", gatesClasses: approvalModeGatedClasses("default")!, onRaised: sayYes as never },
            ...(index > 0 ? { resume: { claimant: claimant() } } : from === undefined ? {} : { forkFrom: { parentSessionId: from, claimant: claimant() } }), keepOpen: index < steps.length - 1 });
        }
        return writer?.sessionId ?? sessionId; // a copy has a number of its own
      } finally { toolset.close(); }
    },
    close() {
      vi.unstubAllEnvs();
      for (const dir of [workspace, credentials, home]) rmSync(dir, { recursive: true, force: true });
    } };
}
