// Shared by the A4 project pages and the home page’s “Start an agent project” card.
// Every call goes through apiNativeRequest. Studio re-checks every action: a disabled button is a convenience only.
import { restoreStorageChoices } from "./a4LocalStorage.js";
import { planVoteChanged } from "./a4PlanStep.js";
import { bindChoices, choiceTarget, missingToolMessage, validToolAnswer } from "./a4Choices.js";
import { apiGet, apiNativeRequest, navigationPending, onClaims, onProjectRequestFailure, waitForPage, whoami } from "./api.js";
import { sameSession, watchA4Session } from "./a4Session.js";
import { mountFinder } from "./a4Finder.js";
import { projectToolController } from "./a4Assessment.js";
import { installClaimStrip } from "./components/claimBadge.js";
import { renderHandholdingSteps } from "./components/handholdingSteps.js";
import { stageAction, stageCards } from "./a4Cards.js";
import * as view from "./a4View.js";
import * as start from "./a4Start.js";
import * as packs from "./a4Pack.js";
import { approvalWaiting, canCreate, isOwner } from "./a4Who.js";
import { register as registerAspire } from "./a4Aspire.js";
import { register as registerAssemble } from "./a4Assemble.js";
import { register as registerAdapt } from "./a4Adapt.js";
import { register as registerActivate } from "./a4Activate.js";
import { API, claimSink, editorActive, errorText, guarded, listOf, me, notice, one, params, previewOptions, retireEditor, root, send, setClaimSink, setMe, setShowClaims,
  requestsChanged, showClaims, showError, storePack, storedPack, tell, uuid } from "./a4Send.js";
import { bindCreateForm, renderListPage, showApprovalSetup } from "./a4ListPage.js";
import { isA4StorageHold, readA4StorageHold } from "./a4StorageHold.js";
import { syncWaiting } from "./homeView.js";
import { plainErrorText } from "./plainError.js";
import { mountProjectReview } from "./a4DraftReview.js";
import { bindProjectSigners, planReviewCurrent, secondVoteChanged, showSecondPeople } from "./a4Approvals.js";
const WAIT = (error) => (error ? `<p class="status-bad" role="alert">${view.esc(error)}${/again/i.test(error) ? "" : " Reload the page to try again."}</p>` : '<p class="muted" role="status">Loading…</p>');

const page = document.body.dataset.page;
const projectIdFromUrl = params.get("project");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
for (const register of [registerAspire, registerAssemble, registerAdapt, registerActivate]) register();

/** The head a transition response names (its seq, or a head it returns); null when Studio named none. */
const headSeqOf = (data) => [data?.seq, data?.headSeq, data?.head?.headSeq, data?.project?.headSeq].find(Number.isSafeInteger) ?? null;

function finder(who, options) {
  mountFinder({ root, demo: who?.userId === "local-demo", builder: canCreate(who, options), owner: isOwner(who),
    loadProjects: async () => {
      const data = await apiNativeRequest(`${API}/projects`);
      return sameSession(await apiGet("/auth/me")) ? listOf(data, "projects") : null;
    } });
}

/**
 * Home's first card (a4Start.homeCardHtml): build an agent, or continue the latest project. It is filled only when the
 * preview answers and this person may create projects; the demo workspace gets a short note instead. The nav link is
 * shown by default and hidden here when Studio reports the preview off.
 */
async function showHomeEntry() {
  const card = document.getElementById("a4HomeCard");
  try {
    // Studio refuses every A4 route to the local demo session (DEMO_REFUSED, 403), so Home does not ask on each load.
    const who = await whoami();
    if (who?.userId === "local-demo") {
      if (who.a4Preview !== true) return;
      const home = document.getElementById("homeStart");
      if (home) {
        home.dataset.a4Access = "demo";
        home.dispatchEvent(new Event("a4-ready"));
      }
      finder(who);
      if (card) { card.innerHTML = start.homeCardHtml({ demo: true }); card.hidden = false; }
      return;
    }
    const options = await previewOptions();
    if (!options) {
      document.getElementById("a4NavLink")?.setAttribute("hidden", "");
      return;
    }
    // The two Home modules can finish in either order. Never offer a guided run until the workspace permits it.
    const home = document.getElementById("homeStart");
    if (home) {
      home.dataset.a4Access = !canCreate(who, options) ? "viewer" : isOwner(who) ? "owner" : "operator";
      home.dispatchEvent(new Event("a4-ready"));
    }
    setMe(who);
    finder(who, options);
    const projects = listOf(await apiNativeRequest(`${API}/projects`), "projects");
    if (!card || (projects.length === 0 && !canCreate(who, options))) return;
    // New owners go directly to the guided trial. Other builders can open the inline project form.
    if (!projects.length && isOwner(who)) return;
    const catalog = projects.length === 0 ? listOf(await apiGet("/industry-packs/list").catch(() => null), "packs") : [];
    const waiting = await approvalWaiting(projects, who, apiNativeRequest, API);
    // The route and the Next line read the project's state from its head-stage readiness (a4Journey projectState): a hold,
    // the release this Studio cannot make, who acts on a release request, and whether one person approves alone.
    const latest = waiting ? null : start.latestProject(projects);
    const latestReadiness = latest
      ? await apiNativeRequest(`${API}/projects/${encodeURIComponent(latest.projectId)}/readiness`).then((reply) => reply?.readiness ?? reply, () => null) : null;
    card.innerHTML = start.homeCardHtml({ projects, waiting, industryHtml: packs.packSelectHtml(catalog, null, { fold: true }), start: options.workspace?.start ?? null,
      latestReadiness, owner: canCreate(who, options) && isOwner(who) && who.userId ? "LOCAL_USER:" + who.userId : "" });
    const homeForm = card.querySelector("#a4HomeForm");
    if (homeForm) {
      notice.setAttribute("role", "status");
      homeForm.prepend(notice);
      watchA4Session(homeForm);
      watchStorage(() => null, (error, details) => showStorageHold(error, { ...details, target: card }));
    }
    bindCreateForm(homeForm);
    placeHomeCard(card, { waiting: Boolean(waiting), empty: projects.length === 0 });
  } catch {
    // Signed out, unreachable or refused: the card stays absent, which is the preview gate's closed state.
  }
}

/**
 * Where Home's A4 card goes: an approval that waits joins "Waiting for you"; with no project yet the start form stays
 * folded behind the "Build an agent" tile, which opens it in place; otherwise it shows the project's route.
 */
function placeHomeCard(card, { waiting, empty }) {
  const list = document.getElementById("homeWaitingList");
  if (waiting && list) {
    card.classList.remove("card");
    list.insertBefore(card, list.firstChild);
    card.hidden = false;
    syncWaiting(document);
    return;
  }
  card.hidden = empty;
  if (!empty || document.body.dataset.buildTileBound === "1") return;
  document.body.dataset.buildTileBound = "1";
  // app.js redraws the tiles, so the click is caught on the document rather than on the tile itself.
  document.addEventListener("click", (event) => {
    const tile = event.target?.closest?.("#homeBuildTile");
    if (!tile || !card.isConnected || !card.querySelector("#a4HomeForm")) return;
    event.preventDefault();
    card.hidden = false;
    card.scrollIntoView({ block: "start", behavior: "smooth" });
    card.querySelector("#a4HomeForm select, #a4HomeForm input")?.focus({ preventScroll: true });
  });
}

