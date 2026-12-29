// A4 Studio first-run guidance: the "start here" panel (what a project is, the four stages, what the current step needs
// and one primary action), who must approve a gate, errors in sentences, the preview-off and demo pages, and example
// answers. Pure: data in, HTML or plain values out; every server string goes through esc(). Studio re-checks every
// action, so the primary action only points at the page's own buttons and never decides anything itself.
import { partMove } from "./make/partQuestions.js";
import { buildAccess } from "./a4Choices.js";
import { projectTools } from "./a4ProjectTools.js";
import { desktopPreview, windowsPreview } from "./a4Html.js";
import { planDecision, planStep, retryMove } from "./a4PlanStep.js";
import { QUESTION_LABELS } from "./a4Questions.js";
import { SELF_APPROVE, activeDraft, decidedByMe, reservedApproval, selfApproves, selfCountsOnce } from "./a4Who.js";
import { refusalLines, repairWords, deploymentChecks, STAGE_SHORT, itemTitle } from "./a4Plain.js";
import { approvalPeople, moveState, projectState, releaseBlocked, releaseEvidence, stageRoute, stepRoute } from "./a4Journey.js";
import { moreInfo, noticeChip, routeTrack } from "./pageKit.js";
import { icon } from "./iconSet.js";
import { plainErrorText } from "./plainError.js";
import { auditRule, canInvite, inviteForm, knownReviewers, practiceBanner, requestApprovalLabel, savedAnswersForReview, stageBanner } from "./a4View.js";
import { actionButton, gateOffer, waitForPlanReview, reasonsText, STAGES, STAGE_PLAIN, STEP_NEXT, STEP_PLAIN, STEP_TITLES, TRUTH, esc, previewNoticeHtml, renderCreateForm } from "./a4View.js";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const title = (stage) => (typeof stage === "string" && stage ? stage[0].toUpperCase() + stage.slice(1) : "");
const STEPS = ["asked", "understood", "explained", "proposed", "direction_approved", "built", "reviewed", "completion_approved"];

const WHAT_IS_A_PROJECT = "An agent project takes one agent from a brief to a recorded deployment in four stages. "
  + "Each stage asks you questions, AMC drafts from your answers, and the project moves on when it has its approvals.";
/** How far one person gets (docs/A4_FORGE.md, "How many people a walk needs"): the default policy's first three gates take one approval. */
export const PRACTICE_IS = "A practice project lets you try A4 Forge alone. Each stage asks you questions, AMC drafts from your answers, and you "
  + "approve your own steps; each such approval is recorded as self-approved. Alone you can get as far as building the agent in step 2, Build it "
  + "(Assemble): its final approval and every step after it need two people other than you, and the guide asks for them when they are needed.";
const SOD = "The person who wrote, built or requested a stage cannot approve it (separation of duties)";
const NOT_INDEPENDENT = "A second approver in the same workspace meets separation of duties; it is not an independent review";

const addUserCommand = (role = "APPROVER") => `amc user add --username <name> --role ${role}`;
const code = (text) => `<code>${esc(text)}</code>`;

const itemOf = (readiness, id) => list(readiness?.items).find((item) => item.id === id) ?? null;
const codesOf = (readiness, id) => list(itemOf(readiness, id)?.reasonCodes);
const prefixed = (codes, prefix) => codes.filter((value) => String(value).startsWith(prefix)).map((value) => String(value).slice(prefix.length));
/** Items an owner acknowledges before asking for approval (they hold progress, and an acknowledgement supersedes a gate). */
const toAcknowledge = (readiness) => list(readiness?.items).filter((item) => item.mandatory && item.status === "WAITING"
  && !["deployment.receipt", "monitoring.source", "context_reaches_runtime_frame", "toolset_ready"].includes(item.id)
  && !list(item.reasonCodes).includes("REGULATED_READY_PLAN_ONLY")
  && item.acknowledged === null && list(readiness?.allowed?.requestGate?.reasonCodes).includes(item.id));

/** The cards that stay in sight: the one a link names (?card=), and the change that waits for its yes. */
export function projectCardsToKeep(card, stage, step) {
  const named = card === "members" ? [".a4-members"] : /^[a-z-]{1,40}$/.test(card ?? "") ? [`[data-card="${card}"]`] : [];
  return stage === "adapt" && step === "reviewed" ? [...named, '[data-card="activation"]'] : named;
}

/**
 * What the viewed stage needs now and the one action that does it: `{ now, why?, act? }`. `act.press` names a page button
 * (data-a4-action) the primary action presses; `act.focus` a field it moves to; `act.href` a link. Pure, so it is tested.
 */
export function nextMove(ctx) {
  const move = rawMove(ctx);
  if (move.questions) return move;
  if (move.act?.press === "complete" && planDecision(ctx.readiness, ctx)?.mode === "apply") {
    const offer = gateOffer(ctx, liveGate(ctx, "completion"), ctx.allowed?.progress);
    if (offer?.allowed !== true) return { now: offer?.note ?? "A project owner can check the approvals before applying this plan.", waits: true };
  }
  // A step this person's roles cannot take (an approver at Build, say) is not offered as their next action.
  const key = PRESS_ALLOWED[move.act?.press];
  const codes = key ? list(ctx.allowed?.[key]?.reasonCodes) : [];
  if (codes.includes("PRINCIPAL_ROLE_INSUFFICIENT") || codes.includes("PRINCIPAL_NOT_MEMBER")) {
    return { now: `${move.now} A project owner or builder takes this step; nothing is needed from you now.`, waits: true };
  }
  // A requirement still holds the step (a lowercase code is a readiness item): that requirement comes first.
  const holding = codes.map((value) => itemOf(ctx.readiness, value)).find((entry) => entry && entry.status !== "READY" && entry.status !== "COMPLETE");
  if (holding) {
    return { now: `First: ${(repairWords(holding) ?? `${holding.id} is not ready yet`).replace(/\.$/, "")}. Then ${move.act.label[0].toLowerCase()}${move.act.label.slice(1)}.`,
      act: ITEM_ACTIONS[holding.id] ? { label: ITEM_ACTIONS[holding.id][0], press: ITEM_ACTIONS[holding.id][1] } : { label: "Show what is missing", focus: "#a4Missing" } };
  }
  return move;
}
/** Requirements a stage card's own button settles. */
const ITEM_ACTIONS = { context_reaches_runtime_frame: ["Run the context probe", "probe"] };
/** The readiness.allowed entry each pressed step needs. */
const PRESS_ALLOWED = { understand: "understand", confirm: "understand", explain: "explain", propose: "propose", build: "build", review: "review",
  complete: "progress", "request-direction": "requestGate", "request-completion": "requestGate", "open-effect": "openEffect", "open-release": "openEffect", release: "release" };

