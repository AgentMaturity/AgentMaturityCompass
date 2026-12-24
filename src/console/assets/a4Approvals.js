// A4 engine requests (an effect gate's request, an outcome_unknown resolution) are decided through the project's own route,
// bound to the request digest the project published (src/a4/assembleResolve.ts decideEngineRequest). The Assemble card and
// the general inbox both use this route. A plan review always goes to the signed declaration on its project.
import { approvalPeopleHtml } from "./dailyView.js";
import { apiGet, apiNativeRequest, whoami } from "./api.js";
import { actionButton, approveOffer, currentGates, esc, held } from "./a4View.js";
import { decidedByMe, rememberDecided } from "./a4Who.js";
import { bindSignButtons } from "./approvalSign.js";
import { planReviewMatches } from "./a4PlanStep.js";

const API = "/api/v1/a4/projects";

/** The A4 project an approval request names in its intent id (`a4-<projectId>-…`, src/a4), else null. */
export const a4ProjectOf = (intentId) => /^a4-(a4p_[0-9a-f]{32})-/.exec(String(intentId ?? ""))?.[1] ?? null;

/** The digest the project's readiness publishes for `approvalRequestId` (APPROVAL_REQUEST:/RESOLUTION_REQUESTED: codes), else null. */
export function publishedDigest(readiness, approvalRequestId) {
  for (const item of readiness?.items ?? []) {
    for (const code of item.reasonCodes ?? []) {
      const parts = String(code).split(":");
      const at = parts[0] === "APPROVAL_REQUEST" ? 1 : parts[0] === "RESOLUTION_REQUESTED" ? 2 : -1;
      if (at > 0 && parts[at] === approvalRequestId && /^[0-9a-f]{64}$/.test(parts[at + 1] ?? "")) return parts[at + 1];
    }
  }
  return null;
}

function pendingProjectRequest(row, project) {
  if (row.status !== "PENDING" || !row.requestDigestSha256 || !row.requestBindingDigestSha256) return false;
  if (!row.intentId || row.intentId.startsWith("resolve:")) return true;
  const id = a4ProjectOf(row.intentId);
  return id !== null && (!project || id === project.projectId);
}

/** A project can share its agent with unrelated tools. Check the project’s
 * published request and digest, including on a summary row without an intent. */
export function publishedProjectRequest(row, project, readiness) {
  if (row.agentId !== project.agentId || !pendingProjectRequest(row, project)) return false;
  return publishedDigest(readiness, row.approvalRequestId) === row.requestBindingDigestSha256;
}

async function approvalReadiness(projectId) {
  const path = API + "/" + encodeURIComponent(projectId);
  const data = await apiNativeRequest(path);
  const stage = data?.project?.stage ?? data?.stage;
  if (!stage) throw new Error("Open this project to check the current step.");
  const result = await apiNativeRequest(path + "/readiness?stage=" + encodeURIComponent(stage));
  return { stage, readiness: result?.readiness ?? result, planId: data?.planStorage?.approvalRequestId };
}

export async function projectApprovalRequests(rows, projects, defaultAgent) {
  const verified = new Map();
  const pending = rows.filter(row => pendingProjectRequest(row));
  for (const project of projects) {
    const related = pending.filter(row => (row.agentId || defaultAgent) === project.agentId);
    if (!related.length) continue;
    const current = await approvalReadiness(project.projectId).catch(() => null);
    if (!current) continue;
    for (const row of related) {
      const id = row.approvalRequestId;
      if (id !== current.planId && publishedProjectRequest({ ...row, agentId: row.agentId || defaultAgent }, project, current.readiness)) {
        // Two different projects claiming the same approval require a visit to the project itself.
        verified.set(id, verified.has(id) ? null : { projectId: project.projectId, digest: row.requestBindingDigestSha256, recordDigest: row.requestDigestSha256 });
      }
    }
  }
  return verified;
}

/** The project route and body that decide one engine request bound to `digest`. */
export const engineDecision = (projectId, approvalRequestId, verb, reason, digest) => ({
  path: `${API}/${encodeURIComponent(projectId)}/approvals/${encodeURIComponent(approvalRequestId)}/${verb === "deny" ? "deny" : "approve"}`,
  body: { reason, expectedRequestDigestSha256: digest }
});

/**
 * For the inbox: the A4 project among `projectIds` whose readiness (at its current stage) publishes a digest for
 * `approvalRequestId`, with that digest; null when none does (not an A4 engine request, or one no project names now).
 */
export async function a4EngineRequest(projectIds, approvalRequestId) {
  for (const projectId of projectIds) {
    const { stage, readiness, planId } = await approvalReadiness(projectId);
    if (planId === approvalRequestId) {
      throw new Error("Review the plan and storage on the project’s Plan activation card before deciding.");
    }
    const digest = publishedDigest(readiness, approvalRequestId);
    if (digest !== null) return { projectId, stage, digest };
  }
  return null;
}