function mountProject(projectId, options, session, make = null) {
  const { refreshTools, reviewedChange, pauseScore, resumeScore } = projectToolController(root, session, params.get("tool"));
  const projectPath = (sub) => `${API}/projects/${encodeURIComponent(projectId)}${sub}`;
  const state = { project: null, readiness: null, headReadiness: null, gates: [], revision: null, stageRevision: null, comments: [], members: null, diff: null, refs: [], options, laterRead: false };
  let stage = null, activeCard = params.get("card") || "specification", cursor = 0, timer = null;
  const invited = []; // what each Add a person answered on this page (first passwords included), never stored
  let loading = null, loadAgain = false, storageHeld = false, heartbeatTimer = null;
  const stopped = () => storageHeld || !root.isConnected;
  let presence = [], presenceError = "", conflict = null, specBase = null;
  // The gate and readiness digest the approvals bar first showed. Polls re-render the bar, so a decision binds these,
  // never whatever the newest poll loaded; a change disables deciding until the user shows the new gate.
  let reviewed = null;
  // This page's last Understand and Explain responses: P1-57 publishes no read route for them yet, so they are shown
  // only to the member who ran them, until the page reloads or the project's stage or revision changes (loadOnce).
  let reflection = null, explanation = null;
  const drafts = new Map();
  // ?pack= starts Aspire from an Industry Pack: its suggestions fill empty answers once, on the page only (a4Pack.js).
  // The pack chosen at the start stays with the project in this browser (A4-09), not only in the address.
  let startPackId = packs.packIdOf(params.get("pack")) ?? packs.packIdOf(storedPack(projectId));
  if (packs.packIdOf(params.get("pack"))) storePack(projectId, packs.packIdOf(params.get("pack")));
  let startPack = null, packFilled = null, packFilledAt = null;
  // Save answers binds the head the first answer edit began on, and each edited answer remembers Studio's value then:
  // a poll that shows another member's change to one of them holds Save instead of overwriting it.
  let answerBase = null;
  const dress = make?.dress ?? null;
  let shownCtx = null; // what the last render showed, for a press that makes several records in a row
  const answerStarts = new Map();

  const stagePath = (sub) => projectPath(`/stages/${stage}/${sub}`);
  // The editor's base: the spec without the answers Studio carries, so the merge and the proposal never name them.
  const specBaseNow = () => ({ revisionNo: state.project.revisionNo, headSeq: state.project.headSeq, spec: view.editableSpec(state.revision?.spec) });
  const headBinding = () => ({ expectedHeadSeq: state.project.headSeq, clientRequestId: uuid() });
  // ?card= is user-editable: only a card registered for the viewed stage is sent, so Studio never refuses every heartbeat and poll.
  const presenceCard = () => `${stage}:${stageCards(stage).some((card) => card.id === activeCard) ? activeCard : "specification"}`;
  // Every <details> the page renders carries data-a4-open; a re-render keeps the open/closed state the user chose by
  // this key, and every other section follows its rendered default (a thread opens when its first comment arrives).
  const toggled = new Map();
  const detailsKey = (details) => `${details.closest("[data-card]")?.dataset.card ?? "page"}:${details.dataset.a4Open}`;
  // A candidate's role select is kept per principal, so a poll's re-render never resets it to the first role.
  const draftKey = (field) => {
    if (!field.name || field.type === "password" || field.closest(".approval-sign, [data-storage-draft]")) return null;
    const principal = field.closest("[data-principal]")?.dataset.principal;
    return principal !== undefined ? `member:${principal}:${field.name}` : `${field.closest("[data-card]")?.dataset.card ?? "page"}:${field.name}`;
  };
  // Answers come from the newest revision recorded at the viewed stage, the revision Studio's own Ask merges into: after
  // the next stage opens, or after a reopen, that is not the head revision. A stage with no revision shows none.
  const shownAnswers = () => listOf(state.stageRevision?.spec?.answers, "answers");
  const answerSteps = new Set(["understand", "confirm", "explain", "propose"]);
  const answerDrift = () => [...answerStarts].some(([id, start]) => view.answerText(shownAnswers(), id) !== start);
  const changedAnswer = field => field.value.trim() !== field.defaultValue.trim();
  const editedAnswers = scope => [...scope.querySelectorAll("form[data-a4-answers] textarea[name]")].filter(changedAnswer);
  const hasAnswerEdits = () => answerDrift() || editedAnswers(root).length > 0;
  function openContainingDetails(element) {
    for (let fold = element.closest("details"); fold; fold = fold.parentElement?.closest("details")) fold.open = true;
  }
  function syncAnswerButtons() {
    const form = root.querySelector("form[data-a4-answers]");
    if (!form) return;
    const changed = hasAnswerEdits();
    const warning = form.querySelector("[data-answer-warning]");
    form.querySelector('[data-a4-action="discard-answers"]').hidden = !changed;
    if (!changed) warning.hidden = true;
  }
  function warnAboutAnswerEdits() {
    const warning = root.querySelector("[data-answer-warning]");
    if (!warning) return;
    openContainingDetails(warning);
    warning.hidden = false;
    // Preserve the page notice. It may contain Retry for a previous write.
    warning.focus();
  }
  const dropAnswerDrafts = (card) => {
    for (const id of answerStarts.keys()) drafts.delete(`${card}:${id}`);
    answerStarts.clear();
    answerBase = null;
  };
  /** What keeps the check of Setup waiting: its AI run works, stands open or failed (src/a4/assembleBuild.ts reviewRefusals). */
  const runHolds = (readiness) => stage === "assemble" && state.project?.step === "built" ? (readiness?.allowed?.review?.reasonCodes ?? []).join(" ") : "";
  const buildRunning = () => runHolds(state.readiness).includes("BUILD_RUNNING") || state.readiness?.items.some((item) => item.reasonCodes.includes("BUILD_RUNNING")) === true;
  /** The end of that run is no event of the project. So the page asks how it stands, for as long as the check waits for it. */
  const runMoved = async () => {
    const shown = runHolds(state.readiness);
    return shown !== "" && runHolds(one(await apiNativeRequest(projectPath(`/readiness?stage=${stage}`)), "readiness")) !== shown;
  };
  const shownReview = () => {
    const { open, met } = view.currentGates(state.gates, stage, state.readiness);
    return view.gateReview(open ?? met, state.readiness);
  };
  /**
   * The pinned review of `gate`; refuses when Studio published no digest, when the page now shows a different gate or
   * readiness than the user reviewed, or when the specification card shows another revision than the one the gate binds.
   */
  const reviewedFor = (gate) => {
    const review = view.gateReview(gate, state.readiness);
    if (!view.boundReview(review)) throw new Error(`${view.UNBOUND}. Nothing was sent.`);
    if (!view.sameReview(reviewed, review)) throw new Error(`${view.GATE_CHANGED}. Show the current gate and review it first.`);
    if (reviewed.revisionNo !== state.revision?.revisionNo) throw new Error(`${view.OTHER_REVISION}. Nothing was sent.`);
    // The editor then shows the member's own draft, not the revision the gate binds.
    if (specBase !== null) throw new Error(`${view.specDraftNote(reviewed.revisionNo)}. Nothing was sent.`);
    return reviewed;
  };
  /** Only a bound gate whose revision the specification card shows can become the reviewed one. */
  const pinnable = (review) => view.boundReview(review) && review.revisionNo === state.revision?.revisionNo;

  /**
   * One load at a time (polls, actions and conflicts all ask for one): a load asked for while one runs makes that load
   * run once more, so every caller's await ends after a load that began after its call.
   */
  function load() {
    if (stopped()) return Promise.resolve();
    if (loading) {
      loadAgain = true;
      return loading;
    }
    loading = (async () => {
      try {
        do {
          loadAgain = false;
          await loadOnce();
        } while (loadAgain && !stopped());
      } catch (error) {
        if (!isA4StorageHold(error)) throw error;
        await refreshFailure(error);
      } finally {
        loading = null;
        setClaimSink(null);
      }
    })();
    return loading;
  }

  watchStorage(() => projectId, refreshFailure);
  session.onPause = () => { clearTimeout(timer); pauseScore(); };
  session.onResume = () => { resumeScore(); if (state.project) schedule(0); };
  session.onDiscard = () => {
    clearTimeout(timer);
    clearInterval(heartbeatTimer);
    drafts.clear();
    invited.length = 0;
    reflection = explanation = reviewed = null;
  };

  async function refreshFailure(error, { refusedId } = {}) {
    if (stopped()) return;
    if (isA4StorageHold(error)) {
      storageHeld = true;
      clearTimeout(timer);
      clearInterval(heartbeatTimer);
      return showStorageHold(error, { stage, projectId, refusedId }).catch(pageLoadError);
    }
    if (navigationPending() && !await waitForPage()) return;
    if (!stopped()) showError(error);
  }
  // These callbacks run after a review or signature has already been accepted.
  // An interrupted refresh must never retry the original write.
  const backgroundReload = () => load().catch(refreshFailure);

  async function loadOnce() {
    // The reads are separate requests: a write landing between them (a new revision and its gate) would show one
    // revision's gate under another revision's specification. Read again until they agree, three times at most; a view
    // that still disagrees is shown, but its gate is never pinned and deciding stays disabled (pinnable, the bar).
    for (let attempt = 1; ; attempt += 1) {
      setClaimSink([]);
      const read = await readProject();
      if (view.oneRevision(read.project, read.revision, read.gates, read.readiness) || attempt === 3) {
        // A statement binds the head it was recorded at: once a later revision or another stage supersedes it, Confirm could
        // only be refused. The revision Understand itself records keeps it (view.statementHolds).
        if (state.project) {
          if (!view.statementHolds(reflection, state.project, read.project)) reflection = null;
          if (!view.statementHolds(explanation, state.project, read.project)) explanation = null;
        }
        Object.assign(state, read);
        stage = read.stage;
        break;
      }
    }
    // Everything up to the head is rendered now, so a poll reports only what comes after it.
    cursor = Math.max(cursor, state.project.headSeq + 1);
    const shown = shownReview();
    if (reviewed === null && pinnable(shown)) reviewed = shown;
    if (!await session.current()) return;
    render(true);
    // HP-48: Studio serves each read in turn, so the page draws first; comments, members, diff and refs follow ("Loading…").
    const details = await readLater(state.project);
    if (!details) {
      // A browser prompt can cancel the navigation. Re-check the account and reload the current revision.
      if (await waitForPage() && await session.current()) loadAgain = true;
      return;
    }
    Object.assign(state, details);
    if (!await session.current()) return;
    render();
    void startFromPack().catch(refreshFailure);
    showClaims(claimSink); // a failed load leaves the previous load's labels beside the previous load's content
  }

  // Missing secondary data can leave its panel unavailable. An explicit
  // storage refusal instead stops every project action immediately.
  function optionalRead(error, fallback) {
    if (isA4StorageHold(error)) throw error;
    return fallback;
  }

  async function readProject() {
    const project = one(await apiNativeRequest(projectPath("")), "project");
    // The page keeps the stage it opened on: following the head would put one stage's drafts, answers and statements
    // under the next one. The header says when the project is at another stage (movedNote).
    const viewStage = stage ?? (view.STAGES.includes(params.get("stage")) ? params.get("stage")
      : view.STAGES.includes(project.stage) ? project.stage : "activate");
    const [readiness, gates, revision, revisions, headReadiness, toolScope] = await Promise.all([
      apiNativeRequest(projectPath(`/readiness?stage=${viewStage}`)).then((data) => one(data, "readiness")),
      apiNativeRequest(projectPath("/gates")).then((data) => listOf(data, "gates")),
      // The resolved view (P2-42): Adapt's derived parts put back and checked by Studio; the stored form binds them by sha256.
      project.revisionNo > 0 ? apiNativeRequest(projectPath(`/revisions/${project.revisionNo}/resolved`)).then((data) => one(data, "revision")) : null,
      apiNativeRequest(projectPath("/revisions")).then((data) => listOf(data, "revisions")),
      // Viewing another stage, the route draws the project's own stage from that stage's readiness (a hold, a release
      // this Studio cannot make), as Home and the Build page do; a failed read only leaves that waypoint less precise.
      viewStage === project.stage ? null : apiNativeRequest(projectPath("/readiness")).then((data) => one(data, "readiness"), error => optionalRead(error, null)),
      viewStage === "assemble" && project.agentId
        ? apiNativeRequest("/api/v1/native-tasks/options?agentId=" + encodeURIComponent(project.agentId))
          .then(data => data?.agentId === project.agentId && data.executionBlocked === false && !data.demo &&
            Array.isArray(data.scope?.tools) ? data.scope : null, error => optionalRead(error, null))
        : null
    ]);
    // A revision past the head read above landed between the reads; the next load shows it.
    const atStage = revisions.filter((row) => row.stage === viewStage && Number.isSafeInteger(row.revisionNo) && row.revisionNo <= project.revisionNo)
      .map((row) => row.revisionNo);
    const stageNo = atStage.length > 0 ? Math.max(...atStage) : null;
    const stageRevision = stageNo === null ? null : stageNo === revision?.revisionNo ? revision
      : one(await apiNativeRequest(projectPath(`/revisions/${stageNo}/resolved`)), "revision");
    // understandingCurrent: Studio's recorded understanding was made for the answers shown. After a reload Confirm binds the head shown then.
    const read = { project, readiness, headReadiness, gates, revision, revisions, stageRevision, stage: viewStage, toolScope, understandingCurrent: await start.understandingIsCurrent(stageRevision?.spec).catch(() => false) };
    return { ...read, agentKnown: await make?.knownBefore({ ...read, options, answers: stageRevision?.spec?.answers }, (path) => apiNativeRequest(projectPath(path)).then((data) => one(data, "revision"), (error) => optionalRead(error, null))) };
  }
  async function readLater(project) {
    // Only the optional reads are cancelled on leaving. The first panel can already send a vote.
    const controller = new AbortController(), { signal } = controller;
    const leaving = () => controller.abort(), detail = path => apiNativeRequest(projectPath(path), { signal });
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pagehide", leaving);
    try {
      const [comments, members, diff, refs, confirmations, trials] = await Promise.all([
        detail("/comments").then(data => listOf(data, "comments")),
        detail("/members").catch(error => optionalRead(error, { error: errorText(error) })),
        project.revisionNo < 2 ? null : detail(`/revisions/diff?from=${project.revisionNo - 1}&to=${project.revisionNo}`).catch(error => optionalRead(error, { error: errorText(error) })),
        detail(`/evidence?revision=${project.revisionNo}`).then(data => listOf(data, "refs")),
        make?.readConfirmations(detail, project.headSeq).catch(error => optionalRead(error, null)),
        make?.readTrials(detail, project, state.readiness).catch(error => optionalRead(error, error?.status === 403 ? "restricted" : null))
      ]);
      return signal.aborted ? null : { comments, members, diff, refs, confirmations, trials, laterRead: true, laterError: null };
    } catch (error) {
      if (isA4StorageHold(error)) { controller.abort(); throw error; }
      if (signal.aborted) return null;
      controller.abort(); // One failed detail can leave its siblings pending after the listeners are removed.
      if (state.laterRead) showError(error);
      return { laterError: plainErrorText(error), confirmations: null, trials: null };
    } finally {
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pagehide", leaving);
    }
  }

  function render(readingDetails = false) {
    if (stopped()) return;
    const fields = () => new Map([...root.querySelectorAll("[name]")].map((field) => [draftKey(field), field]).filter(([key]) => key));
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const storage = root.querySelector("[data-storage-draft]");
    const focused = active && draftKey(active), choice = active?.dataset.choiceFocus;
    const caret = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    for (const details of root.querySelectorAll("details[data-a4-open]")) {
      if (details.open === details.hasAttribute("data-a4-default-open")) toggled.delete(detailsKey(details));
      else toggled.set(detailsKey(details), details.open);
    }
    const { project, readiness } = state;
    const shown = shownReview();
    const gateChange = view.boundReview(shown) && reviewed && !view.sameReview(reviewed, shown) ? { from: reviewed, to: shown } : null;
    const ctx = { ...state, stage, readingDetails, inboxReviewId: params.get("review"), allowed: readiness.allowed, me, gateChange, reflection, explanation, answerDrift: answerDrift(), specDraft: specBase !== null,
      questions: listOf(state.options?.questions?.[stage], "questions").map((question) => ({ ...question, example: start.placeholderOf(stage, question.id),
        ...(stage === "adapt" && Array.isArray(state.options?.catalogTerms?.[question.id]) ? { terms: state.options.catalogTerms[question.id] } : {}) })),
      answers: shownAnswers(), understandingCurrent: state.understandingCurrent, exampleOffered: start.FILLABLE.has(stage) && stage === state.project.stage };
    // The project summary also carries the current version and stage links.
    shownCtx = ctx;
    root.innerHTML = `${dress ? "" : view.holdBanner(project)}${start.renderStartHere(ctx, dress)}${startPack && stage === "aspire" ? packs.packPanelHtml(startPack, state.project.revisionNo === packFilledAt ? packFilled ?? 0 : 0, project.industryPack, project.agentId) : ""}${conflict ? view.renderConflict(conflict) : ""}
      <details class="card more-info a4-about" data-a4-open="about"><summary>About this project</summary><div class="more-info-body"><p class="muted">Agent <code>${view.esc(project.agentId)}</code> ·
        <span title="revision ${view.esc(project.revisionNo)}, head ${view.esc(project.headSeq)}">version ${view.esc(project.revisionNo)}</span></p>${view.stageLinks(project, stage)}${view.movedNote(project, stage)}
        <p class="muted">${view.esc(readiness.claimBoundary)}</p><h4>The eight steps of a stage</h4><div id="a4Steps"></div></div></details>
      <div class="a4-cards">${stageCards(stage).map((card) => view.renderCard(card, ctx, state.comments)).join("")}</div>
      <section class="card"><h4>What changed since the last version</h4>${!state.laterRead ? WAIT(state.laterError) : state.diff?.error ? `<p class="status-bad">${view.esc(state.diff.error)}</p>`
        : view.renderDifferences(state.diff, project)}</section>
      <section class="card" id="a4Missing" tabindex="-1"><h4>What this step still needs <small class="a4-code">(Missing requirements)</small></h4>${view.renderMissing(readiness, stage, (key) => view.nameOf(ctx, key), make?.mayAlone(ctx))}</section>
      ${state.laterRead ? view.renderLanes(readiness, state.refs, project.revisionNo) : `<section class="card">${WAIT(state.laterError)}</section>`}${view.renderApprovalsBar(ctx)}${state.laterRead ? view.renderMembers(ctx) : ""}
      <section class="card"><h4>Here now</h4><div id="a4Presence"></div></section>`;
    // The person votes beside the plan: the card with the reason and the buttons stands in the panel then.
    make?.placeVotes(root);
    renderHandholdingSteps(root.querySelector("#a4Steps"), view.stepRows(project, stage));
    showSecondPeople(root, me, render);
    mountProjectReview(root, state, stage, backgroundReload);
    bindProjectSigners(root, project, me, message => { tell(message); requestsChanged(); void backgroundReload(); });
    renderPresenceChips();
    foldAway();
    refreshTools(ctx, active);
    for (const details of root.querySelectorAll("details[data-a4-open]")) {
      if (toggled.has(detailsKey(details))) details.open = toggled.get(detailsKey(details));
    }
    if (state.laterRead && params.get("card") === "members" && !root.dataset.focusedMembers) {
      const members = root.querySelector(".a4-members");
      if (members) {
        root.dataset.focusedMembers = "true";
        members.tabIndex = -1;
        members.focus();
      }
    }
    for (const [key, field] of fields()) {
      if (field.name === "inviteAuditor") field.checked = drafts.get(key) === true;
      else if (drafts.has(key)) field.value = drafts.get(key);
      if (key === focused) { field.focus(); if (caret && typeof field.setSelectionRange === "function") field.setSelectionRange(...caret); }
    }
    restoreStorageChoices(root, storage, active);
    bindChoices(root, choice);
    syncAnswerButtons();
    if (active?.matches("#a4StartTitle, .a4-step-panel :is([data-a4-press], [data-a4-chain])")) {
      const heading = root.querySelector("#a4StartTitle");
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "nearest" });
    }
    root.dispatchEvent(new Event("a4-drawn"));
  }

  /**
   * One press of a person that makes several records: each step runs through its own button's handler, bindings and
   * checks. It stops where the project asks for something else (nextMove), so a second press goes on from there.
   */
  async function runChain(names) {
    for (let at = 0; at < names.length; at += 1) {
      const press = start.nextMove(shownCtx).act?.press;
      if (!names.includes(press)) return;
      const button = root.querySelector(`[data-a4-action="${press}"]`);
      if (!button || button.disabled) return tell(button?.title || "That control is not on this page yet. Reload the page.");
      const head = state.project.headSeq;
      await act(press, button);
      if (state.project.headSeq === head) return; // nothing was recorded: never press the same step twice
    }
  }
  /** The answers a person changed beside the plan (make/plan.js), then what AMC understands from them. */
  async function saveAndUnderstand(answers) {
    await run({ label: "Save answers", path: stagePath("answers"), body: { ...headBinding(), answers }, clears: [] });
    await runChain(["understand"]);
  }

  /**
   * One thing at a time: the section the next action lives in stays on the page, with the approvals bar; every other
   * section of the stage moves, unchanged, under one closed "Everything else" (What to do now opens it when it points there).
   */
  function foldAway() {
    const go = root.querySelector(".a4-start [data-a4-go]");
    let target = null;
    try { target = go ? root.querySelector(go.dataset.a4Go) : null; } catch { target = null; }
    const sections = [...root.querySelectorAll(":scope > .a4-cards > .a4-card, :scope > .a4-cards ~ :is(section, details, .a4-lanes)")];
    // A step that needs a second section too (acknowledging an item listed under Missing requirements) names it in data-a4-also.
    const also = go?.dataset.a4Also ?? null;
    // Kept in sight (A4-08): the answers while the step asks for them, the specification and the Approvals card while an
    // approval is under way, and the build card (its Run a task link) from Build to Review. The panel's own target is
    // kept wherever it is; Members and the rest fold, and the panel's go-to opens a fold when it points into one.
    // A stopped step (the release this Studio cannot make, a hold) has nothing to fill in: every section folds.
    // Beside the plan of the new look the paper already shows the answers, so only what the next step names stays open.
    // A person who decides about a plan can read what AMC wrote into it, without looking for it.
    const voting = dress && root.querySelector('[data-m-approvals] [data-a4-action="approve"]') !== null;
    const step = !dress && state.project.stage === stage && !root.querySelector('.a4-step-panel[data-state="stop"]') ? state.project.step : null;
    // A move that sends a person to a card without a button there (the Members card) names it in data-a4-keep.
    const keep = [...(root.querySelector(".a4-start .a4-now")?.dataset.a4Keep ? [root.querySelector(".a4-start .a4-now").dataset.a4Keep] : []), ...(step === "asked" ? ['[data-card="conversation"]'] : []),
      ...start.projectCardsToKeep(params.get("card"), stage, step),
      ...(["proposed", "reviewed"].includes(step) ? ['[data-card="specification"]', ".a4-approvals"] : []),
      ...(voting ? ['[data-card="specification"]'] : []),
      ...(["direction_approved", "built"].includes(step) ? ['[data-card="build"]'] : [])].join(", ");
    const rest = sections.filter((section) => !section.contains(target) && !(keep && section.matches(keep)) && !(also && section.matches(also)));
    // The cards have small headings (h4). Under the panel of the new look (h2) they need one between them.
    if (dress && rest.length < sections.length) root.querySelector(":scope > .a4-cards")?.insertAdjacentHTML("afterbegin", '<h3 class="visually-hidden">The details of this part</h3>');
    if (rest.length === 0) return;
    const more = document.createElement("details");
    more.dataset.a4Open = "more";
    more.className = "card more-info a4-more";
    more.innerHTML = `<summary>Everything else in this stage (${rest.length} sections)</summary>
      <p class="muted">Nothing here is needed for the step above. It is all still recorded and readable.</p>`;
    root.append(more);
    more.append(...rest);
  }
  function renderPresenceChips() {
    const target = root.querySelector("#a4Presence");
    if (target) target.innerHTML = view.renderPresence(presence, presenceError);
  }

  /** Binds the gate the user reviewed; the open seq is readiness's `requestedSeq` for that gate (currentGates). */
  function decisionBinding() {
    const { open } = view.currentGates(state.gates, stage, state.readiness);
    const seq = open ? view.gateSeq(open, state.project.headSeq) : null;
    if (!open || seq === null) throw new Error("No open gate with its open sequence is shown. Refresh before deciding.");
    const pin = reviewedFor(open); // both digests checked there: a decision never goes out unbound
    return { gateId: pin.gateId, expectedGateSeq: seq, expectedRequestDigestSha256: pin.bindingDigest,
      expectedReadinessBindingDigest: pin.readinessBindingDigest, clientRequestId: uuid() };
  }

  function answerValue(field) {
    if (field.hasAttribute("data-lines")) return field.value.split("\n").map(item => item.trim()).filter(Boolean);
    if (!field.hasAttribute("data-json")) return field.value.trim();
    try { return JSON.parse(field.value); } catch { throw new Error(`The answer to ${field.name} is structured: edit it as JSON. Nothing was sent.`); }
  }

  function specAction(spec, base) {
    const changed = view.changedParts(spec, base.spec);
    return { label: "Propose this specification", path: stagePath("propose"), spec, base, clears: ["specification:spec"],
      got: () => { specBase = null; },
      // P1-57 takes no parent for a first revision (a null is refused).
      body: { spec: changed, ...(base.revisionNo > 0 ? { parentRevisionNo: base.revisionNo } : {}), expectedHeadSeq: base.headSeq, clientRequestId: uuid() } };
  }

  function parseSpec(text) {
    let spec;
    try { spec = JSON.parse(text); } catch { throw new Error("The specification is not valid JSON. Nothing was sent."); }
    if (!isObject(spec)) throw new Error("The specification must be a JSON object. Nothing was sent.");
    if (Object.hasOwn(spec, "answers")) throw new Error("Answers are recorded through Save answers. Nothing was sent.");
    return spec;
  }

  function proposeAction(scope) {
    const field = scope.querySelector('[name="spec"]');
    if (!field) throw new Error("No specification is shown on this card. Nothing was sent.");
    return specAction(parseSpec(field.value), specBase ?? specBaseNow());
  }

  /** Confirm binds the head of the statement this page shows, so a newer one makes Studio answer 409. */
  function reflectionBinding() {
    // A reload drops this page's statement; Studio's recorded understanding of the current answers is then confirmed at the
    // head shown (Studio refuses it if the project moved since, or if the understanding is not of the current answers).
    if (!reflection && state.understandingCurrent === true && state.project.stage === stage && state.project.step === "asked") return headBinding();
    if (!Number.isSafeInteger(reflection?.headSeq)) throw new Error("No reflection is shown yet. Run Understand first; nothing was sent.");
    return { expectedHeadSeq: reflection.headSeq, clientRequestId: uuid() };
  }

  /**
   * Each action: its POST path and body, the draft keys it consumed (`clears`, dropped on success) and `got(data)`, which
   * keeps what the response shows. Decisions bind the reviewed gate's open seq and both digests, never the head seq.
   */
  function actionFor(name, button) {
    const scope = button.closest("[data-card]") ?? button.closest("section") ?? root;
    const card = scope.dataset?.card ?? "page";
    const value = (field) => scope.querySelector(`[name="${field}"]`)?.value.trim() ?? "";
    // Understand, Explain, Build and Review send the text only when written: a stage with producers (Aspire) runs AMC's
    // step and records it as a note beside it; Studio refuses an empty one where no producer is registered (400 INPUT_INVALID).
    const note = (field) => (value(field) ? { content: value(field) } : {});
    // Studio refuses an empty reason on decisions, Hold, Resume and Acknowledge.
    const reason = () => {
      const text = root.querySelector('.a4-approvals [name="reason"]')?.value.trim() ?? "";
      if (!text) {
        if (dress) root.querySelector('.a4-approvals [name="reason"]')?.focus();
        throw new Error("Write a short reason first. Nothing was sent.");
      }
      return text;
    };
    const post = (label, path, body, clears = [], got = undefined) => ({ label, path, body, clears, got });
    const REASON = ["page:reason"];
    const repin = () => { reviewed = null; }; // the user's own gate request: the next load pins the gate it opened
    const decide = (verb, label, extra) => {
      const why = reason();
      const { gateId, ...binding } = decisionBinding();
      return post(label, projectPath(`/gates/${encodeURIComponent(gateId)}/${verb}`), { reason: why, ...extra(binding) }, REASON);
    };
    switch (name) {
      case "answers": {
        if (answerDrift()) throw new Error(`${view.ANSWER_CHANGED}. Nothing was sent.`);
        // Only the fields the user changed: an untouched carried answer is never re-sent as the user's own statement. A field
        // the user emptied clears its answer (sent as null, which Studio records as no answer).
        const edited = editedAnswers(scope);
        if (edited.length === 0) throw new Error("No answer was changed. Nothing was sent.");
        if (stage === "assemble" && value("path") === "native" && value("autonomy") === "act_with_approval") {
          const raw = value("tools") ? answerValue(scope.querySelector('[name="tools"]')) : null;
          if (!validToolAnswer(state.toolScope, raw)) throw new Error("Choose the tools this task needs or select Give advice only. Nothing was sent.");
          const dependency = missingToolMessage(raw);
          if (dependency) throw new Error(dependency + " Nothing was sent.");
        }
        return { ...post("Save answers", stagePath("answers"), { expectedHeadSeq: answerBase ?? state.project.headSeq, clientRequestId: uuid(),
          answers: edited.map((field) => ({ questionId: field.name, value: field.value.trim() ? answerValue(field) : null })) }, [], () => dropAnswerDrafts(card)), answers: true };
      }
      case "confirm-answer": {
        const answer = shownAnswers().find((row) => row.questionId === button.dataset.question);
        if (!answer) throw new Error("That answer is no longer shown. Nothing was sent.");
        return post("Confirm answer", stagePath("answers"), { ...headBinding(), answers: [{ questionId: answer.questionId, value: answer.value }] });
      }
      // Where a stage has no producer, Understand and Explain record the member's own text (P1-57's no-producer path).
      case "understand": {
        const sent = note("understanding");
        return post("Run Understand", stagePath("understand"), { ...sent, ...headBinding() }, [`${card}:understanding`],
          (data) => { reflection = { data, text: sent.content ?? "", headSeq: headSeqOf(data) }; });
      }
      case "confirm": return post("Confirm understanding", stagePath("confirm-understanding"), { confirmed: true, ...reflectionBinding(),
        ...(stage === "aspire" && make ? { checked: make.checkedAnswers(shownCtx) } : {}) });
      case "explain": {
        const level = value("level");
        const sent = note("explanation");
        return post("Explain", stagePath("explain"), { ...sent, level, ...headBinding() }, [`${card}:explanation`],
          (data) => { explanation = { level, text: sent.content ?? "", data, headSeq: headSeqOf(data) }; });
      }
      case "propose": return proposeAction(scope);
      case "build": return post("Build", stagePath("build"), { ...note("content"), ...headBinding() }, [`${card}:content`]);
      case "review": return post("Review", stagePath("review"), { ...note("content"), ...headBinding() }, [`${card}:content`]);
      case "request-direction": return post(view.requestApprovalLabel("direction"), stagePath("gates/direction/request"), headBinding(), [], repin);
      case "request-completion": return post(view.requestApprovalLabel("completion"), stagePath("gates/completion/request"), headBinding(), [], repin);
      case "approve": return decide("approve", "Approve", (binding) => binding);
      case "deny": return decide("deny", "Deny", (binding) => binding);
      // P1-57's request-changes body is { reason, expectedGateSeq, clientRequestId, findings } and takes neither digest;
      // the pinned review is still checked here (decisionBinding) before anything is sent.
      case "request-changes": return decide("request-changes", "Request changes",
        ({ expectedGateSeq, clientRequestId }) => ({ findings: [], expectedGateSeq, clientRequestId }));
      case "complete": {
        const { met } = view.currentGates(state.gates, stage, state.readiness);
        if (!met) throw new Error("No approved gate is shown for this stage. Refresh before completing it.");
        // Both Activate gates run an inline effect whose lease token is answered once (the release's staging lease, the
        // deployment approval's production lease; design §10.4); this generic action would drop it.
        if (stage === "activate") throw new Error(`${view.ACTIVATE_COMPLETE}. Nothing was sent.`);
        if (button.dataset.completionPin !== view.completionPin(state, met))
          throw new Error("The project changed. Review the updated choice before finishing. Nothing was sent.");
        const waiting = view.effectHold(met, state.readiness, state);
        if (waiting) throw new Error(waiting.note);
        // Rules that could not be switched on are tried again on their own part, so nobody is led away from there.
        return { ...post(view.completeLabel(met, stage, state.readiness), stagePath("complete"), { gateId: reviewedFor(met).gateId, ...headBinding() }), leads: Boolean(make) && stage !== "adapt" };
      }
      case "apply-change": {
        const change = reviewedChange(button);
        if (!change || change.projectId !== projectId || change.body.expectedHeadSeq !== state.project.headSeq)
          throw new Error("This project changed. Review the current version before trying again. Nothing was sent.");
        if (specBase || answerStarts.size) throw new Error("Save or discard the edits in this stage before changing stages. Nothing was sent.");
        return post(change.label, projectPath(change.path), { ...change.body, clientRequestId: uuid() }, [], () => {
          reviewed = null;
          tell("Change recorded. Follow the current stage to edit and review the new work. No deployment was started.");
        });
      }
      case "hold": return post("Hold", projectPath("/hold"), { reason: reason(), ...headBinding() }, REASON);
      case "resume": return post("Resume", projectPath("/resume"), { reason: reason(), ...headBinding() }, REASON);
      // The item was listed by the viewed stage's readiness, which offers Acknowledge only at the project's current stage;
      // sending that stage binds it, so a project that moved on since is refused (409 A4_STEP_ORDER), never acknowledged elsewhere.
      case "acknowledge": return post("Acknowledge", projectPath("/acknowledge"), { itemId: button.dataset.item, stage, reason: reason(), ...headBinding() }, REASON);
      // The attempt readiness named (owner only); the effect's own stage, which may not be the one viewed.
      case "retry-effect": return post("Retry effect", projectPath(`/stages/${encodeURIComponent(button.dataset.effectStage)}/effects/${
        encodeURIComponent(button.dataset.effect)}/retry`), { attemptId: button.dataset.attempt, ...headBinding() });
      case "add-member": {
        const row = button.closest("[data-principal]");
        // `projectRoles`: Studio refuses any body naming `roles` as an identity claim.
        // The add is a project transition: it supersedes an open gate, whose approvals then stop counting (docs/A4_FORGE.md).
        const { open, met } = view.currentGates(state.gates, stage, state.readiness);
        const live = open ?? met;
        return post("Add member", projectPath("/members"), { principalKey: row.dataset.principal,
          projectRoles: [row.querySelector('[name="role"]').value], ...headBinding() }, [`member:${row.dataset.principal}:role`],
          () => { if (live) tell(`Member added. The open ${live.gate} approval request was superseded by the add: request it again.`); });
      }
      case "invite-member": {
        const username = value("inviteUsername");
        if (!username) throw new Error("Write their user name first. Nothing was sent.");
        const box = scope.querySelector('[name="inviteAuditor"]'), auditor = box?.checked === true;
        if (box?.dataset.needed !== undefined && !auditor) throw new Error("This step needs somebody who may audit. Tick the box first. Nothing was sent.");
        // A first password stands in a box until the person closes it. Without the new look it stays in the notice until the page is left.
        const link = `${location.origin}${location.pathname}?project=${encodeURIComponent(projectId)}&stage=${encodeURIComponent(stage)}`;
        return post("Invite", projectPath("/members/invite"), { username, workspaceRoles: auditor ? ["APPROVER", "AUDITOR"] : ["APPROVER"], ...headBinding() }, [`${card}:inviteUsername`, `${card}:inviteAuditor`],
          (data) => {
            const boxed = Boolean(make?.showFirstPassword(data, link));
            invited.push(start.invitedText(data, boxed));
            tell(`${invited.join(" ")}${boxed ? "" : ` ${start.approverHowTo(link)}`}`);
          });
      }
      case "comment": {
        const body = value("comment");
        if (!body) throw new Error("Write a comment first.");
        if (new TextEncoder().encode(body).byteLength > view.COMMENT_MAX_BYTES) throw new Error("Comments are limited to 8 KiB. Nothing was sent.");
        // Card ids repeat across stages, so the thread key is stage-qualified, as presence is. Studio records the
        // revision and stage from the head.
        return post("Comment", projectPath("/comments"), { cardId: `${stage}:${card}`, body, clientRequestId: uuid() }, [`${card}:comment`]);
      }
      default: {
        // A stage lane's own action (registerStageAction): only this project's routes or a native task route, or a local
        // one (`local: true`, e.g. a read the card shows) that sends nothing here and re-renders once its `pending` settles.
        const custom = stageAction(stage, name)?.({ button, value, headBinding, uuid, projectPath, projectId, me,
          state: { project: state.project, readiness: state.readiness, inboxReviewId: params.get("review") } });
        if (!custom) throw new Error(`Unknown A4 action ${name}.`);
        if (custom.local === true) return custom;
        if (typeof custom.path !== "string" || !(custom.path.startsWith(`${projectPath("")}/`) || /^\/api\/v1\/native-tasks(?:\/|$)/.test(custom.path))) {
          throw new Error(`The ${name} action names a route outside this project. Nothing was sent.`);
        }
        return post(custom.label, custom.path, custom.body, custom.clears ?? [], typeof custom.got === "function" ? custom.got : undefined);
      }
    }
  }

  async function openConflict(action, error) {
    const head = one(await apiNativeRequest(projectPath("")), "project");
    // P1-57 takes a proposal only at step `explained` (409 A4_STEP_ORDER otherwise, before it compares the parent), so
    // once another member has proposed, the card offers Reload only. Nothing is re-sent unseen: a head that moved without
    // a new revision still shows the card, with Studio's code and the head it read, and the member applies on top.
    const proposable = head.stage === stage && head.step === "explained";
    const headRevision = head.revisionNo > 0 ? one(await apiNativeRequest(projectPath(`/revisions/${head.revisionNo}`)), "revision") : null;
    const headSpec = view.editableSpec(headRevision?.spec);
    conflict = { code: error.code, baseRevisionNo: action.base.revisionNo, baseSpec: action.base.spec, headRevisionNo: head.revisionNo, headSeq: head.headSeq, headSpec,
      headStage: head.stage, headStep: head.step, proposable, mineSpec: action.spec,
      theirs: view.jsonDiff(action.base.spec, headSpec), mine: view.jsonDiff(action.base.spec, action.spec) };
    await load();
  }

  async function run(action) {
    action.after = async (data) => {
      for (const key of action.clears ?? []) drafts.delete(key);
      action.got?.(data);
      await load();
      if (action.leads && state.project.stage !== stage) location.assign(`./a4Project?project=${encodeURIComponent(projectId)}`); // the next part begins
    };
    let data;
    // Build and Review run AMC's producers before Studio answers; the page says it is waiting, then reloads (action.after).
    tell("One moment. AMC is working on it.");
    try {
      data = await send(action);
    } catch (error) {
      if (error?.status === 409 && (error.code === "A4_STALE_HEAD" || error.code === "A4_STEP_ORDER") && action.spec) return openConflict(action, error);
      if (error?.status === 409) await load().catch(showError);
      // Another write moved the head while the member typed: never re-sent unseen (a new revision would supersede gates and
      // decisions they have not seen). Save binds the head shown now, once they press it again.
      if (error?.status === 409 && error.code === "A4_STALE_HEAD" && action.answers) {
        answerBase = state.project.headSeq;
        throw new Error(`The project moved since you began (r${state.project.revisionNo}, step ${state.project.step}). Nothing was saved; review it and press Save answers again.`);
      }
      throw error;
    }
    const refreshing = "It is recorded. One moment.";
    tell(refreshing);
    await action.after(data);
    if (notice?.textContent === refreshing) tell(""); // a `got` that told the user something keeps its message
  }

  async function act(name, button) {
    // Both the shortcut and its underlying step act on the saved revision. Never send an edit implicitly.
    if ((answerSteps.has(name) || name === "confirm-answer" || name === "apply-on-top") && hasAnswerEdits()) return warnAboutAnswerEdits();
    if (name === "show-gate") {
      const shown = shownReview();
      if (!pinnable(shown)) throw new Error(`${view.OTHER_REVISION}.`);
      reviewed = shown;
      return render();
    }
    if (name === "correct") {
      // A correction is new answers or a new statement, then Understand again (design §9.3); P1-57 confirms only.
      const card = button.closest("[data-card]")?.dataset.card ?? "page";
      if (reflection) drafts.set(`${card}:understanding`, reflection.text);
      reflection = null;
      render();
      root.querySelector('details[data-a4-open="change-answers"]')?.setAttribute("open", "");
      root.querySelector('[name="understanding"]')?.focus();
      return tell("Change your answers under Ask or your statement under Understand, then run Understand again. Nothing was sent.");
    }
    if (name === "use-example") return useExample();
    if (name === "discard-answers") {
      dropAnswerDrafts(button.closest("[data-card]")?.dataset.card ?? "page");
      return render();
    }
    if (name === "reload") {
      conflict = null; specBase = null; drafts.delete("specification:spec");
      return load();
    }
    if (name === "apply-on-top") {
      if (!conflict) return load();
      // The editor stays editable under the conflict card: merge what it holds now, not what it held when Studio refused.
      // The draft and the head are both diffed against the base the draft was written from (specBase, kept until it is
      // proposed or discarded), never a refused apply's base: that head's own edits would otherwise be reverted on top of
      // the next one. Paths both changed are listed first and written only once the member confirms that exact list.
      const draft = drafts.get("specification:spec");
      const draftSpec = draft === undefined ? conflict.mineSpec : parseSpec(draft);
      const from = specBase?.spec ?? conflict.baseSpec;
      const mine = view.jsonDiff(from, draftSpec);
      const clashes = view.clashingChanges(view.jsonDiff(from, conflict.headSpec), mine);
      const clashKey = JSON.stringify(clashes.map((row) => row.path));
      if (clashes.length > 0 && button.dataset.a4Confirm !== clashKey) {
        conflict = { ...conflict, clashes, clashKey };
        render();
        return tell("Your changes and the head's collide; the conflict card lists where. Nothing was sent.");
      }
      const merged = view.mergeOnTop(conflict.headSpec, mine, draftSpec, clashes);
      const base = { revisionNo: conflict.headRevisionNo, headSeq: conflict.headSeq, spec: conflict.headSpec };
      conflict = null;
      return run(specAction(merged, base));
    }
    if (name === "apply-change" && !await session.current()) return;
    const action = actionFor(name, button);
    if (action.local === true) {
      if (action.says) tell(action.says);
      await action.pending;
      return action.reload ? load().then(() => tell(action.done ?? "")) : render();
    }
    return run(action);
  }

  /**
   * The start panel's primary action: it moves to the page control it names and, for a step button, presses it, so the
   * step runs through the same handler, bindings and checks as the button itself. A disabled control says why instead.
   */
  function goTo(go) {
    const target = choiceTarget(root.querySelector(go.dataset.a4Go));
    if (!target) return tell("That control is not on this page yet. Reload the page.");
    // Let the detailed control handle the request, keeping the next step in view.
    if (go.hasAttribute("data-a4-press") && !target.disabled && (answerSteps.has(target.dataset.a4Action) || make && target.matches("button[data-a4-action]"))) {
      go.focus({ preventScroll: true });
      return target.click();
    }
    // Open every fold around the target, "Everything else" included, so the step never points at a hidden field (A4-08).
    openContainingDetails(target);
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    if (target.disabled) {
      target.focus();
      return tell(target.title || "That action is not available yet.");
    }
    target.focus({ preventScroll: true });
    if (go.hasAttribute("data-a4-press") && target.matches("button[data-a4-action]")) target.click();
    else if (target.matches("a[href]")) target.click(); // a link the step needs (the build session on Native Tasks) is followed
  }

  /** Fills each empty answer field that `values` has text for; returns how many it filled. */
  function fillEmptyAnswers(values) {
    let filled = 0;
    for (const field of root.querySelectorAll("form[data-a4-answers] textarea[name]")) {
      if (field.value.trim() || typeof values[field.name] !== "string" || !values[field.name]) continue;
      field.value = values[field.name];
      openContainingDetails(field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      filled += 1;
    }
    return filled;
  }

  /** Once per page load, on the project's own Aspire Ask step: the pack named in ?pack= suggests its answers. */
  async function startFromPack() {
    startPackId = packs.packIdOf(state.project?.industryPack?.id) ?? startPackId;
    if (!startPackId || packFilled !== null || stage !== "aspire" || state.project?.stage !== "aspire" || state.project?.step !== "asked") return;
    packFilled = 0;
    try {
      startPack = one(await apiGet(`/industry-packs/${encodeURIComponent(startPackId)}`), "pack");
    } catch {
      return tell("That Industry Pack could not be loaded, so nothing was filled in. The project itself is fine: answer the questions under Ask.");
    }
    render();
    packFilled = fillEmptyAnswers(packs.packAnswers(startPack));
    packFilledAt = state.project.revisionNo; // Save answers records a new revision; the panel then stops saying "not saved yet"
    render();
  }

  /** Fills each empty answer with this stage's example, marked "(sample)" where it is free text (a4Start.EXAMPLES). */
  function useExample() {
    const filled = fillEmptyAnswers(start.exampleFor(stage, stage === "aspire" && startPackId ? packs.PACK_FIELDS : []));
    tell(filled ? `Filled ${filled} empty answer(s) with sample text, marked (sample). Check them, change what you like, then press Save answers.`
      : "Every answer that has an example is already filled. Nothing was changed.");
  }

  function focusCard(card) {
    if (card === activeCard) return;
    activeCard = card;
    const url = new URL(location.href);
    url.searchParams.set("card", card);
    history.replaceState(null, "", url);
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (!stopped() && !document.hidden) timer = setTimeout(() => void poll(), ms);
  }

  async function poll() {
    if (stopped() || document.hidden || root.hidden) return;
    if (navigationPending()) return schedule(1500);
    try {
      const asked = { projectId, headSeq: state.project.headSeq, cursor };
      const update = view.validateA4Poll(await apiNativeRequest(projectPath(`/events?cursor=${asked.cursor}&card=${encodeURIComponent(presenceCard())}`)),
        asked, asked.cursor);
      cursor = Math.max(cursor, update.nextCursor);
      presence = update.presence;
      renderPresenceChips();
      if (update.head.headSeq > state.project.headSeq || update.events.length > 0 || await planVoteChanged(state, planReviewCurrent, root) || await secondVoteChanged(root) || await runMoved()) await load();
    } catch (error) {
      await refreshFailure(error);
    }
    schedule(buildRunning() ? 1000 : 4000);
  }

  async function heartbeat() {
    if (stopped() || root.hidden || document.hidden || navigationPending()) return;
    try {
      // The heartbeat's answer carries the presence too, so presence does not depend on the poll alone.
      const data = await apiNativeRequest(projectPath("/presence"), { method: "POST", body: { card: presenceCard() }, nativeCsrfToken: me?.nativeCsrfToken ?? undefined });
      presence = view.presenceRows(data?.presence);
      presenceError = "";
    } catch (error) {
      if (isA4StorageHold(error)) return refreshFailure(error);
      presenceError = errorText(error);
    }
    renderPresenceChips();
  }

  root.addEventListener("a4-do", (event) => void guarded(() => saveAndUnderstand(event.detail.answers)).catch(refreshFailure));
  root.addEventListener("click", (event) => {
    const chain = event.target.closest?.("[data-a4-chain]");
    if (chain) return void guarded(() => runChain(chain.dataset.a4Chain.split(" "))).catch(refreshFailure);
    const go = event.target.closest?.("[data-a4-go]");
    if (go) return goTo(go);
    if (event.target.closest?.("[data-a4-copy-link]")) {
      const status = root.querySelector("[data-a4-copy-status]");
      const say = (text) => { if (status) status.textContent = text; };
      void navigator.clipboard?.writeText(location.href).then(() => say("Copied. Send it to the person who approves."),
        () => say(`Copy unavailable. The link is ${location.href}`)) ?? say(`Copy unavailable. The link is ${location.href}`);
      return;
    }
    const button = event.target.closest?.("[data-a4-action],[data-a4-copy]");
    if (!button || button.disabled) return;
    if (button.dataset.a4Copy) { void navigator.clipboard?.writeText(button.dataset.a4Copy).catch(showError); return; }
    const card = button.closest("[data-card]")?.dataset.card;
    if (card) focusCard(card);
    void guarded(() => act(button.dataset.a4Action, button)).catch(refreshFailure);
  });
  root.addEventListener("focusin", (event) => {
    const card = event.target.closest?.("[data-card]")?.dataset.card;
    if (card) focusCard(card);
  });
  root.addEventListener("input", (event) => {
    const key = draftKey(event.target);
    if (!key) return;
    if (event.target.closest("form[data-a4-answers]")) {
      // Undo releases only this field's draft. Keep other edits bound to their original head.
      if (!changedAnswer(event.target) && !answerDrift()) {
        answerStarts.delete(event.target.name);
        drafts.delete(key);
        if (answerStarts.size === 0) answerBase = null;
        syncAnswerButtons();
        return;
      }
      answerBase ??= state.project.headSeq;
      if (!answerStarts.has(event.target.name)) answerStarts.set(event.target.name, view.answerText(shownAnswers(), event.target.name));
      syncAnswerButtons();
    }
    drafts.set(key, event.target.name === "inviteAuditor" ? event.target.checked : event.target.value);
    // The first specification edit holds deciding at once (the card now shows a draft, not the bound revision); the
    // re-render keeps the draft, the focus and the caret.
    if (key === "specification:spec" && !specBase) {
      specBase = specBaseNow();
      render();
    }
  });
  return (async () => {
    await load();
    if (stopped()) return;
    schedule(0);
    void heartbeat();
    heartbeatTimer = setInterval(() => void heartbeat(), 10_000);
  })();
}

