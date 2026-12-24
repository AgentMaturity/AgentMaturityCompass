/**
 * A program that lets an agent work is called when a step waits for the yes of a person. The function only tells: what it
 * returns counts for nothing. A person answers, with a name, a role and a reason, through `client.approve` or `denyApproval`.
 */
import { AMCNativeClient, type AMCNativeClientOptions } from "./nativeAgentClient.js";
import { AMCNativeInputError, AMCNativeRefusedError } from "./nativeAgentErrors.js";
import { decideThroughCli, type AMCNativeApproval, type AMCNativePendingApproval } from "./nativeCli.js";
import { bindPersonWaitWatch } from "./nativeSdkLaunch.js";

export interface WaitingQuestion {
  readonly sessionId: string;
  readonly approvalRequestId: string;
  /** When the question ends by itself, and the step is refused. */
  readonly expiresAt: Date;
  /** The kind of the step and its risk, never the tool or its files: the page Approvals and `amc approvals show` have those. null when AMC could not read its list of open questions. */
  readonly step: AMCNativePendingApproval | null;
}

/** Starts a client and calls `onQuestion` once for each question that its agent waits on, until the client is closed. */
export async function watchApprovals(options: AMCNativeClientOptions, onQuestion: (question: WaitingQuestion) => unknown): Promise<AMCNativeClient> {
  if (typeof onQuestion !== "function") throw new AMCNativeInputError("Give a function that shows the question to a person.");
  const told = new Set<string>();
  let client: AMCNativeClient;
  const tell = async (sessionId: string, approvalRequestId: string, expiresTs: number): Promise<void> => {
    let step: AMCNativePendingApproval | null = null;
    try {
      const open = await client.pendingApprovals();
      step = open.find(one => one.approvalRequestId === approvalRequestId) ?? null;
      if (step === null) return; // Somebody has answered already.
    } catch { /* The question waits all the same, so the program hears of it. */ }
    if (client.state !== "open") return;
    try { await onQuestion({ sessionId, approvalRequestId, expiresAt: new Date(expiresTs), step }); }
    catch { process.emitWarning("The function that shows a question of AMC failed. The question still waits for a person.", "AMCApprovalWarning"); }
  };
  client = await AMCNativeClient.start(bindPersonWaitWatch({ ...options }, (sessionId, wait) => {
    // The runtime repeats the sign while it waits, and each look at the list starts a whole amc.
    if (told.has(wait.approvalRequestId)) return;
    told.add(wait.approvalRequestId);
    void tell(sessionId, wait.approvalRequestId, wait.expiresTs);
  }));
  if (!client["personWaits"]) {
    await client.close();
    throw new AMCNativeRefusedError(-32601, "This AMC does not say when it waits for a person. Install a newer one.");
  }
  return client;
}

/** The no of a person, recorded as `amc approvals deny` records it. The step is refused and the agent goes on without it. */
export function denyApproval(client: AMCNativeClient, input: Omit<AMCNativeApproval, "mode">): Promise<void> {
  return decideThroughCli(client["cli"], client["agentId"], input, "deny");
}
