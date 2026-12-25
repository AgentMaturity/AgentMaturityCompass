import { apiSuccess } from "../api/apiHelpers.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { signedTrial } from "../studio/nativeTrialManifest.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { packBinding } from "./industryStarters.js";
import { roleRefusals } from "./a4Reviewers.js";
import { a4Fail, headStage, requirePrincipal, type A4Route } from "./a4Router.js";
import type { A4ReadinessState } from "./a4Readiness.js";

/** Per-version results only. Never open the example's question or answer, or issue a new signature for a GET. */
export function trialResults(route: A4Route, state: A4ReadinessState): void {
  const principal = requirePrincipal(route);
  const { project } = state;
  if (roleRefusals(state, headStage(project), "decide", principal).length)
    throw a4Fail(403, "PRINCIPAL_ROLE_INSUFFICIENT", "Only project approvers and owners can read these results.");
  const trust = loadTrustContext();
  const selected = state.chain.find(link => link.kind === "CREATED")?.body.industryPack;
  const pack = selected as { id?: unknown; digest?: unknown } | undefined;
  const current = typeof pack?.id === "string" ? packBinding(pack.id) : null;
  const items = [];
  for (const task of new NativeTaskDescriptors(route.workspace).list(true)) {
    const trial = task.trial;
    if (!trial || trial.projectId !== project.project_id || task.agentId !== project.agent_id ||
        task.principalId !== "session:" + project.created_by_key || task.demo || task.tools !== "none") continue;
    const head = state.chain.find(link => link.seq === trial.headSeq);
    // A project keeps its original signed pack even when the catalog moves on.
    const earlierPack = selected === undefined ? trial.packDigest !== null
      : !current || current.digest !== pack?.digest || trial.packDigest !== current.digest;
    const row = { earlierPack, caseId: trial.reviewDigest, revisionNo: head?.revisionNo ?? null, headSeq: trial.headSeq,
      createdTs: task.createdAt, provider: task.provider, model: task.model, sample: trial.connection === "sample" };
    if (!head || !task.closed || !task.sessionId || task.lastFailure || !trial.checksDigest) {
      items.push({ ...row, status: !head ? "unavailable" : !task.closed || !task.sessionId || task.lastFailure ? "unfinished" : "unchecked" });
      continue;
    }
    try {
      const record = signedTrial(route.workspace, task, task.sessionId, project.project_id, trust, { recordedOnly: true });
      const check = "replyCheck" in record && record.replyCheck;
      items.push(check ? { ...row, status: check.status, checkedAt: check.recordedAt,
        checks: check.rules.map(({ kind, passed }) => ({ kind, passed })) } : { ...row, status: "unavailable" });
    } catch { items.push({ ...row, status: "unavailable" }); }
  }
  apiSuccess(route.res, { projectId: project.project_id, items: items.sort((a, b) => b.createdTs - a.createdTs) });
}