function rawMove(ctx) {
  const { project, readiness, stage } = ctx;
  if (project.stage === "retired") return { now: "This project is retired. Its records stay readable." };
  const retry = retryMove(ctx);
  if (retry) return retry;
  if (stage !== project.stage) {
    return { now: `This is ${STAGE_SHORT[stage] ?? title(stage)}. The project is at ${STAGE_SHORT[project.stage] ?? title(project.stage)}: ${STEP_PLAIN[project.step] ?? project.step}.`,
      act: { label: `Go to ${STAGE_SHORT[project.stage] ?? title(project.stage)}`, href: `./a4Project?project=${encodeURIComponent(project.projectId)}&stage=${project.stage}` } };
  }
  if (project.hold) return { now: "The project is on hold, so nothing can change until a project owner resumes it (Approvals card, More, Resume, with a reason).",
    act: { label: "Write a reason to resume", focus: '.a4-approvals [name="reason"]' } };
  const sameHost = itemOf(readiness, "deployment.same_host");
  // Studio's sentence names the reason and the release steps in one paragraph: its first clause stays in sight, all of it
  // (commands as code) one click away under "How to release it".
  if (sameHost?.status === "BLOCKED") {
    const label = sameHost.nextAction?.label ?? "This Studio cannot deploy this release.";
    const first = label.split(/[:.]/)[0].trim();
    return { now: `${first}.`, how: label, stop: true };
  }
  // Files AMC recorded changed underneath (another AMC process rewrote one): a new revision records them again. At Ask an
  // answer that is still open is that revision, so the step itself is the way on until every question has its answer.
  const blocked = list(readiness?.items).find((item) => item.mandatory && item.status === "BLOCKED" && !["gate.direction", "gate.completion"].includes(item.id)
    && !(item.id === "resources.current" && project.step === "asked" && codesOf(readiness, "ask_complete").length));
  if (blocked?.id === "resources.current") return { now: "Some of the agent's files changed after this step was recorded (listed under Missing requirements). "
    + "To go on, change any answer under Ask and press Save answers: AMC records a new revision with the files as they are now, and you run the steps again from there.",
  act: { label: "Change an answer", focus: "form[data-a4-answers] textarea" } };
  if (blocked?.id === "baseline_manifest" && blocked.nextAction?.command) return { now: "Files of this agent changed after they were signed. Look at the changes and sign them. Then save an answer here once more and write the plan again.",
    how: `The changes and the command are in the list of what is missing. In a terminal: \`${blocked.nextAction.command}\``, act: { label: "Show what is missing", focus: "#a4Missing" } };
  if (blocked) return { now: `Something blocks this stage: ${blocked.nextAction?.label ?? `“${itemTitle(blocked.id)}” does not hold yet`}.`, why: `Item ${blocked.id}; see Missing requirements.`,
    act: { label: "Show what is missing", focus: "#a4Missing" }, ...(blocked.id.startsWith("sod") || blocked.id.startsWith("members") ? { keep: ".a4-members" } : {}) };
  const step = project.step;
  if (step === "asked") return askMove(ctx);
  if (step === "understood") return { now: "See how your answers affect the plan. You can choose how much detail to see.", act: { label: "Explain the choices", press: "explain" } };
  if (step === "explained") return { now: "AMC will use your answers to draft this part of the plan. You can review it before anyone approves it.",
    act: { label: "Draft the plan", press: "propose" } };
  if (step === "proposed") return gateMove(ctx, "direction");
  if (step === "direction_approved") {
    if (stage === "activate") return { now: "Activate's build is the release: the Release card builds it once the release approval is in.", act: { label: "Open the Release card", focus: '[data-card="release"]' } };
    // Assemble's Build starts a session: while storage admission holds every new session (Studio's residencyHeld) it is refused, so the hold comes first.
    const held = stage === "assemble" && typeof project.residencyHeld === "string" ? `First: ${HOLD_WORDS} Until then Studio refuses Build and writes nothing. ` : "";
    return { now: `${held}Build: AMC writes what the approved direction describes. Every file it writes is recorded with its digest.`, act: { label: "Build", press: "build" } };
  }
  if (step === "built") {
    if (stage === "assemble" && list(ctx.allowed?.review?.reasonCodes).some((value) => SESSION_CODES.includes(value))) return sessionMove(ctx);
    if (setUpHere(ctx)) return endMove(ctx);
    return { now: "Review: AMC checks what was built; you can add your own findings.", act: { label: "Review", press: "review" } };
  }
  if (step === "reviewed") return setUpHere(ctx) && ctx.readiness?.selfApprovalAllowed === true ? endMove(ctx) : gateMove(ctx, "completion");
  if (stage === "activate" && step === "completion_approved") {
    return { now: releaseOutcome(project, readiness), act: { label: "Review release records", focus: "[data-card=release] [data-a4-action=load-views]" } };
  }
  const nextStage = STAGES[STAGES.indexOf(stage) + 1];
  return nextStage ? { now: `${title(stage)} is complete.`, act: { label: `Go to ${title(nextStage)}`, href: `./a4Project?project=${encodeURIComponent(project.projectId)}&stage=${nextStage}` } }
    : { now: `${title(stage)} is complete.` };
}

/** Setup ends here: the agent works (a4Deploy.worksHere), and what is left needs others. Where they are, the sign-off that was asked for goes on. */
const setUpHere = ({ project, stage }) => stage === "assemble" && project.worksHere === true;
const endMove = (ctx) => ({ ...peopleMove(ctx, { required: 2, ...list(ctx.project.gateRules).find((row) => row.stage === "assemble" && row.gate === "completion"), eligible: 0, open: false }), end: true,
  ...(ctx.readiness?.selfApprovalAllowed !== true && { act: { label: "Ask for the sign-off", press: "review" } }) });

/** Second requests have their own reviewers from GET /approvals/requests/:id/view. */
export function pendingSecondRequest(ctx) {
  const codes = codesOf(ctx.readiness, ctx.stage === "adapt" ? "plan_review_opened" : ctx.stage === "activate" ? "release_effect" : "effect_gate");
  const id = String(prefixed(codes, "APPROVAL_REQUEST:")[0] ?? "").split(":")[0];
  return id && prefixed(codes, "APPROVAL_STATUS:")[0] === "PENDING" ? id : "";
}

/**
 * Activate once its plan is approved: the release is a second request (release_effect, read from the engine request's
 * status), opened by a project owner, approved by the project's approvers on the Release card, then released by an owner.
 */
function releaseMove(ctx) {
  const codes = codesOf(ctx.readiness, "release_effect");
  if (codes.includes("ASSURANCE_REQUIRED")) return { now: deploymentChecks(codes, itemOf(ctx.readiness, "release_effect")), waits: true };
  const status = prefixed(codes, "APPROVAL_STATUS:")[0];
  const card = '[data-card="release"]';
  const owner = ctx.allowed?.openEffect?.allowed === true;
  if (codes.includes("EFFECT_GATE_NOT_OPEN") || (status && ["DENIED", "EXPIRED", "CANCELLED"].includes(status))) {
    const again = status ? `The release request was not approved (${status}), so a new one is needed. ` : "";
    return owner ? { now: `${again}The plan is approved. Releasing it is a second request: open the release request on the Release card, then the project's approvers approve it there.`,
      act: { label: "Open the release request", press: "open-release" } }
      : { now: `${again}The plan is approved. A project owner opens the release request next; the project's approvers then approve it on the Release card.`, why: WAITING_HOW, act: COPY_LINK };
  }
  if (status === "PENDING") {
    const requestId = String(prefixed(codes, "APPROVAL_REQUEST:")[0] ?? "").split(":")[0];
    const excluded = typeof ctx.me?.userId === "string" && list(liveGate(ctx, "direction")?.excludedKeys).some((key) => String(key).endsWith(`:${ctx.me.userId}`));
    if (requestId && decidedByMe(ctx.me?.username, requestId)) return { now: "You have decided the release request. Waiting for the other approvers on the Release card.", why: WAITING_HOW, act: COPY_LINK };
    if (!excluded && ctx.allowed?.requestChanges?.allowed === true) return { now: "The release request waits for your approval: the approval of the plan does not count for it. "
      + "Write a reason on the Release card, then press Approve there.", act: { label: "Write your reason", focus: `${card} [name="release-reason"]` } };
    return { now: "Waiting for the project's approvers to approve the release request on the Release card. The approvals of the plan do not count for it.", why: WAITING_HOW, act: COPY_LINK };
  }
  if (status === "QUORUM_MET") {
    return ctx.allowed?.release?.allowed === true ? { now: "The release request is approved. Release it on the Release card: AMC builds the signed package and shows the staging lease token once.",
      act: { label: "Release", press: "release" } } : { now: "The release request is approved. A project owner releases it next on the Release card.", waits: true };
  }
  return { now: "Approved. Activate's release and deployment approval are completed on the Release card.", act: { label: "Open the Release card", focus: card } };
}

/**
 * Assemble between Build and Review. Studio reads the build session for the page (allowed.review carries BUILD_SESSION_OPEN,
 * BUILD_RUNNING or SESSION_OWNER_REQUIRED while Review would refuse): the one action opens that session on Run a task, whose
 * "Back to the agent project" returns here.
 */
function sessionMove(ctx) {
  const codes = list(ctx.allowed?.review?.reasonCodes);
  const session = list(ctx.stageRevision?.spec?.build?.sessions)[0];
  const run = (state) => session && { state, taskId: session.taskId, agentId: session.start?.agentId ?? ctx.project.agentId, owner: session.ownerUsername };
  const href = session ? `./native-tasks?agent=${encodeURIComponent(session.start?.agentId ?? ctx.project.agentId)}&task=${encodeURIComponent(session.taskId)}`
    + `&project=${encodeURIComponent(ctx.project.projectId)}` : "./native-tasks";
  // Only the session's owner can read it, so this page cannot tell whether it started: say what is true either way.
  if (codes.includes("SESSION_OWNER_REQUIRED")) return { now: `${session?.ownerUsername ? `${session.ownerUsername} pressed Build, and only they` : "Only the person who pressed Build"} `
    + "can see its build session. If it did not start, they press Build again; if it ran, they close it and run Review.", session: run("theirs") };
  if (codes.includes("BUILD_RUNNING")) return { now: "The build session is still running. Open it, wait until it stops, then press Close and verify there.", act: { label: "Open the build session", href }, session: run("running") };
  // The session never started (BUILD_RETRYABLE): Build runs again from here, under the same checks as the first Build.
  const again = codes.includes("BUILD_RETRYABLE") ? { label: "Build again", press: "build" } : undefined;
  if (codes.includes("NATIVE_RESIDENCY_REFUSED")) return { now: `The build session did not start. ${HOLD_WORDS} After that, press Build again.`, act: again };
  if (again) return { now: "The build session did not start, so the agent was not built. Press Build again: it runs the same checks and starts a new build session.", act: again };
  // Studio's words when a residency check refused the session's request (the project read's buildRefusal), then the way on.
  const refused = typeof ctx.project.buildRefusal === "string" ? ctx.project.buildRefusal : null;
  if (codes.includes("BUILD_FAILED") && refused) return { now: `The build session stopped. ${refused} Once an owner has signed the changed registry, open the build `
    + "session on Run a task: press Release for later if it is offered, then Resume session and send a follow-up.", act: { label: "Open the build session", href } };
  if (codes.includes("BUILD_FAILED")) return { now: "The build session did not finish. Open it on Run a task: press Release for later if it is offered, then Resume session. "
    + "Then send a follow-up, or press Close and verify and come back for Review.", act: { label: "Open the build session", href } };
  return { now: "Close the build session: it opens on Run a task. Press Close and verify there, then Back to the agent project. Review comes next.",
    act: { label: "Close the build session", href }, session: run("open") };
}
/** Storage admission's hold and the commands that end it (src/residency/admissionWords.ts). */
const HOLD_WORDS = "AMC holds every new session in this workspace until a signed destination registry matches its active compiled plan. "
  + "An owner runs amc residency status in the workspace folder to see what is missing, then amc residency init --file <registry.yaml>.";
