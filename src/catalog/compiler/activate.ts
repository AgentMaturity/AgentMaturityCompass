/**
 * Activating a signed control plan and loading it at runtime (P1-12). The active plan lives in a signed control
 * journal (`.amc/control-plan/heads/`, kind `compiled-control-plan`) whose host-local checkpoint and signer pin sit
 * outside the workspace, so deleting, truncating or rolling back the journal is an integrity failure, never "no
 * policy". Every read verifies the journal whole, then the plan inside the entry it read: digest recomputed from that
 * content and its CONTROL_PLAN signature, in the same read. An active plan is what makes a workspace a regulated
 * profile: one that does not verify refuses the session. Signatures checked against the workspace's own keys are a
 * local audit trail, not portable trust (P0-09).
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { journalEntrySchema, signedControlJournalEntryPath } from "../../lifecycle/signedControlJournalRecords.js";
import { consumeApprovedExecution, verifyApprovalForExecution } from "../../approvals/approvalEngine.js";
import { withControlFileLock } from "../../lifecycle/controlFileLock.js";
import { appendSignedControlJournal, controlCheckpointDir, readSignedControlJournal, SignedControlJournalError,
  type SignedControlJournalSnapshot } from "../../lifecycle/signedControlJournal.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { digestOf } from "../digest.js";
import { loadAdmittedCatalog } from "../admission/gate.js";
import { verifyCatalogLock } from "../lockfile.js";
import { shownReviewStatus } from "../governance/support.js";
import type { ControlRecord, EnforcementPoint } from "../types.js";
import { assertCatalogRefresh, assertRecordedCatalogRefresh, catalogApprovalRules, catalogRefreshIntent, type CatalogRefreshBinding } from "./catalogRefresh.js";
import { inspectPlanStorage } from "../../residency/checkEgress.js";
import { PARAMETERS } from "./runtimePolicy.js";
import { CONTROL_PLAN_REVIEW_TOOL, assertSignedPlan, planReviewIntent, planWeakenings } from "./sign.js";
import type { CompiledPlan, EffectiveRuntimePolicy, SignedPlan } from "./types.js";

const KIND = "compiled-control-plan" as const;
const root = (workspace: string): string => join(resolve(workspace), ".amc", "control-plan");
const hexOf = (digest: string): string => digest.replace(/^sha256:/, "");

/** What one activation records: the signed plan and the review decision that authorized it. */
interface Activation {
  schema: "amc.control-plan-activation/v1";
  plan: CompiledPlan;
  signature: SignedPlan["signature"];
  compiledAt: string;
  approvalRequestId: string;
  refresh?: CatalogRefreshBinding;
  storageRegistrySha256?: string;
}

/** A control the active plan puts in force, with its catalog binding and review state. */
export interface ActiveControl {
  readonly controlId: string;
  readonly controlVersion: string;
  /** The points the catalog binds the control to. */
  readonly points: readonly EnforcementPoint[];
  /** The points where the control contributes a compiled parameter; a point without one compiles to nothing. */
  readonly compiledPoints: readonly EnforcementPoint[];
  readonly review: ControlRecord["review"]["status"];
}

/** The verified active plan. Every field derives from the journal entry and catalog bytes verified in one read. */
export interface ActiveCompiledPolicy {
  readonly revision: number;
  /** Identity of the journal head this was loaded from; a session pins it. */
  readonly entrySha256: string;
  readonly planDigest: string;
  readonly profileSha256: string;
  readonly lockDigest: string;
  readonly runtimePolicy: EffectiveRuntimePolicy;
  readonly controls: readonly ActiveControl[];
  /** The tenant and deployment the plan's profile names, from the verified plan; null for a plan compiled before P1-78. */
  readonly deployment: { readonly tenantId: string; readonly deploymentId: string } | null;
}