async function main() {
  if (page === "home") return showHomeEntry();
  // A loading skeleton until the first render (motion.css animates [aria-busy]); every render replaces it.
  root.setAttribute("aria-busy", "true");
  root.innerHTML = '<section class="card skeleton" aria-label="Loading"><p class="muted">Loading…</p></section>';
  setMe(await whoami().catch(() => null));
  if (!me) {
    root.removeAttribute("aria-busy");
    const next = `${page}${location.search}`;
    root.innerHTML = `<section class="card a4-start"><h2>Sign in to build an agent</h2><p>Agent projects belong to a workspace, so sign in first.
      You come back to this page afterwards.</p><p><a class="button" href="./login?next=${encodeURIComponent(next)}">Sign in</a></p></section>`;
    return;
  }
  // The demo session is refused every A4 route (DEMO_REFUSED): say why and how to start a workspace of your own instead.
  if (me.userId === "local-demo") {
    if (me.a4Preview !== true) {
      root.innerHTML = start.previewOffHtml();
      return;
    }
    finder(me);
    root.innerHTML = start.demoHtml();
    const { mountPractice } = await import("./a4Practice.js");
    return mountPractice(root.querySelector("#a4Practice"), params.get("pack"));
  }
  const session = watchA4Session();
  const options = await previewOptions();
  if (!await session.current()) return;
  if (!options) {
    root.innerHTML = start.previewOffHtml();
    return;
  }
  document.getElementById("a4NavLink")?.removeAttribute("hidden");
  finder(me, options);
  // The strip prints claimLabel verbatim. A bare envelope (a readiness item's `claim`) carries no server label, so it
  // stays off the strip rather than being shown with a result word the page would have to supply.
  const strip = installClaimStrip(page);
  // The page and its next step come first; the claims strip follows them.
  root.after(document.getElementById("claimStrip") ?? document.createComment(""));
  onClaims((claims, path) => {
    // A score POST can finish during this load. Only the verified assessment read owns that label.
    if (!path.startsWith("/api/v1/score/")) claimSink?.push(...claims.filter((claim) => typeof claim?.claimLabel === "string"));
  });
  // The project can refresh in the background while the user is reading a score.
  // Keep each set of labels only for as long as its corresponding result is on screen.
  let projectClaims = [], assessmentClaims = [];
  setShowClaims((claims, source) => {
    if (source === "assessment") assessmentClaims = claims;
    else projectClaims = claims;
    strip?.replace([...projectClaims, ...assessmentClaims]);
  });
  if (page === "a4" && !params.has("project") && await showApprovalSetup(options)) return;
  if (page === "a4") {
    const trial = params.has("try") && canCreate(me, options) && me.roles.includes("OWNER");
    watchStorage(() => trial ? new URLSearchParams(location.search).get("project") : null, (error, details) => {
      session.onDiscard?.();
      return showStorageHold(error, details);
    });
    if (!trial) return renderListPage(options);
    const { mountTrial } = await import("./a4Trial.js");
    return mountTrial(session);
  }
  if (!projectIdFromUrl) {
    root.innerHTML = `<section class="card"><p>Choose one of <a href="./fleet">your agents</a>.</p></section>`;
    return;
  }
  return mountProject(projectIdFromUrl, options, session, await import("./make/plan.js"));
}