/** Review's refusals that come from the build session itself (assembleBuild.reviewRefusals). */
const SESSION_CODES = ["BUILD_SESSION_OPEN", "BUILD_RUNNING", "BUILD_FAILED", "BUILD_RETRYABLE", "NATIVE_RESIDENCY_REFUSED", "SESSION_OWNER_REQUIRED"];

function askMove(ctx) {
  const codes = codesOf(ctx.readiness, "ask_complete");
  const stale = prefixed(codes, "ANSWER_STALE:");
  if (stale.length) return { now: "Some answers need confirming because an answer they depend on changed. Confirm each one that is still correct.",
    act: { label: "Confirm the first answer", focus: `[data-a4-action="confirm-answer"][data-question="${esc(stale[0])}"]` } };
  if (prefixed(codes, "CARRIED_MISSING:").length) return { now: "Start with your saved answers from earlier stages. Then answer the new questions.",
    act: { label: "Bring in earlier answers", press: "understand" } };
  // An answer AMC does not accept is named, with what it takes, instead of being counted with the empty ones.
  const invalid = prefixed(codes, "ANSWER_INVALID:").find((id) => list(ctx.questions).some((question) => question.id === id));
  if (invalid) {
    const question = list(ctx.questions).find((entry) => entry.id === invalid);
    const label = QUESTION_LABELS[invalid]?.[0] ?? question.prompt ?? invalid;
    return { now: `AMC does not accept your answer to "${label}". ${question.prompt ?? ""}${Array.isArray(question.terms) && question.terms.length
      ? ` It takes: ${question.terms.join(", ")}.` : ""} Change it under "Change my answers", or empty the field to clear it, then press Save answers.`,
    act: { label: "Change that answer", focus: `form[data-a4-answers] [name="${esc(invalid)}"]` } };
  }
  const missing = prefixed(codes, "ANSWER_MISSING:");
  const guided = missing.length && partMove(ctx, missing);
  if (guided) return guided;
  const fillable = missing.find((id) => list(ctx.questions).some((question) => question.id === id && id !== "expertise"));
  if (fillable) return { now: `Answer the questions marked (required) under Ask, then press Save answers. ${missing.length} still need an answer.`,
    act: { label: "Answer the first question", focus: `form[data-a4-answers] [name="${esc(fillable)}"]` } };
  if (ctx.reflection || ctx.understandingCurrent) return { now: "Read the summary before you confirm it. If anything is wrong, change your answers first.",
    act: { label: "Confirm summary", press: "confirm" },
    other: ctx.stage === "aspire" && ctx.allowed?.ask?.allowed && ctx.questions?.some(q => ctx.answers?.some(answer => answer.questionId === q.id))
      ? { label: "Change my answers", focus: '[data-a4-open="change-answers"] > summary' } : null };
  return { now: "AMC will summarize your saved answers. You can check the summary and make changes before drafting the plan.", act: { label: "Summarize my answers", press: "understand" } };
}

/** What the panel's Add a person answered, in words: what did not finish, and the first password unless a box shows it (approverHowTo follows once). */
export function invitedText(data, boxed = false) {
  const name = typeof data?.user?.username === "string" ? data.user.username : "The person";
  const roles = list(data?.user?.workspaceRoles);
  const canApprove = roles.some((role) => ["APPROVER", "AUDITOR", "OWNER"].includes(role));
  const added = data?.memberAdded === false ? `${name}'s account is ready. Add them to this project on the Members card. `
    : canApprove ? `${name} is added and can decide on this plan. `
    : `${name} joined the project but cannot approve yet. An owner can look at their role under People. `;
  const password = typeof data?.firstPassword === "string" ? `Their first password, shown only this once: ${data.firstPassword}. Write it down now and give it to them privately.`
    : data?.user?.created === false ? "Their password and workspace roles have not changed." : "AMC has no copy of their first password.";
  return `${added}${boxed ? "" : password}`.trim();
}

/** How the person who has to act reaches the decision, and the one action for whoever waits: copy this page's link. */
const WAITING_HOW = "They sign in on their own device, or in a private window on this one, then open this page's link: the approval waits for them there.";
/** After a person is added: how they approve, with the link that opens this project at its stage. */
export const approverHowTo = (url) => `To approve, they sign in on their own device, or in a private window on this one (a new private window, so you stay signed in here), `
  + `with their user name and password, then open ${url}. The approval waits for them at the top of that page.`;
const COPY_LINK = { label: "Copy link to this page", copy: true };

/** What acknowledging an item accepts, in a sentence (the item id stays beside it). */
const ACK_PLAIN = { "sod.self_provisioned": "every user here was created in this one workspace, so AMC cannot show that two approvers are two different people. Acknowledging says you accept that" };

/** The viewed stage's `kind` gate as readiness states it, joined with its /gates record (exclusions, request, decisions). */
function liveGate(ctx, kind) {
  const view = ctx.readiness?.gates?.[kind];
  return isObject(view) ? { ...list(ctx.gates).find((row) => row.gateId === view.gateId), ...view } : null;
}

