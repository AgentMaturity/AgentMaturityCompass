import { resolve } from "node:path";
import { z } from "zod";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { getWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { deletionTargetSchema, holdVerdict, LegalHoldRegistryError, readLegalHoldRegistry, withLegalHoldLock } from "./legalHoldRegistry.js";
import type { DeletionRequest, HoldVerdict } from "./types.js";

type Clear = Extract<HoldVerdict, { verdict: "clear" }>;
type Refused = Exclude<HoldVerdict, Clear>;
type DenialAuditRequest = Omit<DeletionRequest, "target"> & { target: Partial<Pick<DeletionRequest["target"], "kind">> };
const term = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const requestSchema = z.strictObject({ workspace: z.string().min(1).refine(value => value.trim().length > 0), executor: term,
  target: z.lazy(() => deletionTargetSchema) });
export class DeletionDenied extends Error {
  readonly verdict: Refused;
  readonly auditPersisted: boolean;
  constructor(verdict: Refused, auditPersisted: boolean) {
    super(`Deletion denied: ${verdict.verdict === "held" ? `held (${verdict.holdIds.slice(0, 8).join(",")})` : verdict.reason}`);
    this.name = "DeletionDenied"; this.verdict = Object.freeze({ ...verdict,
      ...(verdict.verdict === "held" ? { holdIds: Object.freeze([...verdict.holdIds]) } : {}) });
    this.auditPersisted = auditPersisted;
  }
}
function deny(request: DenialAuditRequest, verdict: Refused): never {
  let persisted = false;
  try {
    const audit = appendOpsAuditEvent({ workspace: request.workspace,
      auditType: verdict.verdict === "held" ? "DELETION_DENIED_HELD" : "DELETION_DENIED_HOLD_UNKNOWN", severity: "HIGH",
      payload: { executor: request.executor, target: request.target, holdVerdict: verdict } });
    persisted = Boolean(audit.eventId && /^[a-f0-9]{64}$/.test(audit.eventHash));
  } catch { /* Audit unavailability never permits the deletion. */ }
  throw new DeletionDenied(verdict, persisted);
}
function invalidRequestAudit(request: unknown): DenialAuditRequest | undefined {
  const candidate = request && typeof request === "object" ? request as Partial<DeletionRequest> : undefined;
  const explicit = requestSchema.shape.workspace.safeParse(candidate?.workspace);
  const workspace = explicit.success ? explicit : requestSchema.shape.workspace.safeParse(getWorkspaceScope());
  if (!workspace.success) return undefined;
  const executor = term.safeParse(candidate?.executor);
  const kind = deletionTargetSchema.shape.kind.safeParse(candidate?.target?.kind);
  return { workspace: resolve(workspace.data), executor: executor.success ? executor.data : "invalid-deletion-request",
    target: kind.success ? { kind: kind.data } : {} };
}
function normalized(request: DeletionRequest): DeletionRequest {
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) {
    const verdict = { verdict: "unknown", reason: "registry_unreadable" } as const;
    const auditRequest = invalidRequestAudit(request);
    if (auditRequest) return deny(auditRequest, verdict);
    throw new DeletionDenied(verdict, false);
  }
  return { ...parsed.data, workspace: resolve(parsed.data.workspace), target: { ...parsed.data.target,
    ...(parsed.data.target.sessionIds ? { sessionIds: [...new Set(parsed.data.target.sessionIds)].sort() } : {}),
    ...(parsed.data.target.sessionHashes ? { sessionHashes: [...new Set(parsed.data.target.sessionHashes)].sort() } : {}) } };
}
/** SQLite and control-file locks already wait up to five seconds. Never replay a partly written audit. */
export function storeBusy(error: unknown): boolean {
  for (let depth = 0; depth < 8 && error instanceof Error; depth++, error = error.cause) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "LOCK_TIMEOUT" || /^SQLITE_(?:BUSY|LOCKED)(?:_|$)/.test(code ?? "")) return true;
    if (error instanceof DeletionDenied && error.verdict.verdict === "unknown" && error.verdict.reason === "store_busy") return true;
  }
  return false;
}
function denyUnavailable(request: DeletionRequest, error: unknown): never {
  return deny(request, { verdict: "unknown", reason: storeBusy(error) ? "store_busy" : "registry_unreadable" });
}
function assertUnlocked(request: DeletionRequest): Clear {
  const verdict = holdVerdict({ workspace: request.workspace, target: request.target });
  if (verdict.verdict !== "clear") return deny(request, verdict);
  try {
    const audit = appendOpsAuditEvent({ workspace: request.workspace, auditType: "DELETION_ALLOWED", payload: {
      executor: request.executor, target: request.target, holdVerdict: verdict } });
    if (!audit.eventId || !/^[a-f0-9]{64}$/.test(audit.eventHash)) throw new Error("audit_unacknowledged");
  } catch (error) { return denyUnavailable(request, error); }
  return verdict;
}
/** Preflight only; use withDeletionGate to keep the hold writer lock across the actual synchronous effect. */
export function assertDeletionAllowed(request: DeletionRequest): Clear {
  const call = normalized(request);
  let entered = false;
  try { return withLegalHoldLock(call.workspace, () => { entered = true; return assertUnlocked(call); }); }
  catch (error) {
    if (entered || error instanceof DeletionDenied) throw error;
    return denyUnavailable(call, error);
  }
}
/** Native async functions and PromiseLike returns are refused; the callback must perform its effect synchronously. */
export function withDeletionGate<T>(request: DeletionRequest, operation: () => T & (T extends PromiseLike<unknown> ? never : unknown)): T {
  const call = normalized(request);
  if (typeof operation !== "function" || operation.constructor.name === "AsyncFunction")
    return deny(call, { verdict: "unknown", reason: "registry_unreadable" });
  let entered = false;
  try {
    return withLegalHoldLock(call.workspace, () => {
      entered = true; assertUnlocked(call);
      const result = operation();
      if (result && (typeof result === "object" || typeof result === "function") && "then" in result && typeof result.then === "function")
        return deny(call, { verdict: "unknown", reason: "registry_unreadable" });
      return result;
    });
  } catch (error) {
    // A callback error is unrelated to hold admission and must retain its original error contract.
    if (entered || error instanceof DeletionDenied) throw error;
    return denyUnavailable(call, error);
  }
}
/** An unset scope never guesses another workspace from a deletion path. */
export function resolveDeletionWorkspace(workspace?: string): string {
  const scoped = workspace ?? getWorkspaceScope();
  if (scoped !== undefined) {
    if (typeof scoped !== "string" || !scoped.trim()) throw new DeletionDenied({ verdict: "unknown", reason: "registry_unreadable" }, false);
    return resolve(scoped);
  }
  const fallback = process.cwd();
  try {
    const snapshot = readLegalHoldRegistry(fallback);
    if (loadActiveCompiledPolicy(fallback) || !snapshot.headMissing || snapshot.holdsChecked) throw new Error("scope_required");
    return resolve(fallback);
  } catch (error) {
    // A checkpoint root inside the workspace keeps its own name (P0-57); any other failure leaves the fallback unmapped.
    throw new DeletionDenied(error instanceof LegalHoldRegistryError && error.verdict.reason === "control_checkpoint_root_in_workspace"
      ? error.verdict : { verdict: "unknown", reason: "tenant_unmapped" }, false);
  }
}
