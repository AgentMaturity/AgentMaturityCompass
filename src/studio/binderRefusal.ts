import { ShareRefusal } from "../audit/caseShare.js";
import { MissingSubject } from "../audit/casePapers.js";
import { CaseChanged } from "../audit/caseDraft.js";
import { BinderPrivateText } from "../audit/binderRedaction.js";
import { AuditBinderPublicationError } from "../audit/binderPublication.js";
import { AuditBinderExecutionError } from "../audit/binderRequestBoundary.js";

function unpublishedCause(error: unknown) {
  if (error instanceof AuditBinderExecutionError && !error.completedBinder && !error.approvalConsumed && !error.pendingRemoved)
    error = error.cause;
  if (error instanceof AuditBinderPublicationError && !error.publishedPaths.length && !error.attemptedPath) error = error.cause;
  return error;
}

export function binderRefusal(error: unknown): ReturnType<BinderPrivateText["response"]> | null {
  error = unpublishedCause(error);
  return error instanceof BinderPrivateText ? error.response() : null;
}

export function caseInputError(error: unknown): { status: 404 | 409; body: { error: string; code: string } } | null {
  error = unpublishedCause(error);
  if (error instanceof MissingSubject) return { status: 404, body: { code: "AUDIT_SELECTION", error: error.message } };
  if (error instanceof ShareRefusal) return { status: 409, body: { code: error.code, error: error.message } };
  if (error instanceof CaseChanged) return { status: 409, body: { code: error.code, error: error.message } };
  return null;
}