function gateMove(ctx, kind) {
  const { readiness, stage, me } = ctx;
  const gate = liveGate(ctx, kind);
  const status = gate?.status;
  if (status === "QUORUM_MET") {
    if (kind === "direction" && stage !== "activate") return { now: "The direction is approved. Use the approval to move on to Build.", act: { label: "Continue to Build", press: "complete" } };
    if (stage === "activate") return kind === "direction" ? releaseMove(ctx) : { now: "Approved. Activate's release and deployment approval are completed on the Release card.",
      act: { label: "Open the Release card", focus: '[data-card="release"]' } };
    // The second request completing applies: Assemble's resources (effect_gate), or a regulated Adapt plan's activation
    // (plan_review_opened, required while progress waits for plan_activated); a non-regulated Adapt completes without it.
    const adapt = stage === "adapt";
    const effect = codesOf(readiness, adapt ? "plan_review_opened" : "effect_gate");
    const what = adapt ? "activates the plan" : "applies what was built";
    const cardName = adapt ? "Plan activation card" : "Completion effect card";
    const cardSel = adapt ? '[data-card="activation"]' : '[data-card="effect"]';
    const decision = adapt ? planDecision(readiness, ctx) : null;
    if (decision?.optional) {
      const finish = { label: decision.label, press: "complete" };
      const review = { label: "Review workspace rules", focus: cardSel };
      const canReview = ctx.allowed?.openEffect?.allowed || me?.roles?.includes("OWNER");
      return {
        now: "The plan is signed. To use it for every agent in this workspace, get separate approval before you finish. If you finish with just the signature, this step closes and the current rules stay in place.",
        act: canReview ? review : finish,
        other: canReview ? finish : null
      };
    }
    if (decision?.deferred) return { now: "The owner recorded why these rules must wait. The existing workspace plan will stay in place.",
      act: { label: decision.label, press: "complete" } };
    const needed = !adapt || list(ctx.allowed?.progress?.reasonCodes).includes("plan_activated") || codesOf(readiness, "plan_activated").includes("ACTIVATED_AT_COMPLETION");
    const review = adapt && needed ? planStep(ctx) : null;
    if (review?.wrongLink) return { now: "This review link has been replaced. Open the current request in your inbox.", waits: true };
    if (review?.denied) return { now: "A reviewer declined this plan. Check the reason and revise it before asking again.", waits: true };
    if (review?.held) {
      if (!me?.roles?.includes("OWNER")) return { now: "A workspace owner needs to confirm where evidence may be stored before the plan review.", waits: true };
      return { now: "Before opening the plan review, confirm where this workspace can keep evidence.",
        act: { label: "Check storage settings", focus: cardSel } };
    }
    if (review?.needsReview) return ctx.allowed?.openEffect?.allowed ? { effect: true, now: "The earlier review no longer covers these settings. Check them and open a fresh request.",
      act: { label: "Re-open the plan review", press: "open-effect" } } : { now: "The owner needs to open a fresh plan review before you can vote.", waits: true };
    if (decision && !decision.known) return { now: "AMC could not confirm the latest plan votes. Refresh before applying any rules.", waits: true };
    const effectStatus = prefixed(effect, "APPROVAL_STATUS:")[0], ended = !adapt && ["DENIED", "EXPIRED", "CANCELLED"].includes(effectStatus);
    if (needed && (ended || effect.includes("EFFECT_GATE_NOT_OPEN"))) return { effect: true, ended: ended ? effectStatus : null, now: `Approved. Completing ${title(stage)} ${what}, which is a second request: `
      + `a project owner opens it, then the required people approve it on the ${cardName}.`, act: { label: adapt ? "Open the plan review" : "Ask for the second approval that applies the build", press: "open-effect" } };
    if (needed && effectStatus && effectStatus !== "QUORUM_MET" && effectStatus !== "CONSUMED") {
      // Whoever the completion gate excludes (its requester, authors, builders) is excluded from the effect's request too.
      const excludedHere = typeof me?.userId === "string" && list(liveGate(ctx, "completion")?.excludedKeys).some((key) => String(key).endsWith(`:${me.userId}`));
      // Readiness names no engine decisions; this tab remembers its own (a4Who.decidedByMe), as the card's buttons do.
      const requestId = String(prefixed(effect, "APPROVAL_REQUEST:")[0] ?? "").split(":")[0];
      if (requestId && decidedByMe(me?.username, requestId)) return { effect: true, decided: true, now: `You have decided the second request, which ${what}. `
        + `Waiting for the other approvers on the ${cardName} (now ${effectStatus}).`, why: WAITING_HOW, act: COPY_LINK };
      // The engine counts only these workspace roles for the second request, whatever a person may do on the project.
      const counted = list(list(ctx.project?.gateRules).find((row) => row.stage === stage && row.gate === "completion")?.second?.rolesAllowed);
      const counts = !counted.length || counted.some((role) => me?.roles?.includes(role));
      if (!excludedHere && counts && ctx.allowed?.requestChanges?.allowed === true) return { effect: true, now: `Your approval is needed on a second request, which ${what}: `
        + `the approval of the completion above does not count for it. Write a reason on the ${cardName}, then press Approve there. If you have approved it already, nothing more is needed from you.`,
      act: { label: "Write your reason", focus: `${cardSel} [name="engine-reason"]` } };
      return { effect: true, now: `Waiting for the project's approvers to approve the second request, which ${what}, on the ${cardName} (now ${effectStatus}). The approvals of the completion above do not count for it.`,
        why: WAITING_HOW, act: COPY_LINK };
    }
    if (decision) return decision.approved
      ? { now: "Plan and storage approved. Apply these rules to every agent in this workspace?",
        act: { label: decision.label, press: "complete" } }
      : { now: "Check the latest plan review before continuing.", waits: true };
    return { now: `Finish ${STAGE_SHORT[stage]}${stage === "activate" ? "." : ", and the next part begins."}`, act: { label: `Finish ${STAGE_SHORT[stage]}`, press: "complete" } };
  }
  if (status === "PENDING") {
    const sod = codesOf(readiness, "sod");
    if (sod.includes("QUORUM_UNREACHABLE") || sod.includes("SOD_VIOLATION")) {
      const auditor = codesOf(readiness, "gate.required_reviews").some((value) => String(value).includes("AUDITOR"));
      const count = prefixed(sod, "ELIGIBLE:")[0];
      if (count === undefined) return { now: "This step needs more eligible project members. Ask a workspace owner to review the Members card." };
      return peopleMove(ctx, { required: Number(prefixed(sod, "REQUIRED:")[0] ?? gate.required), eligible: Number(count), recorded: gate.approvals ?? 0,
        missingRoleVotes: prefixed(sod, "ROLE_MISSING:"), rolesAllowed: list(gate.request?.rolesAllowed), roleVote: auditor ? "AUDITOR" : null, open: true });
    }
    const excluded = typeof me?.userId === "string" && list(gate.excludedKeys).some((key) => String(key).endsWith(`:${me.userId}`));
    // Alone on a practice project the excluded author may approve: Studio records it as self-approved (A4 single-user rule).
    if (excluded && selfApproves(readiness, gate.required) && ctx.allowed?.decide?.allowed === true) {
      return { now: `${SELF_APPROVE} Write a reason in the Approvals card, then press Approve.`, act: { label: "Write your reason", focus: '.a4-approvals [name="reason"]' } };
    }
    if (excluded && !selfApproves(readiness, gate.required)) return { now: `Waiting for ${gate.required > 1 ? "the other approvers" : "a second person"} to approve: ${gate.approvals ?? 0} of ${gate.required ?? "?"} approvals so far. ${SOD}, so someone else decides.`,
      why: WAITING_HOW, act: COPY_LINK };
    const refusals = list(ctx.allowed?.decide?.reasonCodes);
    if (refusals.includes("A4_DUPLICATE_DECISION")) return { now: `You have decided this one. Waiting for the other approvers: ${gate.approvals ?? 0} of ${gate.required ?? "?"} approvals so far.`,
      why: WAITING_HOW, act: COPY_LINK };
    if (refusals.includes("GATE_ROLE_NOT_ALLOWED")) {
      const roles = list(gate.request?.rolesAllowed);
      return { now: `Only ${roles.map(aRole).join(" or ") || "a person with another role"} can decide this step. Ask an owner to look at your role under People, or to add somebody who has that role.` };
    }
    // Someone who cannot approve reads why here, not only in a disabled button's tooltip (A4-07).
    if (ctx.allowed?.decide && ctx.allowed.decide.allowed !== true && refusals.length) {
      return { now: `You cannot approve this one yet. ${reasonsText(refusals)}`, act: selfApproves(readiness, gate.required) ? { label: "Show what is missing", focus: "#a4Missing" } : { label: "Go to the Members card", focus: ".a4-members" } };
    }
    const reserved = reservedApproval(gate, readiness, me);
    if (reserved) return { now: reserved, waits: true };
    return { now: "Review the specification on this page, write a reason in the Approvals card, then Approve or Request changes.",
      act: { label: "Write your reason", focus: '.a4-approvals [name="reason"]' } };
  }
  if (status === "DENIED") return { now: "This revision was denied. Change an answer under Ask and save it to start a new revision.", act: { label: "Change an answer", focus: "form[data-a4-answers] textarea" } };
  // Before asking: an approval the project's people cannot reach is said first, with the form that adds them (Studio's nextGate preview).
  const next = readiness?.nextGate;
  if (next && next.gate === kind && Number.isSafeInteger(next.eligible) && (next.eligible < next.required || list(next.missingRoleVotes).length)) return peopleMove(ctx, { ...next, open: false });
  // Alone, an acknowledgement only meets a second refusal: the words match amc a4 readiness and Studio's refusal (a4Words).
  if (codesOf(readiness, "sod.self_provisioned").includes("NO_SECOND_APPROVER") && list(readiness?.allowed?.requestGate?.reasonCodes).includes("sod.self_provisioned")) {
    return addReviewer(ctx);
  }
  const ack = toAcknowledge(readiness);
  const questions = partMove(ctx);
  if (questions) return questions;
  if (ack.length) return { now: `Before asking for approval, a project owner acknowledges ${ack.map((item) => `"${itemTitle(item.id)}"`).join(", ")}: ${ACK_PLAIN[ack[0].id] ?? ack[0].nextAction?.label ?? "see Missing requirements"}.`,
    why: "Write a short reason in the Approvals card, then press Acknowledge beside the item under What this step still needs (shown below). Acknowledging after the request would cancel it.",
    act: { label: "Write the reason", focus: '.a4-approvals [name="reason"]' }, also: "#a4Missing" };
  if (codesOf(readiness, "members.candidates").includes("NO_SECOND_APPROVER")) {
    return addReviewer(ctx);
  }
  // Never offer a request whose approval would then be held (A4-04): a missing second member or an unresolved plan
  // comes first, because fixing it afterwards cancels the approvals already given.
  const sodHeld = codesOf(readiness, "sod").some((value) => ["SOD_VIOLATION", "QUORUM_UNREACHABLE"].includes(String(value)));
  const later = [sodHeld ? itemOf(readiness, "sod") : null, itemOf(readiness, "plan_unresolved")]
    .find((entry) => entry && entry.mandatory && entry.status !== "READY" && entry.status !== "COMPLETE" && entry.acknowledged == null);
  if (later) {
    return { now: `Before asking for approval: ${later.nextAction?.label ?? reasonsText([later.id])}`,
      why: "Do this first. Fixing it after the approval would cancel the approvals already given.",
      act: later.id === "sod" ? { label: "Go to the Members card", focus: ".a4-members" } : { label: "Show what is missing", focus: "#a4Missing" } };
  }
  // A step a card's own button takes (the context probe) that completing would still wait for is done before the request:
  // it records a transition, which would cancel approvals already given.
  const cardStep = list(ctx.allowed?.progress?.reasonCodes).find((value) => ITEM_ACTIONS[value] && itemOf(readiness, value)?.status !== "READY");
  if (cardStep) return { now: `Before asking for approval: ${itemOf(readiness, cardStep)?.nextAction?.label ?? cardStep}.`,
    why: "Do this first. Doing it after the approval would cancel the approvals already given.", act: { label: ITEM_ACTIONS[cardStep][0], press: ITEM_ACTIONS[cardStep][1] } };
  const count = next?.gate === kind && Number.isSafeInteger(next?.required)
    ? ` This step needs ${next.required} ${next.required === 1 ? "reviewer" : "reviewers"}${next.roleVote ? `, including one with the ${next.roleVote} role` : ""}.` : "";
  return { now: (kind === "direction" ? "Check the plan and the access your agent needs. When it looks right, ask for approval."
    : "Check the work and the review. When they look right, ask for sign-off.") + count,
    act: { label: requestApprovalLabel(kind), press: `request-${kind}` } };
}

