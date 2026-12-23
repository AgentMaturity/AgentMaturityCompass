import { verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { randomUUID } from "node:crypto";
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalize } from "../utils/json.js";
import { describePolicySigner } from "../crypto/signing/signer.js";
import { captureWorkspaceLogAuthority } from "../transparency/asyncWorkspaceAppend.js";
import { defaultAuditPublicationPath, type AuditBinderCreateResult } from "./binderArtifact.js";
import { createAuditBinderArtifactAttempt } from "./binderArtifactAsync.js";
import { captureAuditBinderPolicies, prepareAuditBinderCollection } from "./binderCollectionPlan.js";
import { AuditSelectionError, captureStudioDestination, parseAuditInput, parseScope } from "./auditSelection.js";
import { confirmationSchema, selectionSchema, type CaseActor, type Paper } from "./caseSchema.js";
import { caseSubjects } from "./casePapers.js";
import { describeMember, prepareCaseMembers } from "./caseMembers.js";
import type { AuditPublicationOptions } from "./binderPublication.js";

import { type CaseDraft, readDraft, draftFolder, CaseChanged, digestOf } from "./caseDraft.js";

export type CasePreview = CaseDraft & { papers: Paper[]; digest: string; externalShare: boolean };
export async function previewCase(
  workspace: string,
  actor: CaseActor,
  raw: unknown,
  options: AuditPublicationOptions = {}
): Promise<CasePreview> {
  const selection = parseAuditInput(selectionSchema, raw);
  const { scopeType, scopeId } = parseScope(selection);
  caseSubjects(workspace, selection);
  if (selection.externalShare && !verifyApprovalPolicySignature(workspace).valid)
    throw new AuditSelectionError("An owner must set up the approval rules before other people can review the file.", 409);
  const nowTs = Date.now(),
    reviewId = randomUUID(),
    expiresTs = nowTs + 900000;
  const outFile = defaultAuditPublicationPath({ workspace, scopeType, scopeId, nowTs });
  const destination = captureStudioDestination(workspace, scopeType, scopeId, outFile);
  const log = captureWorkspaceLogAuthority(workspace);
  const policies = captureAuditBinderPolicies(workspace, true);
  const publicKeyPem = describePolicySigner(workspace, "BUNDLE").publicKeyPem;
  const check = () => {
    options.beforePublish?.();
    destination();
    log.assertCurrent();
    policies.assertCurrent();
    if (
      process.env.AMC_NO_SIGN === "1" ||
      existsSync(outFile) ||
      existsSync(outFile + ".sha256") ||
      describePolicySigner(workspace, "BUNDLE").publicKeyPem !== publicKeyPem
    )
      throw new CaseChanged();
  };
  const { map, policy } = policies;
  const collection = prepareAuditBinderCollection(
    {
      workspace,
      scope: { type: scopeType, id: scopeId },
      policy,
      map,
      nowTs,
      fromTs: selection.fromTs,
      throughTs: selection.throughTs
    },
    check,
    true
  );
  const collected = await collection.collect();
  const { binder, papers, files } = prepareCaseMembers(workspace, selection, actor, {
    scopeId,
    policy,
    map,
    publicKeyPem,
    collected,
    proofs: collection.proofs!
  });
  collection.assertCurrent();
  const draft = {
    selection,
    binder,
    reviewId,
    expiresTs,
    outFile,
    files: files.map((row) => ({ ...describeMember(row), contentBase64: row.bytes.toString("base64") }))
  };
  const digest = digestOf(workspace, draft);
  writeFileSync(join(draftFolder(workspace, reviewId, true), "draft.json"), canonicalize(draft), { mode: 0o600, flag: "wx" });
  return { ...draft, papers, digest, externalShare: selection.externalShare };
}

export function claimReview(workspace: string, actor: CaseActor, raw: unknown): ReturnType<typeof readDraft> {
  const confirmation = parseAuditInput(confirmationSchema, raw);
  const review = readDraft(workspace, confirmation);
  if (review.draft.binder.caseFile?.preparedBy.id !== actor.id) throw new CaseChanged();
  review.claim();
  return review;
}

export async function sealCase(
  workspace: string,
  actor: CaseActor,
  raw: unknown,
  options: AuditPublicationOptions
): Promise<AuditBinderCreateResult> {
  const { draft, check } = claimReview(workspace, actor, raw);
  if (draft.selection.externalShare) throw new CaseChanged();
  return (
    await createAuditBinderArtifactAttempt(
      { workspace, ...parseScope(draft.selection), outFile: draft.outFile, nowTs: draft.binder.generatedTs, review: draft },
      { ...options, studioExport: true, assertInputsCurrent: check }
    )
  ).result;
}