function watchStorage(currentProject, handle) {
  onProjectRequestFailure((path, error, refusedId) => {
    if (!editorActive() || !isA4StorageHold(error)) return;
    const id = currentProject();
    if (id) {
      const project = API + "/projects/" + encodeURIComponent(id);
      if (path !== project && !path.startsWith(project + "/") && !path.startsWith(project + "?")) return;
    } else if (path !== API + "/projects") return;
    void handle(error, { projectId: id, refusedId }).catch(pageLoadError);
  });
}

async function showStorageHold(error, { stage = params.get("stage"), projectId = projectIdFromUrl, refusedId, target = root } = {}) {
  if (!editorActive()) return;
  const unconfirmed = retireEditor(refusedId);
  showClaims([], "assessment");
  showClaims([]);
  if (notice) notice.hidden = true;
  target.setAttribute("aria-busy", "true");
  target.innerHTML = '<section class="card skeleton" aria-label="Loading storage hold details"><p class="muted">Loading storage hold details…</p></section>';
  try {
    if (!projectId) {
      target.innerHTML = '<section class="card" role="alert"><h2 id="a4StorageHold">Storage hold</h2>' +
        '<p>Studio paused new projects. Ask a workspace owner to check the storage rules before you try again.</p></section>';
      return;
    }
    const details = await readA4StorageHold(apiNativeRequest, projectId, stage, error);
    if (target.isConnected) target.innerHTML = details;
  } catch {
    if (target.isConnected) target.innerHTML = '<section class="card" role="alert"><h2 id="a4StorageHold">Storage hold</h2>' +
      '<p>Studio could not load the storage details. Ask a workspace owner to check the storage rules before you try again.</p></section>';
  } finally {
    if (unconfirmed && target.isConnected) {
      const warning = document.createElement("p");
      warning.setAttribute("role", "alert");
      warning.textContent = "Studio did not confirm your last change. When access returns, check the project before submitting it again.";
      target.prepend(warning);
    }
    target.removeAttribute("aria-busy");
  }
}