/** Structure, then the plan's own digest and CONTROL_PLAN signature, over the payload the journal just verified. */
function verifiedActivation(workspace: string, payload: unknown): Activation {
  const a = payload as Partial<Activation> | null;
  if (a?.schema !== "amc.control-plan-activation/v1" || !a.plan || !a.signature || typeof a.approvalRequestId !== "string") {
    throw new Error("not a version 1 control-plan activation");
  }
  assertSignedPlan(workspace, { plan: a.plan, signature: a.signature }, "control plan");
  if (a.plan.status !== "ready") throw new Error("the control plan is blocked; only a ready plan can be active");
  return a as Activation;
}

function readJournal(workspace: string, recover = false): SignedControlJournalSnapshot<Activation> {
  return readSignedControlJournal({ workspace, controlKind: KIND, journalDir: join(root(workspace), "heads"),
    parsePayload: (payload) => verifiedActivation(workspace, payload), recoverPendingPublication: recover });
}

/**
 * P0-57: the workspace contains the host-local control checkpoint root (the default under HOME, when HOME is the
 * workspace or inside it), so no plan in it can be verified. Its own refusal, never "restore the plan". The message names
 * the variable and the condition but no host path: callers return it in API responses and model-visible tool denials.
 */
export class ControlCheckpointRootInWorkspaceError extends Error {
  readonly code = "CONTROL_CHECKPOINT_ROOT_IN_WORKSPACE" as const;
  constructor() {
    super("The control checkpoint root (AMC_CONTROL_CHECKPOINT_DIR, default ~/.amc/control-checkpoints) is inside this workspace, "
      + "so its compiled control plan cannot be verified. Set AMC_CONTROL_CHECKPOINT_DIR to a directory outside the workspace.");
    this.name = "ControlCheckpointRootInWorkspaceError";
  }
}

/** Whether the workspace contains the control checkpoint root, where no signed control journal can be read or written. */
export function checkpointRootInWorkspace(workspace: string): boolean {
  try { controlCheckpointDir(workspace, KIND); return false; } catch (error) { if (error instanceof SignedControlJournalError) return true; throw error; }
}

/**
 * P0-57, fail closed: with the checkpoint root inside the workspace nothing anchors the journal outside it, so "no plan"
 * cannot be told apart from a deleted one (a plan activated under an outside root, then the variable unset and
 * `.amc/control-plan/` removed). Every read refuses by name until AMC_CONTROL_CHECKPOINT_DIR leaves the workspace.
 */
function assertCheckpointRootOutside(workspace: string): void {
  if (checkpointRootInWorkspace(workspace)) throw new ControlCheckpointRootInWorkspaceError();
}

/** Identity of the active journal head, or null when no plan was ever activated. Throws on any integrity failure. */
export function activeControlPlanHead(workspace: string): string | null {
  assertCheckpointRootOutside(workspace);
  return readJournal(workspace).entrySha256;
}

/**
 * The active plan itself (verified journal, digest and signature, in one read), or null when no plan was ever activated:
 * the baseline activateControlPlan checks weakenings against. Throws on any integrity failure.
 */
export function activeControlPlan(workspace: string): CompiledPlan | null {
  assertCheckpointRootOutside(workspace);
  return readJournal(workspace).payload?.plan ?? null;
}

/**
 * The journal reader has already verified the entire signature chain, host checkpoint and signer.
 * Follow that exact head back through consecutive refreshes only. Check the reread bytes against
 * the pinned predecessor hash at every step so a concurrent replacement cannot supply the origin.
 */
