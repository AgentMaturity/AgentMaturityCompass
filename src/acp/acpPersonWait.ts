import type { ToolApprovalSeam } from "../agent/approvalGate.js";
import type { AgentToolSeam } from "../agent/toolSeam.js";
import { loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { a4FloorFor, defaultApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD, type PersonWait } from "./acpRuntimeContracts.js";

/**
 * How long past its approval's expiry a wait is still confirmed. The approvals engine settles an expired request within
 * one poll; a wait still open well after that is stuck, and an unconfirmed wait reads to the client as a runtime that
 * stopped answering.
 */
export const PERSON_WAIT_STALE_MS = 60_000;

/** The most one turn may wait on people in total, whatever a policy allows: 24 hours. */
export const PERSON_WAIT_HARD_CAP_MS = 24 * 60 * 60_000;

/**
 * Review M1-1/M1-3: the most one turn may wait on people in total, read from where approvals get their lifetime
 * (src/approvals/approvalEngine.ts, approvalCreationRule): the longest class rule in the signed approval policy, raised
 * to the policy's `a4.maxTtlMinutes` (an effect gate may raise a rule that far), cut by the organisation floor's
 * `approvalQuorum.maxTtlMinutes`, plus the stale grace; never above PERSON_WAIT_HARD_CAP_MS. With no policy file the
 * default policy counts (the engine installs it at the first ask). An unsigned or unreadable policy, or a refused floor,
 * raises no approval at all, so no wait is justified: 0.
 */
export function personWaitCeilingMs(workspace: string): number {
  let policy;
  try {
    const verified = loadVerifiedApprovalPolicy(workspace);
    if (verified.verdict === "unsigned") return 0;
    policy = verified.policy ?? defaultApprovalPolicy();
  } catch { return 0; }
  const managed = loadManagedState();
  if (managed.state === "refused") return 0;
  const rules = Object.values(policy.approvalPolicy.actionClasses).map(rule => rule?.ttlMinutes ?? 0);
  let minutes = Math.max(0, ...rules, a4FloorFor(policy).maxTtlMinutes ?? 0);
  const floor = managed.state === "active" ? managed.policy.floor.approvalQuorum?.maxTtlMinutes : undefined;
  if (floor !== undefined) minutes = Math.min(minutes, floor);
  return Math.min(PERSON_WAIT_HARD_CAP_MS, minutes * 60_000 + PERSON_WAIT_STALE_MS);
}

/** The approvals a session's turn waits on now: from the engine raising each request until the seam's answer. */
export class PersonWaits {
  private readonly byCall = new Map<string, PersonWait>();
  private readonly running = new Set<string>();

  constructor(private readonly workspace: string, private readonly agentId: string) {}

  /** The seam raised a signed request: the turn now waits on its approvers, until the request's own expiry at most. */
  raised(event: { readonly approvalRequestId: string; readonly toolCallId: string }): void {
    let expiresTs: number;
    try { expiresTs = loadApprovalRequestRecord({ workspace: this.workspace, agentId: this.agentId, approvalRequestId: event.approvalRequestId }).expiresTs; }
    catch { return; } // an unreadable request is settled by the engine at its next poll; nothing is confirmed meanwhile
    this.byCall.set(event.toolCallId, { kind: "approval", approvalRequestId: event.approvalRequestId, expiresTs });
  }

  /** A wait that somebody else counts ended (src/agent/helperQuestions.ts). */
  settled(toolCallId: string): void { this.byCall.delete(toolCallId); }

  /** The same seam, ending the wait when its answer (grant, denial, expiry, withdrawal or failure) settles. */
  track(seam: ToolApprovalSeam): ToolApprovalSeam {
    return { request: async ask => { try { return await seam.request(ask); } finally { this.byCall.delete(ask.toolCallId); } } };
  }

  /**
   * Review M1-2: the gated tool seam, counting every call in flight, so a wait is confirmed only while each running call
   * can be one waiting on a person. A sibling call that runs (or hangs) meanwhile ends the confirmation, and the client's
   * work clock times the turn again until it finishes.
   * ponytail: counted, not matched by id (a Code Mode sub-call's wait is raised under its own id, not its program's), so
   * two waits inside one program beside a hung sibling still read as covered; match by root call id if that matters.
   */
  timeCalls(seam: AgentToolSeam): AgentToolSeam {
    return { ...seam, execute: async request => {
      this.running.add(request.callId);
      try { return await seam.execute(request); } finally { this.running.delete(request.callId); }
    } };
  }

  /** The wait that ends first, or null when the turn waits on nobody or another call is running beside the waits. */
  current(): PersonWait | null {
    if (this.running.size > this.byCall.size) return null;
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
  let last = 0, announced: string | null = null;
  return () => {
    const wait = read();
    if (wait !== null && now() >= wait.expiresTs + PERSON_WAIT_STALE_MS) return; // stuck past its expiry: no longer confirmed
    // A client ignores a wait whose approval changes with no end in between (review M1-1), so the end is said first.
    if (announced !== null && wait?.approvalRequestId !== announced) { notify(PERSON_WAIT_METHOD, { sessionId, wait: null }); announced = null; }
    if (wait !== null && (announced === null || now() - last >= beatMs)) {
      notify(PERSON_WAIT_METHOD, { sessionId, wait }); last = now(); announced = wait.approvalRequestId;
    }
  };
}
