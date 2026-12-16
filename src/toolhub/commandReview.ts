import type { ApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { commandInputs } from "./commandArguments.js";

interface LiveIntent {
  request: { agentId: string; toolName: string };
  intentId: string;
  approvalRequestId?: string;
  settingsRefusal?: string;
}

/** Only the live command supplies the identity when a file fails verification.
 * A failed read can stop that command. A later successful read cannot reopen it. */
export function commandReviewHolds(intents: ReadonlyMap<string, LiveIntent>) {
  function hold(intent: LiveIntent) {
    if (Object.hasOwn(commandInputs, intent.request.toolName)) {
      intent.settingsRefusal ??= "The approval or settings for this request could not be verified. Request this action again.";
    }
  }
  return {
    onInvalidContext(request: ApprovalRequestRecord) {
      const intent = intents.get(request.intentId);
      if (intent?.request.agentId === request.agentId && intent.approvalRequestId === request.approvalRequestId) hold(intent);
    },
    onUnavailableRequest(approvalRequestId: string, agentId?: string) {
      for (const intent of intents.values()) {
        if (intent.approvalRequestId === approvalRequestId && (!agentId || agentId === intent.request.agentId)) hold(intent);
      }
    },
    // Compare only the full set of trusted rows, before any user filters or pagination.
    onInventory(agentId: string, requests: readonly ApprovalRequestRecord[]) {
      const verified = new Map(requests.filter(row => row.agentId === agentId).map(row => [row.approvalRequestId, row.intentId]));
      for (const intent of intents.values()) {
        if (intent.request.agentId === agentId && intent.approvalRequestId &&
            verified.get(intent.approvalRequestId) !== intent.intentId) hold(intent);
      }
    }
  };
}
