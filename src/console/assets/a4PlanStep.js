// Readiness may allow the step to finish without ever switching on these rules.
export function planDecision(readiness, ctx) {
  const items = readiness?.items ?? [];
  const codes = items.find(row => row.id === "plan_activated")?.reasonCodes ?? [];
  if (codes.includes("PLAN_SIGNED_NOT_ACTIVATED")) return { mode: "signed", optional: true, label: "Finish with signed plan only" };
  if (codes.includes("PLAN_ACTIVATION_DEFERRED") && codes.includes("OWNER_ACKNOWLEDGED"))
    return { mode: "deferred", deferred: true, label: "Finish with activation deferred" };
  if (!codes.includes("ACTIVATED_AT_COMPLETION")) return null;
  const step = planStep({ ...ctx, readiness });
  return { mode: "apply", label: "Apply rules to every agent", known: Boolean(step.status),
    approved: step.status === "QUORUM_MET" && step.current && !step.needsReview };
}

// The approval engine can retain the same request status after a member loses a role.
export function planReviewMatches(project, id) {
  const storage = project?.planStorage;
  return Boolean(id && storage?.matchesReview === true && storage.approvalRequestId === id &&
    !storage.canRenew && !storage.needsNewVote && !project.residencyHeld &&
    (!project.destinationRegistry || project.destinationRegistry === "verified"));
}

// The activation card and next-step guide must agree which signed request a person may decide.
export function planStep(ctx) {
  const storage = ctx.project?.planStorage;
  const codes = ctx.readiness?.items?.find(row => row.id === "plan_review_opened")?.reasonCodes ?? [];
  const value = key => codes.find(code => String(code).startsWith(key))?.slice(key.length);
  const [id, digest] = value("APPROVAL_REQUEST:")?.split(":") ?? [];
  const status = value("APPROVAL_STATUS:");
  const retry = storage?.retryGateId;
  const drifted = storage?.status === "RESOURCE_DRIFTED";
  const reopen = storage?.status === "REVISION_CHANGED" || (drifted && ctx.project.stage === "activate");
  const wrongLink = Boolean(!drifted && ctx.inboxReviewId && (ctx.inboxReviewId !== id || id !== storage?.approvalRequestId));
  const held = Boolean(ctx.project?.residencyHeld || (ctx.project?.destinationRegistry && ctx.project.destinationRegistry !== "verified")
    || drifted || ["PROFILE_REQUIRED", "SETTINGS_UNAVAILABLE"].includes(storage?.status));
  const current = !held && !wrongLink && planReviewMatches(ctx.project, id);
  const denied = status === "DENIED" && !storage?.canRenew;
  const needsReview = !denied && (storage?.canRenew || storage?.needsNewVote || storage?.status === "REVIEW_CHANGED" || ["EXPIRED", "CANCELLED"].includes(status));
  const canRetry = Boolean(retry && current && !needsReview && status === "QUORUM_MET");
  return { id, digest, drifted, reopen, wrongLink, held, current, retry, status, denied, needsReview, canRetry };
}

/** An interrupted activation belongs to its original Adapt gate even though the project has advanced to Activate. */
export function retryMove(ctx) {
  const { project, stage } = ctx;
  if (project.hold || !project.planStorage) return null;
  const link = `./a4Project?project=${encodeURIComponent(project.projectId)}&stage=adapt&card=activation`;
  const step = planStep(ctx);
  if (step.reopen) return {
    now: "The project changed after the failed activation. A workspace owner needs to reopen Adapt and have the new version reviewed.",
    act: stage === "adapt" ? { label: "Check what changed", focus: '[data-card="activation"]' } : { label: "Check the plan", href: link }
  };
  if (!project.planStorage.retryGateId) return null;
  if (stage !== "adapt") return { now: "An earlier attempt to apply this plan failed. Check it before releasing the agent.",
    act: { label: "Check plan activation", href: link } };
  if (step.wrongLink) return { now: "This request has been replaced. Check the latest review.", act: { label: "Check latest plan", href: link } };
  if (step.denied) return { now: "A reviewer declined this plan. Check the reason and revise the project.", waits: true };
  if (step.held) return { now: "The owner needs to check storage before trying again.", act: { label: "Check storage settings", focus: '[data-card="activation"]' } };
  if (step.needsReview) return { now: "The plan could not be applied. An owner can ask for a fresh review and keep the earlier completion on record.",
    act: { label: "Re-open the plan review", press: "open-effect" } };
  if (step.canRetry && ctx.allowed?.openEffect?.allowed) return {
    now: "The new review is approved. The owner can try applying this plan again.", act: { label: "Retry activation", press: "retry-activation" } };
  return { now: "Check the renewed plan request and its storage declaration.", act: { label: "Check the plan review", focus: '[data-card="activation"]' } };
}

// Approval decisions live outside the project event chain. Re-read the signed projection until the plan has been applied.
export async function planVoteChanged(state, stillCurrent, root) {
  const step = planStep(state);
  if (state.project?.hold || !step.current || step.needsReview || !["PENDING", "QUORUM_MET"].includes(step.status)) return false;
  const id = state.project.planStorage.approvalRequestId;
  const current = await stillCurrent(state.project.projectId, id, step.status, root).catch(() => null);
  return id === state.project.planStorage?.approvalRequestId && current === false;
}
