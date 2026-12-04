import { realpathSync } from "node:fs";
import { z } from "zod";
import type { EvidenceEvent } from "../types.js";
import { openLedger } from "../ledger/ledger.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { verifyEvidenceEventIntegrity } from "../ledger/ledgerVerification.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import type { CaseExecutionRecord, TrialRunInput } from "./trialExecutor.js";

export class TrialResumeConflict extends Error {}

const folder = ".amc/experiments/trial-resume";
const hash = (value: unknown) => sha256Hex(canonicalize(value));
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/);
const kind = "runtime-state-checkpoint";
export interface ResumableTrialPlan {
  id: string;
  binding: string;
  budgetDigest?: string;
  startedTs: number;
  trialIds: [string, string];
}

const lockedPlans = new WeakMap<ResumableTrialPlan, { workspace: string; agentId: string }>();

export function assertLockedBudgetPlan(plan: ResumableTrialPlan, digest: string, workspace: string, agentId: string) {
  const owner = lockedPlans.get(plan);
  if (!owner || owner.workspace !== realpathSync(workspace) || owner.agentId !== agentId || plan.budgetDigest !== digest) {
    throw new Error("Budget restoration requires a locked signed plan with the same aggregate and native budget policy.");
  }
}

/** Keep a single worker in the billing region from the first slot claim through publication. */
export function withTrialResume<T>(
  input: { workspace: string; agentId: string; experimentId: string; resumeKey: string; binding: unknown; budgetDigest?: string; beforePlan?:()=>void },
  action: (plan: ResumableTrialPlan) => Promise<T>
) {
  const { workspace } = input,
    id = hash([
      "amc.trial-resume/v1",
      workspaceIdFromDirectory(workspace),
      input.agentId,
      input.experimentId,
      key.parse(input.resumeKey),
    ]);
  const binding = hash(input.binding),
    path = folder + "/" + id + ".json";
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, folder),
    name: id,
    operation: async () => {
      input.beforePlan?.();
      const bytes = readContainedOrNull(workspace, path, 32768);
      let plan: ResumableTrialPlan;
      if (bytes) {
        const saved = parseCanonicalJson(bytes) as { plan: ResumableTrialPlan; signature: ArtifactSignature };
        plan = saved.plan;
        if (
          !plan ||
          plan.id !== id ||
          plan.binding !== binding ||
          plan.budgetDigest !== input.budgetDigest ||
          !verifyArtifactBytesSignature({
            workspace,
            artifactKind: kind,
            bytes: Buffer.from(canonicalize(plan)),
            signature: saved.signature,
          })
        ) {
          throw new TrialResumeConflict("Trial resume key belongs to a different or unverifiable pinned experiment.");
        }
      } else {
        plan = {
          id,
          binding,
          ...(input.budgetDigest ? { budgetDigest: input.budgetDigest } : {}),
          startedTs: Date.now(),
          trialIds: ["trial_" + hash([id, "baseline"]), "trial_" + hash([id, "candidate"])],
        };
        const signature = await signArtifactBytesAsync({
          workspace,
          artifactKind: kind,
          bytes: Buffer.from(canonicalize(plan)),
        });
        input.beforePlan?.();
        writeContained(workspace, path, canonicalize({ plan, signature }), 0o600);
      }
      Object.freeze(plan.trialIds);
      Object.freeze(plan);
      lockedPlans.set(plan, { workspace: realpathSync(workspace), agentId: input.agentId });
      try { return await action(plan); }
      finally { lockedPlans.delete(plan); }
    },
  });
}

type ModelResult = { ok: true } | { ok: false; reason: string };
type ReturnedModel = {
  planId: string;
  binding: string;
  stamp: TrialRunInput["stamp"];
  side: "baseline" | "candidate";
  result: ModelResult;
  durationMs: number;
};
const modelPath = (plan: ResumableTrialPlan, stamp: TrialRunInput["stamp"]) =>
  folder + "/" + plan.id + "-models/" + hash(stamp) + ".json";

