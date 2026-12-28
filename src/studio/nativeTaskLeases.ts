import type { Entry } from "./nativeTaskEntry.js";
import { ControlCheckpointRootInWorkspaceError, loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { planRequiresAgentLease } from "../tools/guards/compiledPolicyGuard.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { issueSessionLease } from "../leases/delegatedLease.js";
import { delegationChainView } from "../agent/delegationChain.js";
import { loadWorkloadTrustConfig } from "../identity/workload/workloadTrust.js";
import { LeasePrincipalRefused } from "../leases/leasePrincipal.js";
import { revokeLease, revokedLeaseIdSet } from "../leases/leaseStore.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { NativeTaskServiceError, type NativeTaskConfiguration, type NativeTaskView } from "./nativeTaskTypes.js";
import { timeWords } from "./chatTimes.js";
import type { NativeTaskDescriptors } from "./nativeTaskDescriptors.js";

const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
/** What did not end cleanly with the program of a chat, each in a sentence. */
type Unclean = Map<"writer" | "process" | "permission", string>;

/** Bind every lease operation to this task service's workspace and the life of the runtime. */
export function nativeTaskLeases(workspace: string, descriptors: NativeTaskDescriptors) {
  const unclean = new WeakMap<Entry, Unclean>();
  function uncleanOf(entry: Entry): Unclean {
    const known: Unclean = unclean.get(entry) ?? new Map();
    unclean.set(entry, known);
    return known;
  }
  /** The same for the view of the task. The permission counts only until it is revoked. */
  const cleanupOf = (entry: Entry): readonly string[] => [...uncleanOf(entry)].flatMap(([what, words]) => what === "permission" && entry.leaseId === undefined ? [] : words);
  /** P1-67: revoke a lease once. Throws when the signed revocation store cannot be verified or written, or no key signs it. */
  function revokeTaskLease(leaseId: string, reason: string): void {
    if (!revokedLeaseIdSet(workspace).has(leaseId)) revokeLease(workspace, leaseId, reason);
  }
  /** After the runtime is gone: revoke the lease this process minted for it, or say on the task why it still lapses on its own. */
  function retireLease(entry: Entry): void {
    try {
      if (entry.leaseId === undefined) return;
      revokeTaskLease(entry.leaseId, "native task runtime stopped");
      entry.leaseId = undefined;
    } catch {
      const next = entry.descriptor.closed ? "Archive closed task" : entry.descriptor.sessionId ? "Resume session" : entry.descriptor.retiringLeaseIds ? "End temporary permission" : null;
      const retry = next ? ` Once access is restored, choose ${next}.` : "";
      const words = `The task's temporary permission could not be revoked. It ends by itself ${timeWords(entry.times.lifetimeMs)} after its start. Ask the workspace owner to check access to the revocation list.${retry}`;
      uncleanOf(entry).set("permission", words);
      entry.error = `${entry.error ? `${entry.error} ` : ""}${words}`;
    } finally {
      entry.releaseLeaseClaim?.();
      entry.releaseLeaseClaim = undefined;
    }
  }
  /**
   * P1-67: under a compiled plan whose identity-binding requires a lease (L0-IDN-01), a lease for this runtime alone (its
   * agent, this task as the work order, the classes of its pinned signed tools, its own caps, at most the runtime's
   * lifetime). The token goes to the child alone. prepare records the id, and revokes the previous runtime's lease, only
   * once this runtime holds the session's writer claim, so a refused resume never touches another process's runtime.
   */
  function runtimeLease(entry: Entry, scope: NativeTaskConfiguration["scope"]): ReturnType<typeof issueSessionLease> | null {
    const d = entry.descriptor;
    if (d.tools !== "workspace") return null;
    let plan: ReturnType<typeof loadActiveCompiledPolicy>;
    try { plan = loadActiveCompiledPolicy(workspace); }
    catch (error) {
      if (error instanceof ControlCheckpointRootInWorkspaceError) throw new NativeTaskServiceError(error.code, 409, `${error.message} Nothing was started.`);
      throw new NativeTaskServiceError("POLICY_UNVERIFIED", 409, `The active compiled policy cannot be verified (${reasonOf(error)}). Nothing was started. Restore .amc/control-plan/ from backup, or recompile and reactivate.`);
    }
    const required = planRequiresAgentLease(plan);
    if (!required && !d.leaseId && !d.retiringLeaseIds) return null;
    if (scope.digest !== d.toolsDigest) throw new NativeTaskServiceError("SCOPE_CHANGED", 409,
      "The signed workspace tool scope changed. Review the current scope and create a new task; this task cannot silently adopt new grants.");
    // Reserve this task before minting a lease or retiring an abandoned handoff. A second
    // Studio must stop here even when the first runtime has yet to claim the session writer.
    entry.releaseLeaseClaim = descriptors.claimLeasedRuntime(d);
    if (d.retiringLeaseIds) revokeSuperseded(d.retiringLeaseIds);
    if (!required) return null;
    let lease: ReturnType<typeof issueSessionLease>;
    try {
      // P1-78: the lease names the task's Studio user when they are an active users.yaml user; none refuses here.
      // P2-25: that user roots the signed delegation chain the lease binds (lease v2).
      lease = issueSessionLease({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: d.agentId, workOrderId: d.taskId,
        principalKey: d.principalId.startsWith("session:") ? d.principalId.slice("session:".length) : null,
        ttlMs: entry.times.lifetimeMs, scopes: ["toolhub:execute"], executeActionClasses: [...new Set(scope.tools
          .filter(tool => !d.toolNames || d.toolNames.includes(tool.name)).map(t => t.actionClass).filter(isActionClass))],
        routeAllowlist: ["/native-task"], modelAllowlist: [d.model ?? d.provider], maxTokensPerMinute: d.maxTokens, maxRequestsPerMinute: d.maxSteps, maxCostUsdPerDay: null });
    } catch (error) {
      if (error instanceof LeasePrincipalRefused) throw new NativeTaskServiceError("PRINCIPAL_UNRESOLVED", 409, `${error.message}. Nothing was started. Sign in as an active workspace user.`);
      throw new NativeTaskServiceError("LEASE_UNAVAILABLE", 409, `The active compiled plan requires an agent lease for this runtime, and none could be minted (${reasonOf(error)}). Nothing was started.`);
    }
    entry.leaseId = lease.payload.leaseId; // From here stop() revokes it.
    entry.delegationChainDigest = lease.chain?.digest;
    return lease;
  }
  /** P2-25: the runtime lease's chain as it verifies now; an unreadable trust config or revocation list reads as refused. */
  function delegationView(entry: Entry): NativeTaskView["delegation"] {
    if (entry.delegationChainDigest === undefined) return null;
    try {
      return delegationChainView(workspace, entry.delegationChainDigest,
        { declaredServices: loadWorkloadTrustConfig(workspace)?.services ?? [], revokedIds: revokedLeaseIdSet(workspace) });
    } catch (error) {
      return { chainDigest: entry.delegationChainDigest, status: "refused", reason: reasonOf(error), links: [] };
    }
  }
  function taskLeaseIds(entry: Entry): string[] {
    return [...new Set([entry.descriptor.leaseId, entry.leaseId].filter((id): id is string => id !== undefined))];
  }
  function revokeSuperseded(previousLeases: readonly string[]): void {
    try { for (const leaseId of previousLeases) revokeTaskLease(leaseId, "superseded by a new native task runtime"); }
    catch { throw new NativeTaskServiceError("LEASE_UNREVOKED", 409,
      "The task could not continue because the previous runtime's permission could not be revoked. Ask the owner to check access to the revocation list, then choose Resume session."); }
  }
  function revokeForArchive(entry: Entry): void {
    try {
      for (const leaseId of [...(entry.descriptor.retiringLeaseIds ?? []), ...taskLeaseIds(entry)])
        revokeTaskLease(leaseId, "native task archived");
    }
    catch { throw new NativeTaskServiceError("LEASE_UNREVOKED", 409,
      "The task's permission could not be revoked, so nothing was archived. Ask the owner to check access to the revocation list, then choose Archive closed task."); }
    entry.leaseId = undefined;
  }
  function pendingRetirement(entry: Entry): boolean {
    return !entry.descriptor.sessionId && !!entry.descriptor.retiringLeaseIds?.length && !entry.client &&
      !entry.preparation && !entry.finishing && (entry.state === "failed" || entry.state === "released");
  }
  function endProvisionalLease(entry: Entry, record: () => void): void {
    // A sessionless task can neither resume nor archive. Retrying this step must never start a worker.
    const release = descriptors.claimLeasedRuntime(entry.descriptor);
    try {
      try {
        for (const id of entry.descriptor.retiringLeaseIds ?? []) revokeTaskLease(id, "interrupted task startup");
      } catch {
        throw new NativeTaskServiceError("LEASE_UNREVOKED", 409,
          "Studio could not confirm that permission ended. Ask the owner to check the revocation list, then choose End temporary permission again.");
      }
      record();
      entry.leaseId = undefined;
    } finally { release(); }
  }
  return { uncleanOf, cleanupOf, taskLeaseIds, runtimeLease, delegationView, retireLease, revokeSuperseded, revokeForArchive, pendingRetirement, endProvisionalLease };
}