/** A plan vote belongs on its signed declaration. A stale inbox row must never decide a later request. */
export async function planReviewLinks(rows, projects, defaultAgent) {
  const links = new Map();
  const pending = rows.filter(row => row.status === "PENDING" &&
    row.planReview !== "catalog" && (row.planReview === "project" || row.toolName === "catalog.plan.activate" || /^control-plan-[a-f0-9]{32}$/.test(row.intentId)));
  if (!pending.length) return links;
  // Missing membership, lookup errors and superseded requests must never reveal a generic decision action.
  for (const row of pending) links.set(row.approvalRequestId, '<a class="button secondary" href="./a4">Check the current plan in Agent projects</a>');
  const unique = new Map(projects.map(project => [project.projectId, project]));
  for (const { projectId, agentId } of unique.values()) {
    const related = pending.filter(row => (row.agentId || defaultAgent) === agentId);
    if (!related.length) continue;
    const data = await apiNativeRequest(`${API}/${encodeURIComponent(projectId)}`).catch(() => null);
    for (const row of related) {
      const id = row.approvalRequestId;
      if (data?.planStorage?.approvalRequestId === id) {
        const args = new URLSearchParams({ project: projectId, stage: "adapt", card: "activation", review: id });
        links.set(id, `<a class="button" href="./a4Project?${esc(args.toString())}">Review plan and storage</a>`);
      }
    }
  }
  return links;
}

/** Records the inbox's decision on an A4 engine request through the project route, bound to the published digest. */
export async function decideA4EngineRequest(found, approvalRequestId, verb, reason) {
  const { path, body } = engineDecision(found.projectId, approvalRequestId, verb, reason, found.digest);
  const me = await whoami();
  return apiNativeRequest(path, { method: "POST", body: { ...body, clientRequestId: crypto.randomUUID() }, nativeCsrfToken: me?.nativeCsrfToken ?? undefined });
}

/**
 * The A4 projects this user can see ({ projectId, agentId }); [] when the A4 preview is off or the list is refused. The
 * local demo session is always refused (DEMO_REFUSED), so it is not asked, which keeps a 403 out of its console.
 */
export async function a4Projects() {
  try {
    if ((await whoami())?.userId === "local-demo") return [];
    const data = await apiNativeRequest(API);
    const projects = Array.isArray(data) ? data : Array.isArray(data?.projects) ? data.projects : [];
    return projects.filter((project) => typeof project?.projectId === "string" && typeof project.agentId === "string")
      .map(({ projectId, agentId }) => ({ projectId, agentId }));
  } catch {
    return [];
  }
}

export { rememberDecided };

// A second request's people, read with the route that writes nothing; the last answer is drawn at once on each render.
const secondPeople = new Map();
function approvalStatus(detail) {
  return typeof detail?.status === "string" ? detail.status : detail?.status?.status;
}

// The initial read and the poll can finish in either order. Discard replies for older reads of this panel.
const lastPeopleRead = new WeakMap();
function planPeopleUpdate(root, holder, id) {
  if (!holder?.dataset.planStatus || holder.dataset.a4Second !== id) return () => {};
  const ticket = {};
  lastPeopleRead.set(holder, ticket);
  return detail => {
    if (!holder.isConnected || lastPeopleRead.get(holder) !== ticket) return;
    const status = approvalStatus(detail);
    const binding = holder.dataset.planDigest;
    const decisions = detail?.decisions;
    // A vote changes the status and full record hash. Each signed decision binds the stable request.
    const verified = binding && holder.dataset.planStatus === status && detail?.request?.approvalRequestId === id &&
      detail.requestIntegrity?.valid === true && detail.chainIntegrity?.valid === true &&
      Array.isArray(decisions) && decisions.every(row => row?.requestDigestSha256 === binding &&
        typeof row.username === "string" && row.username.trim()) &&
      (status !== "QUORUM_MET" || (Number.isSafeInteger(detail.quorum?.required) && detail.quorum.required > 0 &&
        detail.quorum.received >= detail.quorum.required && decisions.length >= detail.quorum.required));
    const ready = verified && status === "QUORUM_MET";
    const recorded = status === "PENDING" ? '<p class="muted">These votes are on record. AMC checks who still has permission before applying the plan.</p>' : "";
    holder.innerHTML = verified ? recorded + approvalPeopleHtml({ status, quorum: detail.quorum }, detail)
      : '<span class="muted">Reviewer names are unavailable. AMC will check again before you can apply these rules.</span>';
    for (const button of root.querySelectorAll("[data-reviewers-for]")) {
      if (button.dataset.reviewersFor !== id) continue;
      button.disabled = !ready;
      button.title = ready ? "" : "Check the plan and storage reviewers before applying these rules.";
    }
  };
}