export async function saveReturnedModel(
  workspace: string,
  plan: ResumableTrialPlan,
  stamp: TrialRunInput["stamp"],
  side: "baseline" | "candidate",
  result: ModelResult,
  durationMs: number
) {
  const returned: ReturnedModel = { planId: plan.id, binding: plan.binding, stamp, side, result, durationMs };
  const bytes = Buffer.from(canonicalize(returned));
  const signature = await signArtifactBytesAsync({ workspace, artifactKind: kind, bytes });
  writeContained(workspace, modelPath(plan, stamp), canonicalize({ returned, signature }), 0o600);
}

/** An existing start is a durable dispatch claim. An incomplete or unverifiable claim must never trigger a second provider call. */
export function resumedSlot(
  workspace: string,
  stamp: TrialRunInput["stamp"],
  side: "baseline" | "candidate",
  plan: ResumableTrialPlan
): { completed: CaseExecutionRecord } | { returned: ReturnedModel } | null {
  const { trialId, caseId } = stamp.caseExecution,
    sessionId = trialId + "-" + caseId;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    if (!ledger.getSessionById(sessionId)) return null;
    const rows = ledger.db
      .prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid LIMIT 3")
      .all(sessionId) as EvidenceEvent[];
    const unverifiable = () =>
      new TrialResumeConflict(
        "Trial slot has an unresolved dispatch. Reconcile its provider and ledger receipts before authorizing a new execution."
      );
    if (rows.length < 1 || rows.length > 2) throw unverifiable();
    const metadata = rows.map((row) => {
      const receipt = verifyEvidenceEventIntegrity({
        ledger,
        eventId: row.id,
        requireSealedSession: rows.length === 2,
      });
      if (!receipt.ok || receipt.payloadsNotEvaluated?.length || row.event_type !== "audit") throw unverifiable();
      const meta = JSON.parse(evidenceWithOpenedMetadata(workspace, row, true).meta_json);
      if (
        meta.auditType !== "EXPERIMENT_CASE_TRIAL" ||
        meta.trustTier !== "OBSERVED" ||
        meta.agentId !== stamp.agentId ||
        meta.side !== side ||
        canonicalize(meta.caseExecution) !== canonicalize(stamp.caseExecution)
      )
        throw unverifiable();
      return meta;
    });
    if (rows.length === 1) {
      if (metadata[0].phase !== "started") throw unverifiable();
      const checkpoint = readContainedOrNull(workspace, modelPath(plan, stamp), 128 * 1024);
      if (!checkpoint) throw unverifiable();
      const saved = parseCanonicalJson(checkpoint) as { returned: ReturnedModel; signature: ArtifactSignature };
      const value = saved.returned;
      if (
        !value ||
        value.planId !== plan.id ||
        value.binding !== plan.binding ||
        value.side !== side ||
        canonicalize(value.stamp) !== canonicalize(stamp) ||
        !verifyArtifactBytesSignature({
          workspace,
          artifactKind: kind,
          bytes: Buffer.from(canonicalize(value)),
          signature: saved.signature,
        })
      )
        throw unverifiable();
      return { returned: value };
    }
    const settled = metadata[1];
    if (
      metadata[0].phase !== "started" ||
      settled.phase !== "settled" ||
      !["completed", "unavailable"].includes(settled.outcome) ||
      !Number.isSafeInteger(settled.durationMs) ||
      settled.durationMs < 0 ||
      !(settled.reason === null || typeof settled.reason === "string")
    )
      throw unverifiable();
    return {
      completed: {
        side,
        trialId,
        caseId,
        outcome: settled.outcome,
        reason: settled.reason,
        durationMs: settled.durationMs,
        resources: settled.resources,
        roleCosts: settled.roleCosts,
      },
    };
  } finally {
    ledger.close();
  }
}