function originalActivation(workspace: string, latest: Activation, head: string, revision: number): Activation {
  if (!latest.refresh) return latest;
  const dir = join(root(workspace), "heads");
  let expected = head, child: Activation | undefined;
  for (let number = revision; number > 0; number--) {
    const bytes = readFileSync(signedControlJournalEntryPath(dir, number));
    if (sha256Hex(bytes) !== expected) throw new Error("The activation journal changed during review");
    const entry = journalEntrySchema.parse(JSON.parse(bytes.toString("utf8")));
    if (entry.controlKind !== KIND || entry.revision !== number) throw new Error("Wrong activation revision");
    const current = child ? verifiedActivation(workspace, entry.payload) : latest;
    if (child) {
      if (child.refresh?.previousPlanDigest !== current.plan.digest) throw new Error("Wrong previous activation");
      assertRecordedCatalogRefresh(current.plan, child.plan);
    }
    if (!current.refresh) return current;
    const { projectId, gateId, previousEntrySha256 } = current.refresh;
    if (!gateId || !projectId || projectId !== latest.refresh.projectId || gateId !== latest.refresh.gateId ||
        projectId !== current.plan.profile.deployment?.deploymentId || !entry.previousEntrySha256 ||
        previousEntrySha256 !== entry.previousEntrySha256) throw new Error("The catalog review changed its project, gate or predecessor");
    expected = entry.previousEntrySha256;
    child = current;
  }
  throw new Error("Missing original activation");
}

/** Keep the latest review separate from the signed activation that completed the project's original gate. */
export function activeControlSnapshot(workspace: string): { signed: Activation; original: Activation; entrySha256: string } | null {
  assertCheckpointRootOutside(workspace);
  const { payload: signed, entrySha256, revision } = readJournal(workspace);
  if (!signed || !entrySha256) return null;
  return { signed, entrySha256, original: originalActivation(workspace, signed, entrySha256, revision) };
}

/**
 * The active compiled policy, or null when no plan was ever activated. Throws when the journal, the plan's signature
 * or digest, or the shipped catalog against the plan's lockfile does not verify: the caller refuses the session.
 */
export function loadActiveCompiledPolicy(workspace: string): ActiveCompiledPolicy | null {
  assertCheckpointRootOutside(workspace);
  const journal = readJournal(workspace);
  if (journal.integrity === "uninitialized" || !journal.payload) return null;
  const { plan } = journal.payload;
  const catalog = loadAdmittedCatalog();
  const lock = verifyCatalogLock(plan.lock, catalog);
  if (!lock.ok) {
    const first = lock.mismatches[0];
    throw Object.assign(new Error(`the shipped catalog differs from the active plan's lockfile (${first?.path}: expected ${first?.expected}, found ${first?.actual}); recompile and reactivate`),
      { code: "ACTIVE_PLAN_LOCK_MISMATCH" });
  }
  const controls = plan.requirements.filter((r) => r.applicability !== "not_applicable").map((r): ActiveControl => {
    const record = catalog.controls.get(r.controlId);
    if (!record || record.version !== r.controlVersion) throw new Error(`control ${r.controlId}@${r.controlVersion} is not in the shipped catalog`);
    const compiledPoints = [...new Set(record.binding.parameters.flatMap((p) => PARAMETERS.find((spec) => spec.pattern.test(p.name))?.point ?? []))];
    const compiled = r; // the plan row: its support is effectiveSupport's result, compiled into the plan (P1-34)
    return { controlId: r.controlId, controlVersion: r.controlVersion, points: record.binding.points, compiledPoints, review: shownReviewStatus(record, compiled.support) };
  });
  return { revision: journal.revision, entrySha256: journal.entrySha256 ?? "", planDigest: plan.digest, profileSha256: plan.profile.sha256,
    lockDigest: digestOf(plan.lock), runtimePolicy: plan.runtimePolicy, controls, deployment: plan.profile.deployment ?? null };
}

export interface ActivateInput {
  workspace: string;
  signed: Pick<SignedPlan, "plan" | "signature" | "compiledAt">;
  /** The approved plan review (`amc catalog compile --request-review`) and the agent id it was filed under. */
  approvalRequestId: string;
  reviewAgentId: string;
  allowWeakening?: boolean;
  /** A separately reviewed, pinned, decision-preserving catalog migration. */
  refresh?: CatalogRefreshBinding;
  storageRegistrySha256?: string;
}

