import type { ToolApprovalSeam } from "../agent/approvalGate.js";
import { loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD, type PersonWait } from "./acpRuntimeContracts.js";

/**
 * How long past its approval's expiry a wait is still confirmed. The approvals engine settles an expired request within
 * one poll; a wait still open well after that is stuck, and an unconfirmed wait reads to the client as a runtime that
 * stopped answering.
 */
export const PERSON_WAIT_STALE_MS = 60_000;

/** The approvals a session's turn waits on now: from the engine raising each request until the seam's answer. */
export class PersonWaits {
  private readonly byCall = new Map<string, PersonWait>();

  constructor(private readonly workspace: string, private readonly agentId: string) {}

  /** The seam raised a signed request: the turn now waits on its approvers, until the request's own expiry at most. */
  raised(event: { readonly approvalRequestId: string; readonly toolCallId: string }): void {
    let expiresTs: number;
    try { expiresTs = loadApprovalRequestRecord({ workspace: this.workspace, agentId: this.agentId, approvalRequestId: event.approvalRequestId }).expiresTs; }
    catch { return; } // an unreadable request is settled by the engine at its next poll; nothing is confirmed meanwhile
    this.byCall.set(event.toolCallId, { kind: "approval", approvalRequestId: event.approvalRequestId, expiresTs });
  }

  /** The same seam, ending the wait when its answer (grant, denial, expiry, withdrawal or failure) settles. */
  track(seam: ToolApprovalSeam): ToolApprovalSeam {
    return { request: async ask => { try { return await seam.request(ask); } finally { this.byCall.delete(ask.toolCallId); } } };
  }

  /** The wait that ends first, or null when the turn waits on nobody. */
  current(): PersonWait | null {
    let first: PersonWait | null = null;
    for (const wait of this.byCall.values()) if (first === null || wait.expiresTs < first.expiresTs) first = wait;
    return first;
  }
}

/** The heartbeat a client asked for at initialize (`personWaits`), or null when it did not opt in. */
export function negotiatedPersonWaitBeatMs(clientExtension: Readonly<Record<string, unknown>> | null): number | null {
  const asked = clientExtension?.personWaits as { format?: unknown; heartbeatMs?: unknown } | undefined;
  return asked?.format === PERSON_WAIT_FORMAT && Number.isSafeInteger(asked.heartbeatMs)
    && (asked.heartbeatMs as number) >= 50 && (asked.heartbeatMs as number) <= 60_000 ? asked.heartbeatMs as number : null;
}

/**
 * One prompt's notices, called on the prompt's poll tick: the wait when it starts and every `beatMs` while it lasts,
 * then `wait: null`. The tick runs on the runtime's own event loop, so a runtime that hangs stops confirming.
 */
export function personWaitBeacon(notify: (method: string, params: unknown) => void, sessionId: string, beatMs: number,
  read: () => PersonWait | null, now: () => number = Date.now): () => void {
  let last = 0, announced = false;
  return () => {
    const wait = read();
    if (wait !== null && now() >= wait.expiresTs + PERSON_WAIT_STALE_MS) return; // stuck past its expiry: no longer confirmed
    if (wait !== null && (!announced || now() - last >= beatMs)) {
      notify(PERSON_WAIT_METHOD, { sessionId, wait }); last = now(); announced = true;
    } else if (wait === null && announced) {
      notify(PERSON_WAIT_METHOD, { sessionId, wait: null }); announced = false;
    }
  };
}