const readRequest = (id) => apiGet(`/approvals/requests/${encodeURIComponent(id)}/view`);
/** `again` draws the page once more. The record knows a person's own answer also after another tab or another browser gave it. */
export function showSecondPeople(root, me, again) {
  const holder = root?.querySelector("[data-a4-second]"), id = holder?.getAttribute("data-a4-second");
  if (!id) return;
  if (holder.dataset.planStatus) {
    const update = planPeopleUpdate(root, holder, id);
    readRequest(id).then(update, () => update(null));
    return;
  }
  if (secondPeople.has(id)) holder.innerHTML = secondPeople.get(id);
  readRequest(id).then((detail) => {
    drawSecond(root, id, detail);
    const name = me?.username;
    if (!name || decidedByMe(name, id) || !Array.isArray(detail?.decisions) || !detail.decisions.some((row) => row?.username === name)) return;
    rememberDecided(id, name);
    again?.();
  }).catch(() => root?.querySelector(`[data-a4-second="${CSS.escape(id)}"] [data-a4-second-fallback]`)?.removeAttribute("hidden"));
}

function drawSecond(root, id, detail) {
  const html = approvalPeopleHtml({ status: approvalStatus(detail), quorum: detail?.quorum }, detail);
  secondPeople.set(id, html);
  const holder = root?.querySelector(`[data-a4-second="${CSS.escape(id)}"]`);
  if (holder) holder.innerHTML = html;
}

/** An answer to the second request of Setup or Go live adds no event to the project, so an open page asks the request itself. */
export async function secondVoteChanged(root) {
  const id = root?.querySelector("[data-a4-second]:not([data-plan-status])")?.getAttribute("data-a4-second");
  const detail = id ? await readRequest(id).catch(() => null) : null;
  if (!approvalStatus(detail)) return false;
  drawSecond(root, id, detail);
  return approvalStatus(detail) !== "PENDING";
}

/** A signed settings edit can change the project review without adding a project event or an engine vote. */
export async function planReviewCurrent(projectId, id, expectedStatus, root) {
  const update = planPeopleUpdate(root, root?.querySelector("[data-a4-second][data-plan-status]"), id);
  try {
    const [project, detail] = await Promise.all([
      apiNativeRequest(API + "/" + encodeURIComponent(projectId)),
      apiGet(`/approvals/requests/${encodeURIComponent(id)}/view`)
    ]);
    const current = approvalStatus(detail) === expectedStatus && !project?.hold && planReviewMatches(project, id);
    // A first vote may leave a pending request pending. Update only the names, preserving the open form.
    update(current ? detail : null);
    return current;
  } catch (error) {
    update(null);
    throw error;
  }
}

/** Password-bearing decisions go straight to the reviewed project, never to the generic inbox or the retry cache. */
export function bindProjectSigners(root, project, me, done) {
  const submit = (id, input) => {
    if (!project?.planStorage?.matchesReview || project.planStorage.approvalRequestId !== id ||
      !["APPROVE_EXECUTE", "DENY"].includes(input.decision)) throw new Error("Open the current plan review before signing.");
    const signed = engineDecision(project.projectId, id, input.decision === "DENY" ? "deny" : "approve", input.reason, input.expectedRequestDigestSha256);
    return apiNativeRequest(signed.path, { method: "POST", body: { ...signed.body, esign: input.esign }, nativeCsrfToken: me?.nativeCsrfToken });
  };
  bindSignButtons(root, (message, id) => {
    rememberDecided(id, me?.username);
    done(message);
  }, undefined, { pending: id => planReviewCurrent(project.projectId, id, "PENDING"), submit });
}

/**
 * Approve and Deny for a stage's effect request. Approve is refused (400 SOD_VIOLATION) to anyone the stage's completion
 * gate excludes (its requester, the revision's authors and builders), self-approval included; they may still deny.
 */
export function effectDecideButtons(ctx, stage, approvalRequestId, digest) {
  const gate = currentGates(ctx.gates, stage, ctx.readiness).shown.find((row) => row.gate === "completion");
  const done = decidedByMe(ctx.me?.username, approvalRequestId) ? held("You have already decided this request.") : null;
  const button = (verb, label, offer) => actionButton(label, "decide-engine", done ?? offer,
    `data-approval="${esc(approvalRequestId)}" data-digest="${esc(digest)}" data-verb="${verb}"`);
  const approval = approveOffer(ctx.allowed.requestChanges, gate, ctx.readiness, ctx.me, true);
  const actions = `${button("approve", "Approve", approval)} ${button("deny", "Deny", ctx.allowed.requestChanges)}`;
  if (stage !== "adapt" || done || !ctx.allowed.requestChanges?.allowed || !ctx.project?.planStorage?.matchesReview ||
      ctx.project.planStorage.approvalRequestId !== approvalRequestId) return actions;
  return `${actions} <span data-agent="${esc(ctx.project.agentId)}" data-digest="${esc(digest)}">
    <button type="button" class="secondary" data-sign="${esc(approvalRequestId)}" data-sign-approve="${approval?.allowed ? "1" : "0"}">Sign decision</button></span>`;
}