/** Older readiness responses may only say a second person is missing. Prefer an existing account. */
function addReviewer(ctx) {
  const available = list(ctx.members?.candidates).some((row) => !list(ctx.project.members).some((member) => member.principalKey === row.principalKey));
  if (available && ctx.allowed?.addMember?.allowed === true) return {
    now: `Add a second person before asking for approval. ${SOD}. Pick someone on the Members card, choose the approver role and select Add.`,
    act: { label: "Choose an approver", focus: "li[data-principal] select" } };
  return peopleMove(ctx, { required: 1, eligible: 0, open: false });
}

const aRole = (role) => `${/^[AO]/.test(role) ? "an" : "a"} ${role.toLowerCase()}`;
const several = (count) => ({ 1: "One", 2: "Two", 3: "Three" })[count] ?? String(count);
/** Adding anyone ends solo self-approval. Count the other people the step will then need. */
function peopleMove(ctx, { required, eligible, recorded = 0, rolesAllowed = [], roleVote, missingRoleVotes, open }) {
  const solo = ctx.readiness?.selfApprovalAllowed === true;
  const more = Math.max(solo ? required : required - eligible, 0);
  const owner = canInvite(ctx), missing = list(missingRoleVotes), roles = missing.length ? missing : list(rolesAllowed);
  const known = owner ? knownReviewers(ctx, roles.length ? roles : ["APPROVER", "OWNER"]) : [];
  const why = [solo ? "With another person here, others approve this plan. That stays so for the agents you have now, also when they leave." : "",
    open ? "Adding a person cancels this request. Ask for approval again after adding them." : "", owner ? `${NOT_INDEPENDENT}.` : ""].filter(Boolean).join(" ");
  if (known.length) return { people: true, known, why, now: `${more <= 1 ? "One other person has" : `${more} other people have`} to say yes. Add who may decide on this plan.${
    missing.length ? ` AMC needs ${missing.map(aRole).join(" and ")}.` : ""}${open ? " Then ask for approval again." : ""}` };
  // The form in the box makes approvers and auditors. Any other role is given under People.
  const form = owner && (!roles.length || roles.some((role) => ["APPROVER", "AUDITOR"].includes(role)));
  const add = missing.length ? missing.map(aRole).join(" and ") : form ? more === 1 ? "one person" : `${more} people` : "somebody";
  const left = Math.max(required - recorded, 1);
  const which = list(rolesAllowed).map((role) => (left === 1 ? aRole(role) : `${role.toLowerCase()}s`)).join(" or ");
  const now = `${recorded ? `${recorded} of ${required} said yes. ` : ""}${left > 1 ? `${several(left)} other people have` : recorded ? "One other person has" : "Somebody else has"} to say yes${
    which && `: ${which}`}${which && roleVote && left > 1 ? `, at least one of them ${aRole(roleVote)}` : ""}. ${
    form ? `Add ${add} below.` : owner ? "Give somebody this role under People." : `Ask an owner of this workspace to add ${add}.`}${
    required === 1 ? " Later parts need two people." : ""}`;
  return { now, ...(why && { why }), ...(form ? { people: true, known, audit: roles.length > 0 && !roles.includes("APPROVER") }
    : owner ? { act: { label: "Open People", href: "./users" } } : {}) };
}

/** The primary action: one button (or link) per screen; a4.js moves to or presses the page control it names. */
function primary(act, also, style = "a4-primary", hold = "") {
  if (!act) return "";
  if (act.copy) return `<button type="button" class="a4-primary" data-a4-copy-link>${esc(act.label)}</button> <span class="muted" role="status" data-a4-copy-status></span>`;
  if (act.href) return `<a class="button a4-primary" href="${esc(act.href)}">${esc(act.label)}</a>`;
  const target = act.press ? `[data-a4-action="${esc(act.press)}"]` : act.focus;
  return `<button type="button" class="${style}" data-a4-go="${esc(target)}"${hold}${act.press ? " data-a4-press" : ""}${also ? ` data-a4-also="${esc(also)}"` : ""}>${esc(act.label)}</button>`;
}

/** Who must approve the live gate of the viewed stage, why, and how to add a person; "" when no gate is live. */
export function renderWhoApproves(ctx, gate, formShown = false) {
  if (!isObject(gate)) return "";
  const request = isObject(gate.request) ? gate.request : {};
  const required = Number.isSafeInteger(gate.required) ? gate.required : request.requiredApprovals;
  const roles = list(request.rolesAllowed);
  const names = new Map([...list(ctx.project?.members), ...list(ctx.members?.candidates)].map((row) => [row.principalKey, row.username]));
  const excluded = list(gate.excludedKeys).map((key) => names.get(key) ?? key);
  const approved = list(gate.decisions).filter((decision) => String(decision.decision).startsWith("APPROVE")).map((decision) => decision.username);
  const auditor = codesOf(ctx.readiness, "gate.required_reviews").some((value) => String(value).includes("AUDITOR"));
  const legacy = Number(prefixed(codesOf(ctx.readiness, "sod"), "ELIGIBLE:")[0]), row = ctx.readiness?.deciders;
  const remaining = row === undefined ? legacy - (gate.approvals ?? approved.length) : row?.gateId === gate.gateId ? row?.count : null;
  const missing = prefixed(codesOf(ctx.readiness, "sod"), "ROLE_MISSING:");
  const availability = missing.length ? (missing.length === 1 && missing[0] === "AUDITOR" ? "An auditor still needs to approve." : `A vote from ${missing.join(" and ")} is still needed.`)
    : Number.isSafeInteger(remaining) && remaining >= 0 ? `${remaining} other ${remaining === 1 ? "reviewer" : "reviewers"} can approve.` : "";
  // Alone, one self-approval meets a one-approval gate; a gate that needs more says what the person's own approval does instead.
  const who = selfApproves(ctx.readiness, required) ? `${esc(SELF_APPROVE)} Self-approval counts once.` : ctx.readiness?.selfApprovalAllowed === true
    ? esc(selfCountsOnce(required)) : `${SOD}${excluded.length ? `: ${excluded.map(esc).join(", ")} cannot approve this one` : ""}.`;
  return `<div class="a4-who"><p><strong>Who must approve:</strong> ${esc(required ?? "?")} ${required === 1 ? "person" : "different people"} with the workspace role
    ${roles.length ? roles.map(code).join(" or ") : "that the approval policy names"}${auditor ? ", one of them holding AUDITOR" : ""}, who are members of this project
    (workspace owners count). ${who}</p>
    <p>Approved so far: ${approved.length ? approved.map(esc).join(", ") : "nobody yet"}.${availability && !formShown ? ` ${esc(availability)}` : ""}</p>
    ${formShown ? "" : `<p class="muted">Need another reviewer? An owner can add them on the Members card, or look at their role under People.
    Adding a member cancels this request. Ask for approval again after adding them. ${NOT_INDEPENDENT}.</p>`}</div>`;
}

/**
 * The "start here" panel at the top of a project page: the project's name and its notices as chips, the four stages as a
 * route, the viewed stage's eight steps as a route, then the one step a person is on: what it needs, the people an open
 * approval waits for, and one primary action. Every explanation it carried before is one click away.
 * `dress` (make/plan.js) draws the same facts for a page of the new look: it gets the move, the state and these pieces.
 */
