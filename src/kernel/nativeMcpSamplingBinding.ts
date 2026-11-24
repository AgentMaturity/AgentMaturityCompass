import type { RouteFailover } from "../agent/routeFailover.js";
import type { ToolApprovalSeam } from "../agent/approvalGate.js";
import { markApprovalConsumed } from "../approvals/approvalChainStore.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import type { createNativeMcpSampling } from "../mcp/nativeMcpSampling.js";
import { samplingModel } from "../mcp/nativeMcpSamplingModel.js";
import type { SessionOpenParams } from "../session/sessionApiTypes.js";
import type { SessionService } from "../session/sessionService.js";
import type { ComposedTurnOptions } from "./agentLoopRunner.js";
import type { LlmSeamService } from "./services/llmServices.js";

export interface ComposedMcpSampling {
  readonly controller: ReturnType<typeof createNativeMcpSampling>;
  readonly params: (providerId: string, maxTokens: number) => Record<string, unknown>;
}

export function bindMcpSampling(sampling: ComposedMcpSampling, options: ComposedTurnOptions, session: SessionService,
  identity: SessionOpenParams, approval: ToolApprovalSeam | null, llm: LlmSeamService, credentials: CredentialsService, failover?: RouteFailover): void {
  const { runLimits } = options;
  const currentRoute = () => failover?.current(options.route) ?? options.route;
  // The signed workspace budget is shared. The driver's private run totals cannot account for a separate transcript.
  const refusal = options.planMode !== undefined ? "plan-mode" : runLimits?.maxTotalTokens !== undefined || runLimits?.maxCostUsd !== undefined ? "run-cap" : undefined;
  sampling.controller.bind({ workspace: options.workspace, agentId: options.agentId,
    approval, ...(refusal === undefined ? {} : { refusal }), ...(options.tools?.extensionHooks === undefined ? {} : { hooks: options.tools.extensionHooks }),
    consume: (approvalRequestId, id) => !markApprovalConsumed({ workspace: options.workspace, agentId: options.agentId, approvalRequestId, executionId: id,
      reason: "sampling approval spent before model dispatch" }).replay,
    readEvents: () => session.readEvents(), recordProjectedEvidence: row => session.recordProjectedEvidence(row), assertWritable: () => session.assertWritable(),
    model: () => {
      const route = currentRoute();
      const pinned = route.pinned ?? llm.pin(route);
      return { ...samplingModel({ parent: session, identity, route: pinned, credentials,
        params: maxTokens => sampling.params(pinned.providerId, maxTokens),
        makeRuntime: (child, childCredentials) => llm.runtimeForSession(child, childCredentials) }), isCurrent: () => {
        const current = currentRoute();
        return current.providerId === pinned.providerId && current.model === pinned.model;
      } };
    } });
}