// The first render (or a failure) ends the loading state; a failed load says so and offers Retry (brief item 7).
function pageLoadError(error) {
  if (notice) notice.hidden = false;
  if (root && root.querySelector(".skeleton")) {
    const { sentence, next, code } = start.explainError(error);
    // Nothing on this page can help here, and trying again would say the same.
    if (["A4_NOT_A_MEMBER", "A4_PROJECT_NOT_FOUND"].includes(code)) {
      root.innerHTML = `<section class="m-empty" data-lamp><header class="m-lead"><h1>${view.esc(sentence)}</h1><p>${view.esc(next)}</p></header>
        <div class="actions"><a class="btn go" href="./fleet">See the agents</a></div></section>`;
      return;
    }
    root.innerHTML = `<section class="card"><h3>This page did not load</h3><p>${start.errorHtml(error)}</p>
      <p><button type="button" data-a4-reload>Retry</button></p></section>`;
    root.querySelector("[data-a4-reload]")?.addEventListener("click", () => location.reload());
    return; // the card says it, once
  }
  showError(error);
}

main().catch((error) => {
  if (page === "a4Project" && projectIdFromUrl && isA4StorageHold(error)) return showStorageHold(error);
  if (page === "a4" && isA4StorageHold(error)) return import("./a4CatalogRefresh.js").then(m => m.showCatalogReview()).catch(() => { throw error; });
  throw error;
}).catch(pageLoadError).finally(() => root?.removeAttribute("aria-busy"));
