// The activation card and next-step guide must agree which signed request a person may decide.
export function planStep(ctx) {
  const storage = ctx.project?.planStorage;
  const codes = ctx.readiness?.items?.find(row => row.id === "plan_review_opened")?.reasonCodes ?? [];
  const value = key => codes.find(code => String(code).startsWith(key))?.slice(key.length);
  const id = value("APPROVAL_REQUEST:")?.split(":")[0];
  const status = value("APPROVAL_STATUS:");
  const retry = storage?.retryGateId;
  const wrongLink = Boolean(ctx.inboxReviewId && (ctx.inboxReviewId !== id || id !== storage?.approvalRequestId));
  const held = Boolean(ctx.project?.residencyHeld || (ctx.project?.destinationRegistry && ctx.project.destinationRegistry !== "verified")
    || ["PROFILE_REQUIRED", "SETTINGS_UNAVAILABLE", "RESOURCE_DRIFTED"].includes(storage?.status));
  const current = !held && !wrongLink && Boolean(id && storage?.matchesReview && storage.approvalRequestId === id);
  const denied = status === "DENIED" && !storage?.canRenew;
  const needsReview = !denied && (storage?.canRenew || storage?.needsNewVote || storage?.status === "REVIEW_CHANGED" || ["EXPIRED", "CANCELLED"].includes(status));
  const canRetry = Boolean(retry && current && !needsReview && status === "QUORUM_MET");
  return { wrongLink, held, current, retry, status, denied, needsReview, canRetry };
}

/** An interrupted activation belongs to its original Adapt gate even though the project has advanced to Activate. */
export function retryMove(ctx) {
  const { project, stage } = ctx;
  if (project.hold || !project.planStorage) return null;
  const link = `./a4Project?project=${encodeURIComponent(project.projectId)}&stage=adapt&card=activation`;
  if (project.planStorage.status === "RESOURCE_DRIFTED") return {
    now: "A policy or resource changed. Review the current settings in Adapt before deciding.",
    act: stage === "adapt" ? { label: "Check what changed", focus: '[data-card="activation"]' } : { label: "Check the plan", href: link }
  };
  if (project.planStorage.status === "REVISION_CHANGED") return {
    now: "The project changed after the failed activation. A workspace owner needs to reopen Adapt and have the new version reviewed.",
    act: stage === "adapt" ? { label: "Check what changed", focus: '[data-card="activation"]' } : { label: "Check the plan", href: link }
  };
  if (!project.planStorage.retryGateId) return null;
  if (stage !== "adapt") return { now: "An earlier attempt to apply this plan failed. Check it before releasing the agent.",
    act: { label: "Check plan activation", href: link } };
  const step = planStep(ctx);
  if (step.wrongLink) return { now: "This request has been replaced. Check the latest review.", act: { label: "Check latest plan", href: link } };
  if (step.denied) return { now: "A reviewer declined this plan. Check the reason and revise the project.", waits: true };
  if (step.held) return { now: "The owner needs to check storage before trying again.", act: { label: "Check storage settings", focus: '[data-card="activation"]' } };
  if (step.needsReview) return { now: "The plan could not be applied. An owner can ask for a fresh review and keep the earlier completion on record.",
    act: { label: "Re-open the plan review", press: "open-effect" } };
  if (step.canRetry && ctx.allowed?.openEffect?.allowed) return {
    now: "The new review is approved. The owner can try applying this plan again.", act: { label: "Retry activation", press: "retry-activation" } };
  return { now: "Check the renewed plan request and its storage declaration.", act: { label: "Check the plan review", focus: '[data-card="activation"]' } };
}

// Approval decisions live outside the project event chain. Re-read the signed projection only for a pending plan.
export async function planVoteChanged(state, get) {
  const step = planStep(state);
  if (!step.current || step.status !== "PENDING") return false;
  const id = state.project.planStorage.approvalRequestId;
  const detail = await get(`/approvals/requests/${encodeURIComponent(id)}/view`).catch(() => null);
  const status = typeof detail?.status === "string" ? detail.status : detail?.status?.status;
  return id === state.project.planStorage?.approvalRequestId && Boolean(status && status !== step.status);
}