export function renderStartHere(ctx, dress = null) {
  const { project, stage } = ctx;
  const move = nextMove(ctx);
  const at = STEPS.indexOf(project.step);
  const kind = project.step === "reviewed" ? "completion" : project.step === "proposed" ? "direction" : null;
  const gate = stage === project.stage && kind ? liveGate(ctx, kind) : null;
  const live = gate && (gate.status === "PENDING" || gate.status === "QUORUM_MET") ? gate : null;
  // Once the step's own approval has its quorum, the people shown are the second request's, never the first's again.
  const approved = stage === project.stage && live?.status === "QUORUM_MET";
  const plan = stage === "adapt" && (approved || project.planStorage?.retryGateId) ? planStep(ctx) : null;
  const here = stage === project.stage;
  const reviewAccess = here && stage === "assemble" && ["proposed", "direction_approved", "built", "reviewed"].includes(project.step) &&
    ctx.stageRevision?.spec?.schema === "amc.a4-assemble-spec/v1" ? buildAccess(ctx.stageRevision.spec.session, ctx.toolScope) : "";
  const planVoters = plan?.current && !plan.needsReview && ["PENDING", "QUORUM_MET"].includes(plan.status);
  const hold = planVoters && plan.status === "QUORUM_MET" && (move.act?.press === "retry-activation" ||
    (move.act?.press === "complete" && planDecision(ctx.readiness, ctx)?.mode === "apply")) ? waitForPlanReview(plan.id) : "";
  const second = approved && !plan ? pendingSecondRequest(ctx) : "";
  // Stopped: on hold, or this Studio cannot make the release (deployment.same_host); never only because no button is offered.
  // One state for the project's own stage (projectState, as Home and the Build page draw it); at that stage the person's own
  // move says whether it is theirs to do now or someone else's.
  const stopped = releaseBlocked(here ? ctx.readiness : ctx.headReadiness);
  const shared = projectState(project, here ? ctx.readiness : ctx.headReadiness ?? null);
  const state = !here || shared === "stop" || shared === "done" ? shared : moveState(project, move, stopped);
  const names = new Map([...list(project.members), ...list(ctx.members?.candidates)].map((row) => [row.principalKey, row.username]));
  // The stage and the workspace plan have separate voters. Never substitute the first group for the second.
  const firstPeople = live && !move.effect && !plan?.id ? approvalPeople(live, ctx.readiness, names, ctx.me?.username) : "";
  const nextTitle = { understand: "Review your answers", confirm: "Check AMC’s summary", explain: "See what AMC proposes",
    propose: "Draft the plan", build: "Build the approved plan", review: "Review the result" }[move.act?.press];
  const heading = project.stage === "retired" ? "Retired" : project.hold ? "On hold" : here && state === "stop" ? "Stopped here"
    : !here ? `Viewing ${STAGE_SHORT[stage] ?? title(stage)}` : nextTitle ?? STEP_PLAIN[project.step] ?? title(project.step);
  const part = here && at >= 0 ? `<p class="muted">${esc(STAGE_PLAIN[stage] ?? title(stage))}: part ${at + 1} of ${STEPS.length}, ${esc(STEP_PLAIN[project.step] ?? project.step)}
      <small class="muted">(${esc(title(stage))}, ${esc(STEP_TITLES[project.step] ?? project.step)})</small>.</p>` : "";
  const fold = (summary, html, key) => moreInfo(summary, html).replace('<details class="more-info"', `<details class="more-info" data-a4-open="start:${key}"`);
  const html = {
    notices: `${practiceBanner(project)}${stageBanner(stage)}`,
    tools: projectTools(ctx),
    example: project.approvedExample && !project.deployedReleaseId && here && !project.hold ? `<section class="a4-storage-review" aria-label="Approved local example">
      <h3>Try this plan on your Mac</h3>
      <p>Qwen3 can draft a reply to one fictional example. Read the instructions before it runs. The agent stays on this Mac and cannot act on the reply.</p>
      <a class="button" href="./a4?try=1&amp;project=${encodeURIComponent(project.projectId)}">Try an example under this plan</a>
    </section>` : "",
    saved: move.act?.press === "confirm" ? savedAnswersForReview(ctx) : "",
    access: reviewAccess,
    people: plan?.id && planVoters ? `<div class="a4-second-people"><strong>Plan and storage reviewers</strong>
        <div data-a4-second="${esc(plan.id)}" data-plan-status="${esc(plan.status)}" data-plan-digest="${esc(plan.digest ?? "")}">
          <span class="muted">Reviewer names are unavailable until AMC checks this request.</span>
        </div></div>`
      : second ? `<div class="a4-second-people" data-a4-second="${esc(second)}"><div hidden data-a4-second-fallback>${firstPeople}</div></div>` : firstPeople,
    buttons: `${primary(dress && move.act?.press === "complete" && planDecision(ctx.readiness, ctx)?.approved
      ? { ...move.act, label: "Switch the rules on for every agent" } : move.act, move.also, "a4-primary", hold)}${primary(move.other, null, "secondary")}`,
    invite: move.people ? inviteForm(ctx, "people", move.known, move.audit) : "",
    folds: `${move.how ? fold("How to release it", `<p class="muted">${esc(move.how).replace(/`([^`]+)`/g, "<code>$1</code>")}</p>`, "how") : ""}
      ${move.why ? fold("Tell me more", `<p class="muted">${esc(move.why)}</p>`, "why") : ""}
      ${live && !move.effect ? fold("Who must approve?", renderWhoApproves(ctx, live, move.people === true), "who") : ""}
      ${dress ? "" : fold(project.practiceActive === true ? "What is a practice project?" : "What is a project?", `${part}<p class="muted">${esc(project.practiceActive === true ? PRACTICE_IS : WHAT_IS_A_PROJECT)}</p>`, "what")}`
  };
  if (dress) return dress(ctx, { move, state: here ? state : "todo", plain: heading, html });
  return `<section class="card a4-start" aria-labelledby="a4StartTitle">
    <div class="a4-head"><h2 class="a4-project-name">${esc(project.name ?? "Agent project")}</h2><div class="a4-chips">${practiceBanner(project)}${stageBanner(stage)}${
      noticeChip("Preview", "A4 Forge is a preview.").replace('<details class="notice-chip"', '<details class="notice-chip" data-a4-open="start:preview"')}${
      noticeChip("Self-reported", `${TRUTH.signatures}. Every A4 record is self-reported; nothing here says the agent is safe, correct or lawful.`)
        .replace('<details class="notice-chip"', '<details class="notice-chip" data-a4-open="start:self"')}</div></div>
    ${html.tools}
    ${stageRoute(project, stage, state)}
    ${html.example}
    <div class="a4-step-panel" data-state="${here ? state : "todo"}">
      <h3 id="a4StartTitle" tabindex="-1"><span class="a4-step-label">What to do now<span class="visually-hidden">: </span></span>${esc(heading)}</h3>
      ${stepRoute(project, stage, state, here && stopped && !project.hold ? "built" : null)}
      <p class="a4-now"${move.keep ? ` data-a4-keep="${esc(move.keep)}"` : ""}><strong>${esc(move.now)}</strong></p>
      ${html.saved}
      ${html.access}
      ${html.people}
      <div class="row wrap">${html.buttons}</div>${html.invite}
      ${html.folds}
    </div></section>`;
}

/** The four stages as a route drawn for explanation (no progress), each the plain name with the A4 name in its hint. */
function introStepperHtml() {
  return routeTrack(STAGES.map((name, index) => ({ label: STAGE_SHORT[name], hint: `${index + 1}. ${STAGE_PLAIN[name]} (${title(name)})` })),
    { label: "The four steps", className: "a4-intro-route", diagram: true });
}

/**
 * The list page's introduction: a short heading, one sentence and the four steps as a route. Who approves, the Add a
 * person form (OWNER, `canAdd`), Users and the terminal commands sit one click away under "Who approves?".
 */
export function renderIntro({ creating = true, canAdd = false, rules } = {}) {
  const steps = STAGES.map((name, index) => `<li><strong>${index + 1}. ${esc(STAGE_PLAIN[name])}</strong><small class="muted">${esc(title(name))}</small></li>`).join("");
  return `<section class="card a4-intro"><h2>Four parts, one after the other</h2>
    <p class="first-use-lead">Say the job, choose the setup and set the rules. Other people say yes before anything goes live.</p>
    ${introStepperHtml()}
    <div class="row wrap">${canAdd ? '<button type="button" class="secondary" data-a4-add-person aria-expanded="false" aria-controls="a4AddPerson">Add a person</button>' : ""}
      ${creating ? "" : '<a class="button secondary" href="./a4?new=1">Make another agent</a><button type="button" class="secondary" data-a4-show-create>Use an agent you already have</button>'}</div>
    ${canAdd ? `<form id="a4AddPerson" class="a4-form a4-add-person" hidden novalidate>
      <label>Their user name <input name="username" autocomplete="off" required maxlength="64" /></label>
      <p class="muted">AMC makes a first password for them and shows it here once. Give it to them yourself.</p>
      <label>What they may do <select name="roles"><option value="APPROVER">Approve steps (APPROVER)</option>
        <option value="APPROVER,AUDITOR">Approve steps and audit (APPROVER, AUDITOR)</option></select></label>
      <p class="muted">${auditRule(rules)}</p>
      <p class="a4-form-error status-bad" role="alert" hidden></p>
      <p class="muted" role="status" data-a4-add-status></p>
      <button type="submit" class="secondary">Add this person</button></form>` : ""}
    ${moreInfo("Who approves?", `<ol class="a4-intro-steps">${steps}</ol>
      <div class="a4-approver-note"><p><strong>Other people approve the later steps, and in real work with a high risk every step.</strong> Add them now or later.</p>
      <p><a class="button secondary" href="./users">Open Users</a></p>
      <details class="a4-terminal"><summary>Use the terminal instead</summary>
        <p class="muted">In the workspace folder run ${code(addUserCommand())}. Later steps need two approvers, and Fit it to your rules (Adapt)
        needs two besides the one who asks who hold AUDITOR or OWNER (${code("--role APPROVER,AUDITOR")}).</p></details>
      <p class="muted">For these steps one more rule counts. ${esc(SOD)}. ${esc(NOT_INDEPENDENT)}.</p></div>`)}</section>`;
}

/** What the Add a person form shows after Studio answers: the first password (once) and the notes, in words. */
export function addedPersonHtml(data) {
  const user = isObject(data?.user) ? data.user : {};
  const password = typeof data?.firstPassword === "string" ? data.firstPassword : null;
  return `<p>${password ? `Added ${esc(user.username)}. Their first password, shown only this once: ${code(password)}` : `${esc(user.username)} already had an account, `
    + "so no new password was made and AMC cannot show the old one."}</p>${password ? "" : `<p>If they no longer have their password, a workspace owner opens Users, presses New password beside
    ${esc(user.username ?? "their name")} and tells them the new one. Then add them to a project on its Members card.</p>`}
    ${list(data?.notes).filter((note) => password || !String(note).includes("already had an account")).map((note) => `<p class="muted">${esc(note)}</p>`).join("")}`;
}

/** The page shown while the preview is off: what A4 is and the exact way to turn it on (the gate itself stays). */
export function previewOffHtml() {
  return `<section class="card a4-start"><h3>Agent projects are turned off in this workspace</h3><p>${esc(WHAT_IS_A_PROJECT)}</p>
    <p>A4 Forge is a preview. It is on by default, and the workspace owner can turn it off.</p><p>${previewNoticeHtml()}</p></section>`;
}

/** The demo workspace is view-only: projects need your own workspace. */
export function demoHtml() {
  return `<section class="card a4-lab">
    <h2>Test a reply</h2>
    <p>AMC checks a made-up reply on this computer. No AI runs and nothing is saved.</p>
    <div id="a4Practice" aria-busy="true">Loading practice examples…</div>
    <details class="more-info"><summary>How do I test my own agent?</summary>
      <p>${esc(WHAT_IS_A_PROJECT)}</p>
      ${desktopPreview() && !windowsPreview() ? "<p>In the Studio menu, choose <strong>Open My Workspace</strong>. Then choose an industry pack on Home.</p>" : ""}
      <p>Type ${code("amc")} in a terminal. AMC opens your own workspace. With an account you can make agents there.</p>
    </details></section>`;
}

/** An error as a sentence, the next step, and its code for the small print. */
const ERROR_TEXT = {
  INPUT_TOO_LARGE: ["What this step sends is larger than Studio accepts, so nothing was saved.",
    "Shorten the longest answers and try again. If it keeps happening, it is a limit in AMC itself: report it with this page's address."],
  A4_STALE_HEAD: ["Someone changed the project while you were working, so nothing was saved.", "The page has reloaded: check it, then try again."],
  A4_STEP_ORDER: ["That step is not next yet.", "Follow the next step at the top of the page."],
  A4_NOT_READY: [null, "See Missing requirements on this page."],
  SOD_VIOLATION: ["You cannot approve your own work (separation of duties).", "Ask another approver to decide it."],
  PRINCIPAL_ROLE_INSUFFICIENT: ["Your workspace role cannot decide this.", "Ask an owner to look at your role under People."],
  A4_NOT_A_MEMBER: ["This plan is not shared with you.", "Its owner can add you. Ask them."],
  DEMO_REFUSED: ["The demo workspace cannot hold agent projects.", "Open your own AMC for that. Type amc in a terminal."],
  A4_AUTH_REQUIRED: ["Your sign-in has ended.", "Sign in again, then retry."],
  NATIVE_CSRF_REQUIRED: ["Studio needs a fresh page before it accepts changes.", "Reload the page and try again."],
  A4_ON_HOLD: ["The project is on hold.", "A project owner resumes it under Approvals, More."],
  FREEZE_ACTIVE: ["An incident freeze is active for this agent, so nothing can change.", "The freeze must be lifted first."],
  A4_PREVIEW_DISABLED: ["A4 is a preview and is turned off in this Studio.", "Stop Studio with amc down and start it again without AMC_A4_PREVIEW=0 (for example AMC_A4_PREVIEW=1 amc up)."],
  // Studio's message names the hold and the commands that end it.
  NATIVE_RESIDENCY_REFUSED: [null, null],
  APPROVAL_POLICY_MISSING: ["An owner must save the first approval rules.", "Ask an owner to open Agents, then try again."],
  APPROVAL_POLICY_UNSIGNED: ["AMC cannot check the approval rules.", "Ask an owner to check them, then try again."],
  A4_PACK_CHANGED: ["This idea was updated.", "Choose it again."],
  A4_PROJECT_NOT_FOUND: ["AMC does not know this agent plan.", "Check the address, or open it from your agents."],
  A4_INTEGRITY_FAILED: ["AMC cannot check the records of this agent.", "Do not decide anything here. Ask an owner."],
  REQUEST_CONFLICT: ["This press did not fit an earlier one, so nothing was saved.", "Press again."],
  A4_KEY_REVOKED: ["AMC cannot sign right now, so nothing was saved.", "Ask an owner to look at the signing keys."],
  A4_SIGNING_UNAVAILABLE: ["AMC cannot sign right now, so nothing was saved.", "Ask an owner to look at the signing keys."],
  A4_VAULT_LOCKED: ["The safe is locked.", "An owner must open it. Then press again."],
  VAULT_LOCKED: ["The safe is locked.", "An owner must open it. Then press again."],
  UNSIGNED_STORE: ["AMC cannot save records right now.", "Ask an owner to look at it."],
  LEDGER_NOT_DURABLE: ["AMC cannot save records right now.", "Ask an owner to look at it."],
  LEDGER_BACKEND_INCOMPLETE: ["AMC cannot save records right now.", "Ask an owner to look at it."],
  A4_INTERNAL: ["AMC could not finish this.", "Load the page and look before you press again."]
};
/** Two answers that come from the door of the server, not from a plan: their own words name no next step. */
const STATUS_TEXT = { 401: ["You are signed out.", "Sign in, then try again."], 429: ["That was too fast for AMC.", "Wait a minute, then try again."] };
export function explainError(error) {
  const raw = String(error?.message ?? error ?? "Something went wrong.");
  const errorCode = typeof error?.code === "string" && !["HTTP_ERROR", "INVALID_RESPONSE"].includes(error.code) ? error.code : null;
  const message = errorCode && raw.startsWith(`${errorCode}: `) ? raw.slice(errorCode.length + 2) : raw;
  const [sentence, next] = ERROR_TEXT[errorCode] ?? STATUS_TEXT[error?.status] ?? [null, errorCode ? "If it happens again, reload the page and check the project." : null];
  // A residency refusal's fixed reason and detail codes (never raw error text) go beside Studio's code.
  const fixed = [error?.data?.detail?.reason, error?.data?.detail?.detail].filter((value, at, all) => typeof value === "string" && all.indexOf(value) === at);
  return { sentence: sentence ?? (errorCode ? message : plainErrorText(message)), detail: sentence && message !== sentence ? message : null, next, code: errorCode && [errorCode, ...fixed].join(" ") };
}
export function errorHtml(error) {
  const { sentence, detail, next, code: errorCode } = explainError(error);
  const lines = refusalLines(error);
  if (lines) return `<span class="status-bad">${error.data.detail.items?.length ? "Not ready yet." : esc(sentence)}</span> <small class="muted"><code>A4_NOT_READY</code></small>${lines}`;
  return `<span class="status-bad">${esc(sentence)}</span>${next ? ` ${esc(next)}` : ""}${detail || errorCode
    ? ` <small class="muted">${detail ? esc(detail) : ""}${errorCode ? ` <code>${esc(errorCode)}</code>` : ""}</small>` : ""}`;
}

/**
 * Example answers, shown as placeholders on every stage (never recorded) and, for Aspire, Assemble and Adapt, filled by
 * "Use an example". Filled text is marked "(sample)" so what gets recorded says so; a choice or a validated list (risk
 * tier, stations, autonomy, provider, path, governance, languages) takes a plain value and the free text beside it carries the mark.
 */
const SAMPLE_MARK = "(sample)";
const S = (text) => `${SAMPLE_MARK} ${text}`;
export const EXAMPLES = {
  aspire: { agent: S("Invoice helper: sorts incoming supplier invoices and flags odd ones"), problem: S("The finance team sorts supplier invoices by hand every week."),
    audience: `${S("Accounts payable clerks")}\n${S("Finance manager")}`, currentWorkflow: S("Clerks read each invoice PDF and type it into the ledger."),
    goals: `${S("Sort invoices by supplier and due date")}\n${S("Flag duplicates")}`, successMetrics: S("Share of invoices sorted without a correction"),
    constraints: S("Read-only access to the ledger"), forbiddenActions: `${S("Never pay an invoice")}\n${S("Never change supplier bank details")}`,
    riskTier: "low", stations: "wealth", governance: "standard" },
  assemble: { capabilities: `${S("Read supplier invoice PDFs")}\n${S("Sort invoices by supplier and due date")}`, autonomy: "advise", providers: "stub", path: "native",
    budget: S("Small: a few build sessions") },
  adapt: { audiences: S("Accounts payable clerks"), languages: "English", preferences: S("Short, plain answers"), excludedUses: S("Paying or approving invoices") },
  activate: { target: "compose", destinationRef: "amc.example.internal:443", leaseScopes: "gateway:llm", stagingRoutes: "/openai", productionRoutes: "/openai",
    modelAllowlist: "gpt-4o-mini", budgetRequestsPerMinute: "30", budgetTokensPerMinute: "20000" }
};
/**
 * The example "Use an example" fills at `stage`, less the fields an Industry Pack suggests (`skip`): an example never
 * replaces what a pack filled, the risk level least of all, even when it is pressed before the pack's answers arrive.
 */
export function exampleFor(stage, skip = []) {
  return Object.fromEntries(Object.entries(EXAMPLES[stage] ?? {}).filter(([questionId]) => !skip.includes(questionId)));
}
/** Stages whose example fills the form; Activate's required answers are all validated values, so it shows placeholders only. */
export const FILLABLE = new Set(["aspire", "assemble", "adapt"]);
export const placeholderOf = (stage, questionId) => {
  const value = EXAMPLES[stage]?.[questionId];
  return typeof value === "string" ? `For example: ${value.replaceAll(`${SAMPLE_MARK} `, "").split("\n").join("; ")}` : "";
};
export const SAMPLE_PROJECT = { name: S("Invoice triage helper"), expertise: "novice" };

/**
 * The digest Understand records for the answers it read (src/a4/spec/aspire.ts answersDigestOf: sha256 of the canonical JSON
 * of [questionId, value] pairs sorted by id). When it matches, the understanding on the page is for the current answers.
 */
const sortDeep = (value) => (Array.isArray(value) ? value.map(sortDeep) : isObject(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortDeep(value[key])])) : value);
export async function answersDigest(answers) {
  const pairs = [...list(answers)].sort((a, b) => String(a.questionId).localeCompare(String(b.questionId))).map((answer) => [answer.questionId, answer.value ?? null]);
  const bytes = new TextEncoder().encode(JSON.stringify(sortDeep(pairs)));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function understandingIsCurrent(spec) {
  const recorded = isObject(spec) && isObject(spec.understanding) ? spec.understanding.answersDigest : null;
  return typeof recorded === "string" && recorded === await answersDigest(spec.answers);
}

/**
 * Home's "Next:" line for an Activate project whose plan is approved: who acts on the release request (release_effect),
 * from that project's readiness; null otherwise (STEP_NEXT then names the part).
 */
export function releaseNext(project, readiness) {
  if (project?.stage === "activate" && project.step === "completion_approved") return releaseOutcome(project, readiness);
  if (project?.stage !== "activate" || project.step !== "proposed" || readiness?.gates?.direction?.status !== "QUORUM_MET") return null;
  const codes = codesOf(readiness, "release_effect");
  if (codes.includes("ASSURANCE_REQUIRED")) return deploymentChecks(codes, itemOf(readiness, "release_effect"));
  const status = prefixed(codes, "APPROVAL_STATUS:")[0];
  if (codes.includes("EFFECT_GATE_NOT_OPEN") || ["DENIED", "EXPIRED", "CANCELLED"].includes(status)) return "Next: the plan is approved; a project owner opens the release request on the Release card.";
  if (status === "PENDING") return "Next: the project's approvers approve the release request on the Release card.";
  if (status === "QUORUM_MET") return "Next: the release request is approved; a project owner releases it on the Release card.";
  return null;
}

function releaseOutcome(project, readiness) {
  return releaseEvidence(project, readiness).recorded
    ? "The operator reported a successful production deployment for this cycle. Check AMC’s verification separately."
    : "Sign-off recorded. Check this cycle’s production receipt and verification on the Release card before relying on the deployment.";
}

/** Home's "Next:" at an approval one person on a practice project gives alone (the same steps the route draws as "now"). */
const SELF_NEXT = { proposed: "Next: ask for approval of the plan, then approve it yourself; it is recorded as self-approved.",
  reviewed: "Next: ask for the final approval, then give it yourself; it is recorded as self-approved." };
/** Home's "Next:" while the project's stage is stopped (projectState): on hold, or the release this Studio cannot make. */
const STOPPED_NEXT = { hold: "This project is on hold until a project owner resumes it.",
  release: "Stopped: this AMC cannot release this agent. Open it to see how to go on." };

/** The project Home continues: the most recently changed one that is not retired, else null. */
export function latestProject(projects) {
  const open = list(projects).filter((project) => isObject(project) && project.stage !== "retired");
  return open.sort((a, b) => String(b.updatedTs ?? "").localeCompare(String(a.updatedTs ?? "")))[0] ?? null;
}

/**
 * Home's first card. With no project: "Build an agent for your industry", one sentence, the industry list, a name and one
 * button. With projects: "Continue <name>", what it needs now in one sentence, one button, and "Start another" as a link.
 * In the demo workspace, which cannot hold projects, it says where building works instead.
 */
export function homeCardHtml({ projects = [], waiting = null, industryHtml = "", demo = false, start = null, latestReadiness = null, owner = "" } = {}) {
  const lead = "Pick your industry, answer plain questions, and AMC drafts the agent with you. A second person approves each step before it moves on.";
  if (demo) {
    return `<h2 id="a4HomeTitle">Ready to test your own agent?</h2>
      <p>This demo cannot hold agent projects. In your own workspace you can choose a model, record actions, compare assessments and tune the agent.${desktopPreview() && !windowsPreview()
        ? "" : ' <a href="./a4">See how to start</a>'}</p>`;
  }
  if (isObject(waiting?.project)) {
    const { project: row, kind } = waiting;
    const asks = kind === "effect"
      ? `needs your approval on a second request, which ${row.stage === "adapt" ? "activates the plan" : "applies what was built"}`
      : kind === "release" ? "needs your approval on its release request, a second request on the approved plan that releases it" : `asks for its ${esc(kind)} approval`;
    // Drawn like the approvals tile beside it: a strong line, not a heading, and its fold inside the tile.
    return `<div class="wait-tile">${icon("wait", { size: 24 })}<div class="wait-tile-words"><strong id="a4HomeTitle" class="wait-title">An approval waits for you</strong>
      <span>${esc(row.name)}: ${esc(STAGE_PLAIN[row.stage] ?? title(row.stage))}</span>
      ${moreInfo("What is asked?", `<p class="first-use-lead">${esc(row.name)}: ${esc(STAGE_PLAIN[row.stage] ?? title(row.stage))} (${esc(title(row.stage))}) ${asks}. Open it, read what it asks for, then approve it or request changes.</p>`)}</div>
      <a class="button" href="./a4Project?project=${encodeURIComponent(row.projectId ?? "")}&stage=${encodeURIComponent(row.stage ?? "")}">Open the approval</a></div>`;
  }
  const project = latestProject(projects);
  if (project) {
    const at = STAGES.indexOf(project.stage);
    const where = at >= 0 ? `Step ${at + 1} of 4: ${STAGE_PLAIN[project.stage]} (${title(project.stage)}). Part: ${STEP_PLAIN[project.step] ?? project.step}.` : "";
    // The same state the project page and the Build page draw (projectState): stopped on hold or when this Studio cannot
    // make the release; waiting at an approval a second person gives; now when the person approves it alone (practice).
    const state = projectState(project, latestReadiness);
    const route = at >= 0 ? routeTrack(STAGES.map((name, index) => ({ label: STAGE_SHORT[name], hint: `${STAGE_PLAIN[name]} (${title(name)})`,
      state: index < at ? "done" : index > at ? "todo" : state })), { label: `Where ${project.name} is` }) : "";
    const alone = state === "now" && ["proposed", "reviewed"].includes(project.step);
    const guided = owner && project.createdByKey === owner && activeDraft(project) && project.revisionNo > 0;
    return `<h2 id="a4HomeTitle">Continue ${esc(project.name)}</h2>
      ${route}
      <p class="first-use-lead">${esc(project.hold ? STOPPED_NEXT.hold : state === "stop" && releaseBlocked(latestReadiness) ? STOPPED_NEXT.release
        : state === "done" ? "Release recorded. Review the outcome, check the evidence with Score or use Tune to start another cycle."
        : releaseNext(project, latestReadiness) ?? (alone ? SELF_NEXT[project.step] : null) ?? STEP_NEXT[project.step] ?? "Open it to see what it needs next.")}</p>
      <div class="row wrap a4-home-actions"><a class="button" href="./a4Project?project=${encodeURIComponent(project.projectId ?? "")}">Continue</a>
      ${guided ? `<a href="./a4?try=1&amp;project=${encodeURIComponent(project.projectId)}">Try this draft</a>` : ""}
      <a href="./a4?new=1">Start another</a></div>
      ${where ? moreInfo("Which part?", `<p class="muted">${esc(where)}</p>`) : ""}`;
  }
  return `<h2 id="a4HomeTitle">Build an agent for your industry</h2><p class="first-use-lead">${esc(lead)}</p>
    ${renderCreateForm(true, industryHtml, { home: true, start })}
    ${noticeChip("Preview", `A4 Forge preview. ${TRUTH.signatures}; nothing here says the agent is safe, correct or lawful.`)}`;
}