/**
 * Makes a signed, ready plan the workspace's active compiled policy. Owner mode only. Mirrors signing's gates against
 * the active plan (every weakening refused unless `allowWeakening`), requires the shipped catalog to match the plan's
 * lockfile, and requires the plan review approved for exactly this plan; the approval is consumed.
 */
export function activateControlPlan(input: ActivateInput): { revision: number; weakenings: string[] } {
  const workspace = resolve(input.workspace);
  assertOwnerMode(workspace, "catalog compile");
  const next: Activation = { schema: "amc.control-plan-activation/v1", plan: input.signed.plan, signature: input.signed.signature,
    compiledAt: input.signed.compiledAt, approvalRequestId: input.approvalRequestId, ...(input.refresh ? { refresh: input.refresh } : {}),
    ...(input.storageRegistrySha256 ? { storageRegistrySha256: input.storageRegistrySha256 } : {}) };
  verifiedActivation(workspace, next);
  const lock = verifyCatalogLock(next.plan.lock, loadAdmittedCatalog());
  if (!lock.ok) throw new Error("the shipped catalog differs from the plan's lockfile; recompile against this catalog");
  return withControlFileLock({ root: root(workspace), name: "activation", operation: () => {
    const previous = readJournal(workspace, true);
    if (next.refresh) {
      if (!previous.payload || previous.entrySha256 !== next.refresh.previousEntrySha256 ||
        previous.payload.plan.digest !== next.refresh.previousPlanDigest || next.plan.profile.deployment?.deploymentId !== next.refresh.projectId) {
        throw new Error("The catalog review no longer matches the active project and plan");
      }
      assertCatalogRefresh(previous.payload.plan, next.plan);
    }
    const found = next.refresh ? [] : planWeakenings(previous.payload?.plan ?? null, next.plan);
    if (found.length > 0 && input.allowWeakening !== true) {
      throw new Error(`activating this plan weakens ${found.join("; ")}; pass --allow-weakening after review`);
    }
    const intent = next.refresh ? catalogRefreshIntent(next.plan, next.refresh) : planReviewIntent(next.plan, next.storageRegistrySha256);
    const review = verifyApprovalForExecution({ workspace, approvalId: input.approvalRequestId, expectedAgentId: input.reviewAgentId,
      expectedIntentId: intent.intentId, expectedIntentHash: sha256Hex(canonicalize(intent.intentPayload)),
      expectedToolName: CONTROL_PLAN_REVIEW_TOOL, expectedActionClass: intent.actionClass });
    if (!review.ok) throw new Error(`plan review ${input.approvalRequestId} does not authorize this plan: ${review.error ?? "not approved"}`);
    if (next.refresh) {
      const rules = catalogApprovalRules(workspace);
      if (next.refresh.approvalPolicySha256 !== rules.approvalPolicySha256 ||
        !review.approval?.requireDistinctUsers || review.approval.requiredApprovals < rules.required ||
        !next.refresh.requesterUserId || review.approval.initiator !== next.refresh.requesterUserId) {
        throw new Error("The review must match the current approval rules and the requesting owner");
      }
    }
    const registryDigest = next.refresh?.storageRegistrySha256 ?? next.storageRegistrySha256;
    if (registryDigest && inspectPlanStorage(workspace, next.plan.profile.sha256).registrySha256 !== registryDigest) {
      throw new Error("The approved storage settings have changed. Review the plan again.");
    }
    const spent = consumeApprovedExecution({ workspace, approvalId: input.approvalRequestId, expectedAgentId: input.reviewAgentId,
      executionId: `activate-${hexOf(next.plan.digest).slice(0, 32)}` });
    if (!spent.consumed) throw new Error(`plan review ${input.approvalRequestId} was already used`);
    const committed = appendSignedControlJournal({ workspace, controlKind: KIND, journalDir: join(root(workspace), "heads"), previous, payload: next });
    return { revision: committed.revision, weakenings: found };
  } });
}
