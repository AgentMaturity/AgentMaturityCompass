import { readDraft } from "./caseDraft.js";
import { confirmationSchema,selectionSchema } from "./caseSchema.js";
import { FULL_REPORT_EXPORT } from "./disclosureTools.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

const reviewBinding = confirmationSchema.extend({
  externalShare:z.literal(true),requesterId:z.string().min(1),reader:selectionSchema.shape.reader,
  fromTs:z.number().int(),throughTs:z.number().int(),omit:selectionSchema.shape.omit
});
export type ReviewBinding = z.infer<typeof reviewBinding>;

const pendingExportSchema = z.object({
  v:z.union([z.literal(1),z.literal(2)]),
  review:reviewBinding.optional(),
  requestId: z.string().min(1),
  approvalRequestId: safeIdSchema,
  intentId: z.string().min(1),
  agentId: safeIdSchema,
  scopeType: z.enum(["WORKSPACE", "NODE", "AGENT"]),
  scopeId: z.string().min(1),
  outFile: z.string().min(1),
  evidenceRequestId: z.string().min(1).nullable().optional(),
  createdTs: z.number().int()
});

function pendingExportDir(workspace: string): string {
  return join(workspace, ".amc", "audit", "binders", "pending");
}

function pendingExportPath(workspace: string, approvalRequestId: string): string {
  return join(pendingExportDir(workspace), `${safeIdSchema.parse(approvalRequestId)}.json`);
}

export function savePendingExport(workspace: string, pending: z.infer<typeof pendingExportSchema>): string {
  ensureDir(pendingExportDir(workspace));
  const path = pendingExportPath(workspace, pending.approvalRequestId);
  writeFileAtomic(path, JSON.stringify(pendingExportSchema.parse(pending), null, 2), 0o600);
  return path;
}

export function removePendingExport(workspace: string, approvalRequestId: string): void {
  const path = pendingExportPath(workspace, approvalRequestId);
  if (pathExists(path)) {
    rmSync(path, { force: true });
  }
}

export function capturePendingExport(workspace: string, approvalRequestId: string) {
  const path = pendingExportPath(workspace, approvalRequestId);
  const before = captureOrgFiles([path], workspace), bytes = orgPairBytes(before, path);
  if (bytes === null) throw new Error("pending audit export is missing");
  const pending = pendingExportSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (pending.approvalRequestId !== approvalRequestId) throw new Error("audit export approval identity differs");
  if ((pending.v===2) !== Boolean(pending.review)) throw new Error("Invalid report selection.");
  const intent = { ...(pending.review ? {v:2,review:pending.review} : {}), requestId: pending.requestId, scopeType: pending.scopeType, scopeId: pending.scopeId,
    outFile: resolve(workspace, pending.outFile), evidenceRequestId: pending.evidenceRequestId ?? null };
  return { pending, intent, path, before, expectedIntentHash: sha256Hex(canonicalize(intent)) };
}

/** Only the signed request grants meaning to the pending file. The inbox list
 * carries no destination. Show it on a reviewer's detail and recheck at decision. */
export function reviewedExport(workspace: string, request: ApprovalRequestRecord) {
  const { pending, intent, before, expectedIntentHash } = capturePendingExport(workspace, request.approvalRequestId);
  if (!visibleApprovalName(intent.outFile) || !visibleApprovalName(intent.scopeId) ||
      request.toolName !== FULL_REPORT_EXPORT || request.actionClass !== "SECURITY" || intent.evidenceRequestId !== null ||
      request.agentId !== pending.agentId || request.intentId !== pending.intentId || request.boundHashes.intentHash !== expectedIntentHash)
    throw new Error("The report scope or destination does not match the signed request.");
  if (intent.review) {
    const {draft} = readDraft(workspace,intent.review,true);
    const index = draft.binder.caseFile!;
    if (pending.agentId !== "default" || request.initiator !== intent.review.requesterId ||
        draft.outFile !== intent.outFile || draft.selection.scopeId !== intent.scopeId || draft.selection.scopeType !== intent.scopeType ||
        index.preparedBy.id !== request.initiator || canonicalize(index.reader) !== canonicalize(intent.review.reader) ||
        index.fromTs !== intent.review.fromTs || index.throughTs !== intent.review.throughTs ||
        canonicalize(draft.selection.omit) !== canonicalize(intent.review.omit)) throw new Error("The approved file changed.");
  }
  assertOrgPairsCurrent(before);
  return intent;
}
