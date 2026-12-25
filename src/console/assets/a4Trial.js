import { apiNativeRequest as request } from "./api.js";
import { API, editorActive, me, params, requireConfirmedDraft, requireEditor, root, saveStep, uuid } from "./a4Send.js";
import { connectPackKeys } from "./industrySearch.js";
import { mountSources } from "./a4Sources.js";
import { assessmentNote, mountDrafts, originalExample, readOwnerAssessment, recentRunsHtml, repeatForm, savedSetup, shortcutCard, shortcutNote } from "./a4Repeat.js";
import { mountExistingAgent } from "./a4ExistingAgent.js";
import { mountChatGPT } from "./a4ChatGPT.js";
import { readReplyRules, replySuggestion, textRuleNames } from "./a4TrialChecks.js";
import { changedExample, startingInput, exampleChoice, editDraftChecks, readDraftChecks, updateDraftChecks, pairMessage, pairResult, reviewPair, saveFile, savePair, saveReplyText } from "./a4Drafts.js";
import { evidenceDownload, trialDownloads } from "./a4TrialFiles.js";
import { stationReview, stationResult } from "./a4Station.js";
import * as view from "./a4TrialView.js";
import { mountDraftReview } from "./a4DraftReview.js";
import { retainCase, retestRules, retestIntro, verifiedTask } from "./a4Retest.js";
import { recordedInbox } from "./a4InboxRetest.js";
import { askWhy } from "./make/askWhy.js";
import { activeDraft, activeProject, historyOnly } from "./a4Who.js";

const native = "/api/v1/native-tasks";
async function apiNativeRequest(path, options) {
  await requireEditor();
  const result = await request(path, options);
  await requireEditor();
  return result;
}
const post = (path, body) => apiNativeRequest(path, { method: "POST", nativeCsrfToken: me.nativeCsrfToken, body });
const split = value => value.split("\n").map(item => item.trim()).filter(Boolean);
const join = value => Array.isArray(value) ? value.join("\n") : String(value ?? "");
const el = id => document.getElementById(id);
const draftOf = form => Object.fromEntries([...new FormData(form)].map(([key, value]) => [key.toLowerCase(), value.trim()]));

function answersFor(pack, draft, saved, prior) {
  const values = { agent: draft.name + ": " + draft.job, problem: draft.job, goals: [draft.job], audience: split(draft.audience),
    constraints: split(draft.style), forbiddenActions: split(draft.never), successMetrics: split(draft.check),
    markets: split(draft.market), stations: saved.stations || [pack.id ? pack.stationId : "technology"],
    riskTier: saved.riskTier || pack.riskTier, governance: saved.governance || pack.governance, expertise: saved.expertise || "novice" };
  if (!Object.keys(saved).length) return Object.entries(values).map(([questionId, value]) => ({ questionId, value }));
  // Never silently replace the full builder’s other answers, even with derived defaults.
  const changes = [];
  const fields = { job: "goals", audience: "audience", style: "constraints", never: "forbiddenActions", check: "successMetrics", market: "markets" };
  for (const [field, questionId] of Object.entries(fields)) {
    if (prior[field] === draft[field]) continue;
    changes.push({ questionId, value: values[questionId] });
    if (field === "job" && saved.problem === prior.job && saved.agent === prior.name + ": " + prior.job) {
      for (const key of ["agent", "problem"]) changes.push({ questionId: key, value: values[key] });
    }
  }
  return changes;
}

export async function mountTrial(session) {
  const catalog = await apiNativeRequest(API + "/starters");
  if (!await session.current()) return;
  const starters = [view.general, ...catalog.starters];
  let pack = starters.find(item => item.id === params.get("pack")) ?? view.general;
  let draft = view.draftFor(pack), saved = {}, project, config, previous = [], review, task;
  let pastedChecks, suggestedFor, pairInput, pairResultData, pairReceipt, exercise;
  let selection = { provider: catalog.onDevice ? "ondevice" : "stub", example: pack.example };
  let step = 0, busy = false, pollGeneration = 0;
  let tuning, candidate;
  session.onDiscard = () => { ++pollGeneration; tuning = candidate = undefined; };
  // Clear sensitive inputs even if the browser preserves this page in its back-forward cache.
  window.addEventListener("pagehide", () => {
    for (const id of ["trialKey", "trialPaste"]) if (el(id)) el(id).value = "";
    const manual = el("trialManual");
    if (manual) manual.replaceChildren(Object.assign(document.createElement("a"), {
      href: location.href, textContent: "Pasted reply cleared. Return to your draft."
    }));
  });
  const query = () => "?agentId=" + encodeURIComponent(project.agentId);
  const path = () => API + "/projects/" + encodeURIComponent(project.projectId);
  const taskPath = (id, action = "") => native + "/" + encodeURIComponent(id) + action + query();
  const updateAddress = id => {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ try: "1", project: project.projectId, ...(id ? { task: id } : {}) });
    history.replaceState(null, "", url);
  };
  const retryReport = new WeakMap();
  const { displayedReplies, prepareRuleFile, prepareReplyFile } = trialDownloads(() => busy);
  function draw(next, html, focus = true) {
    if (!editorActive()) return;
    // A failed navigation leaves the current form and its selected checks usable.
    if (next !== 3) pastedChecks = undefined;
    step = next;
    root.innerHTML = html;
    if (tuning && next === 1) el("trialBrief")?.insertAdjacentHTML("beforebegin", retestIntro(tuning.before, tuning.checks));
    mountSources(el("trialSources"), pack, catalog.guidance, saveFile,
      () => apiNativeRequest("/api/v1/compliance/regulatory/changes"),
      () => post("/api/v1/compliance/regulatory/check", {}));
    if (step === 0) {
      connectPackKeys(el("trialSearch"), el("trialMatches"));
      mountExistingAgent(root.querySelector("#existingAgent"), post);
      if (el("trialDrafts")) mountDrafts(el("trialDrafts"), "LOCAL_USER:" + me.userId, () => apiNativeRequest(API + "/projects"));
    }
    if (focus) {
      el("tryHeading").focus({ preventScroll: true });
      root.scrollIntoView({ block: "start" });
    }
  }
  function fail(error) {
    if (!editorActive()) return;
    const alert = el("trialAlert");
    if (!alert) throw error;
    alert.hidden = false;
    alert.textContent = error?.message || "Studio could not confirm this step. Reopen the saved project to check before trying again.";
    alert.tabIndex = -1;
    alert.focus();
  }
  async function perform(operation) {
    if (busy || !editorActive()) return;
    busy = true;
    root.setAttribute("aria-busy", "true");
    const controls = [...root.querySelectorAll("form button, [data-trial], [data-trial-station]")].filter(node => !node.disabled);
    controls.forEach(node => { node.disabled = true; });
    try { await operation(); } catch (error) { fail(error); }
    finally {
      controls.forEach(node => { node.disabled = false; });
      busy = false;
      root.removeAttribute("aria-busy");
    }
  }
  let proposedJob = "";
  function choose(item, focus, wording = "") {
    pack = item;
    proposedJob = wording;
    draft = view.draftFor(pack);
    selection.example = pack.example;
    pairInput = exercise = undefined;
    draw(0, view.choose(starters, pack, proposedJob), false);
    if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
  }
  async function connect(mode = "edit") {
    requireConfirmedDraft();
    ++pollGeneration;
    updateAddress();
    const [setup, runs] = await Promise.all([apiNativeRequest(native + "/options" + query()), apiNativeRequest(native + query())]);
    const builtIn = catalog.onDevice ? [{ id: "ondevice", local: true, model: catalog.onDevice }] : [];
    const codex = catalog.codex ? [{ id: "codex", model: catalog.codex }] : [];
    config = { ...setup, draftZip: catalog.draftZip === true,
      providers: [...setup.providers, ...builtIn, ...codex, { id: "chatgpt" }, { id: "handoff" }] };
    previous = runs.tasks.filter(item => item.trial?.projectId === project.projectId);
    if (setup.executionBlocked) throw new Error("This workspace is read-only. Resolve its trust or signing check in Workspace settings first.");
    if (tuning && !config.providers.some(p => p.id === selection.provider)) {
      selection = { provider: "stub", example: selection.example, checks: selection.checks };
    }
    let unavailable = false;
    if (project.approvedExample) {
      if (catalog.onDevice !== project.approvedExample.model) throw new Error("This Mac no longer has the model named in the plan.");
      config.providers = builtIn;
      draw(2, view.connect(project, config, selection, draft, previous, { pack, selected: suggestedFor === selection }));
      updateSuggestion();
      return;
    }
    if (mode !== "edit") {
      const notes = await apiNativeRequest(path() + "/comments?card=" + shortcutCard);
      const current = savedSetup(project, previous, config.providers, notes);
      if (current && !current.unavailable) {
        const example = mode === "return" && current.repeatOf === selection.repeatOf ? selection.example : "";
        const { fromStarter, ...request } = current;
        selection = { ...request, example };
        suggestedFor = fromStarter ? selection : undefined;
        const plan = current.provider === "chatgpt" ? view.connectionOptions({ id: "chatgpt" }) : "";
        draw(2, view.frame(2, "Run your saved task", repeatForm(project, draft, current, example, plan), project));
        if (plan) mountChatGPT(post, current.model, { savedTask: true });
        return;
      }
      unavailable = !!current || mode === "return";
    }
    if (selection.repeatOf) {
      // The shortcut's pack rules belong to its saved example. Let the owner
      // choose a fresh set on the edit form and keep any custom length limit.
      if (suggestedFor === selection) {
        const limit = selection.checks?.maxCharacters;
        selection.checks = limit ? { maxCharacters: limit } : undefined;
        suggestedFor = undefined;
      }
      delete selection.repeatOf;
      selection.example = el("repeatTask") ? el("trialExample").value : startingInput(pack, draft);
    }
    draw(2, view.connect(project, config, selection, draft, previous, { pack, selected: suggestedFor === selection,
      choice: exampleChoice(pack, draft, selection.example) }, pairInput));
    if (unavailable) {
      fail(new Error("The saved task has changed or is unavailable. Choose a new setup or remove the shortcut. Earlier notes and records stay in the project."));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary";
      remove.dataset.trial = "remove-setup";
      remove.textContent = "Remove shortcut";
      el("trialAlert").after(remove);
    }
    practiceFields();
    if (tuning && selection.provider === "stub")
      el("trialStatus").textContent = "A sample cannot be compared with the earlier model. Choose a model to retest.";
    if (selection.provider === "chatgpt") mountChatGPT(post, selection.model);
  }
  // A historical run can be checked again after a restart. Never enter the
  // ordinary follow() flow, which also offers editing and new model requests.
  const catalogStatus = () => !pack ? "missing" : pack.id && pack.digest !== project.industryPack?.digest ? "changed" : "current";
  async function pastRuns(verify = false) {
    const old = params.get("task");
    const runs = await apiNativeRequest(native + query() + "&includeArchived=true");
    const read = () => apiNativeRequest(taskPath(old) + "&cursor=0");
    let poll = old && /^[0-9a-f]{64}$/.test(old) ? await read() : null;
    const mismatch = () => new Error("The requested task did not match this record.");
    if (poll && poll.task?.taskId !== old) throw mismatch();
    let report;
    if (verify) {
      const matches = () => view.checkablePastRun(project, poll) && poll.task.taskId === task.taskId &&
        poll.task.sessionId === task.sessionId && poll.task.trial.reviewDigest === task.trial.reviewDigest;
      if (!matches()) throw mismatch();
      if (!await session.current()) return;
      await post(taskPath(old, "/verify"), { expectedRevision: poll.task.revision });
      poll = await read();
      if (!matches()) throw mismatch();
      if (task.trial.checksDigest && verifiedTask(poll.task))
        report = await post(path() + "/trial/manifest", { taskId: old, sessionId: task.sessionId }).catch(() => null);
    }
    if (!await session.current()) return;
    task = poll?.task;
    function show(record, focus) {
      draw(4, view.pastPack(project, runs.tasks, poll, catalogStatus(), record), focus);
      const button = el("trialReplyFile"), panel = el("trialEvidence");
      if (button) displayedReplies.set(button, view.replyText(poll.events));
      if (panel && task.trial.checksDigest && !record?.replyCheck) retryReport.set(panel, signed => show(signed, false));
    }
    show(report, true);
    if (verify) el("trialStatus").textContent = !el("trialEvidence") ? "AMC could not verify this saved record. Open the full task record for details."
      : task.trial.checksDigest && !el("replyChecks") ? "The record verified. Its signed text checks are unavailable."
      : "The saved record verified. Check the reply for accuracy.";
  }
  async function loadDraft(id, fromLink = false) {
    project = await apiNativeRequest(API + "/projects/" + encodeURIComponent(id));
    if (project.projectId !== id || !activeProject(project) ||
        !me.userId || project.createdByKey !== "LOCAL_USER:" + me.userId) {
      throw new Error("Open your own active Aspire draft or a project approved for a local example. Check the plan in Agent projects.");
    }
    pack = starters.find(item => item.id === (project.industryPack?.id ?? ""));
    if (historyOnly(project)) {
      if (!fromLink) throw new Error("This project no longer accepts draft runs. Open it to review previous tests.");
      await pastRuns();
      return false;
    }
    if (catalogStatus() !== "current") {
      if (!fromLink || !project.industryPack) throw new Error("This pack changed. Open the project to see earlier records.");
      // Only the initial link can enter this read-only branch. Never connect a
      // model, renew approvals or reconstruct rules from the replacement pack.
      await pastRuns();
      return false;
    }
    draft = { ...view.draftFor(pack), name: project.name };
    if (project.revisionNo) {
      // Reopen moves the stage, but the head revision can still be from Assemble or Adapt.
      const revisionNo = project.approvedExample?.aspireRevision ?? project.aspireRevisionNo ?? project.revisionNo;
      const revision = await apiNativeRequest(path() + "/revisions/" + revisionNo + "/resolved");
      if (revision.projectId !== id || revision.stage !== "aspire" || revision.revisionNo !== revisionNo || revisionNo > project.revisionNo)
        throw new Error("AMC could not confirm the Aspire answers for this version. Reopen the project before editing.");
      saved = Object.fromEntries((revision.spec?.answers || []).map(item => [item.questionId, item.value]));
      draft = { ...draft, job: join(saved.goals) || draft.job, audience: join(saved.audience), style: join(saved.constraints),
        check: join(saved.successMetrics), never: join(saved.forbiddenActions), market: join(saved.markets) };
    }
  }
  async function save(form) {
    const next = draftOf(form);
    if (Object.entries(next).some(([name, value]) => name !== "market" && !value)) throw new Error("Fill in the job and limits before saving.");
    el("trialStatus").textContent = "Saving your draft…";
    if (!project) {
      const created = await saveStep(API + "/projects", { name: next.name, expertise: "novice", ...(pack.id ? { packId: pack.id, packDigest: pack.digest } : {}) });
      project = { projectId: created.projectId, name: next.name, agentId: created.agentId, headSeq: created.seq };
      updateAddress();
      el("trialName").readOnly = true;
    }
    const answers = answersFor(pack, next, saved, draft);
    if (!answers.length) return connect();
    const result = await saveStep(path() + "/stages/aspire/answers", { answers, expectedHeadSeq: project.headSeq });
    project.headSeq = result.seq;
    draft = next;
    saved = { ...saved, ...Object.fromEntries(answers.map(item => [item.questionId, item.value])) };
    project = await apiNativeRequest(path());
    await connect();
  }
  function offerAlternative() {
    const second = el("trialSecond");
    if (!second || el("trialPair").disabled || second.value) return;
    return changedExample(pack, draft, el("trialExample").value);
  }
  function singleChoice() {
    const fields = el("checkFields");
    if (!fields || fields.disabled || textRuleNames.some(name => fields.elements.namedItem(name)?.value.trim())) return;
    return exampleChoice(pack, draft, el("trialExample").value);
  }
  function updateSuggestion() {
    const fill = el("trialAlternative");
    if (fill) fill.hidden = !offerAlternative();
    updateDraftChecks(el("trialConnect"), pack, draft);
    const choice = singleChoice(), swap = el("trialSwap");
    if (swap) {
      swap.hidden = !choice?.next;
      swap.textContent = choice?.changed ? "Use original facts" : "Use changed facts";
    }
    const panel = el("trialSuggestion");
    if (!panel) return;
    // The two inputs may look for the same phrase but use different rules. Never carry consent across inputs.
    if (choice && el("trialSuggested").dataset.changed !== String(choice.changed))
      panel.innerHTML = replySuggestion(choice);
    const option = el("trialSuggested");
    panel.hidden = option.disabled = !choice;
    if (!choice) option.checked = false;
    return choice;
  }
  function practiceFields() {
    const provider = config.providers.find(p => p.id === el("trialProvider").value);
    const allowed = !["stub", "handoff"].includes(provider.id);
    const pairsAllowed = provider.id === "stub" || provider.local === true || provider.id === "codex";
    const modes = el("trialMode");
    const stationAllowed = !!pack.id && (provider.id === "codex" || (provider.local === true && provider.id !== "stub"));
    for (const [mode, visible] of [["pair", pairsAllowed], ["practice", allowed], ["station", stationAllowed]]) {
      const option = modes.querySelector(`option[value="${mode}"]`);
      option.disabled = option.hidden = !visible;
      if (!visible && modes.value === mode) modes.value = "example";
    }
    const practice = allowed && modes.value === "practice", pair = pairsAllowed && modes.value === "pair";
    const station = stationAllowed && modes.value === "station";
    el("trialBoundary").innerHTML = view.connectionBoundary(provider, modes.value);
    el("trialStationNote").hidden = !station;
    el("trialModeField").hidden = modes.disabled = !allowed && !pairsAllowed;
    el("trialPair").hidden = el("trialPair").disabled = !pair;
    el("trialConnect").querySelector("button[type=submit]").textContent = pair ? "Review both drafts" : station ? "Review the exercise" : view.reviewLabel(provider);
    el("trialExampleField").hidden = practice || station;
    el("trialExample").disabled = practice || station;
    el("trialPracticeNote").hidden = !practice;
    el("replyRules").hidden = practice || pair || station;
    el("checkFields").disabled = el("replyRules").hidden;
    updateSuggestion();
  }
  async function preview(form) {
    const choice = updateSuggestion();
    const fields = new FormData(form);
    if (form.id === "repeatTask") {
      if (selection.provider === "chatgpt" && fields.get("Model") !== selection.model)
        throw new Error("Reconnect ChatGPT and select the saved model, or choose Change setup.");
      const example = el("trialExample").value.trim();
      if (!example) throw new Error("Write a fictional example first.");
      const usesStarter = suggestedFor === selection;
      if (usesStarter && !fields.has("confirmPhrase")) throw new Error("Confirm the wording check or choose Change setup.");
      selection = { ...selection, example };
      suggestedFor = usesStarter ? selection : undefined;
      return prepareExample();
    }
    const provider = config.providers.find(p => p.id === fields.get("provider"));
    if (!provider || (project.approvedExample && (provider.id !== "ondevice" || fields.has("mode")))) throw new Error("Review this plan and its built-in model again.");
    pairInput = pairResultData = pairReceipt = undefined;
    if (provider.id === "chatgpt" && !fields.get("Model")) throw new Error("Connect ChatGPT and choose a model first.");
    const practice = fields.get("mode") === "practice";
    const example = el("trialExample").value.trim();
    if (fields.get("mode") === "station") {
      const codex = provider.id === "codex";
      selection = { provider: provider.id, model: codex || provider.id === "ondevice" ? provider.model : fields.get("Model").trim(),
        connection: codex ? "codex" : "local", example, station: true };
      return prepareStation(1);
    }
    if (!practice && !example) throw new Error("Write a fictional example first.");
    // Reuse Studio's validation without an executable request. Only copy the user's brief, never a workspace system prompt.
    if (provider.id === "handoff") {
      const rules = readReplyRules(fields, choice?.checks);
      selection = { provider: provider.id, example };
      let local;
      if (rules) {
        const { replyRules, matchReplyRules } = await import("./a4LocalChecks.js");
        const parsed = replyRules.safeParse(rules);
        if (!parsed.success) throw new Error("Check the wording and length of your text rules.");
        local = { rules: parsed.data, match: matchReplyRules };
      }
      const data = await post(path() + "/trial/review", { provider: "stub", connection: "sample", example,
        clientRequestId: uuid(), expectedHeadSeq: project.headSeq });
      review = null;
      pastedChecks = local;
      draw(3, view.handoff(project, data.prompt, pastedChecks?.rules));
      return;
    }
    selection = { provider: provider.id, ...(provider.id === "stub" ? {} : { model: ["ondevice", "codex"].includes(provider.id) ? provider.model : fields.get("Model").trim() }),
      connection: provider.id === "stub" ? "sample" : provider.id === "codex" ? "codex" : provider.local ? "local" : fields.get("connection"), example, practice,
      checks: practice ? undefined : readReplyRules(fields, choice?.checks) };
    if (fields.get("mode") === "pair") {
      const second = fields.get("second")?.trim();
      if (!second) throw new Error("Write a second fictional input first.");
      pairInput = { example: second, combine: fields.has("combine"), ...readDraftChecks(fields, pack, draft) };
      const { provider, model, connection } = selection;
      const request = { provider, model, connection, clientRequestId: uuid(), expectedHeadSeq: project.headSeq,
        level: pairInput.combine ? "review-merge" : "separate",
        drafts: [{ file: "draft-one.txt", example, checks: pairInput.checks[0] },
          { file: "draft-two.txt", example: second, checks: pairInput.checks[1] }] };
      const data = await post(path() + "/trial/drafts/review", request);
      review = { request, digest: data.reviewDigest };
      return draw(3, view.frame(3, "Review two requests", reviewPair(data, request.drafts), project));
    }
    suggestedFor = fields.has("suggestedPhrase") ? selection : undefined;
    return prepareExample();
  }
  async function prepareStation(variant) {
    const request = { provider: selection.provider, model: selection.model, clientRequestId: uuid(), expectedHeadSeq: project.headSeq, variant };
    const data = await post(path() + "/trial/station/review", request);
    exercise = { request: { ...request, reviewDigest: data.reviewDigest, confirmed: true }, review: data };
    draw(3, view.frame(3, "Check a change in permission", stationReview(data), project));
  }
  async function stationAction(action) {
    if (action === "station-proof" && exercise.result) {
      const name = "AMC-" + exercise.result.station + "-" + exercise.result.variant + ".json";
      saveFile(JSON.stringify(exercise.result.proof) + "\n", name, "application/json");
      el("trialCode").closest("details").open = true;
      el("trialCode").focus();
      return;
    }
    if (action === "station-next") return prepareStation(exercise.request.variant % 256 + 1);
    if (action !== "station-run" || exercise.result) return;
    draw(4, view.frame(4, "Checking both rounds", '<p role="status">Keep this page open while AMC records the replies and checks the lists.</p>', project));
    try {
      exercise.result = await post(path() + "/trial/station/run", exercise.request);
      selection.station = false;
      draw(4, view.frame(4, "Check the decisions", stationResult(exercise.result, exercise.review), project));
    } catch (error) {
      draw(4, view.frame(4, "No result to show", '<p>Check your model connection and recorder. No result can be confirmed here.</p><button type="button" data-trial="again">Return to my job</button>', project));
      throw error;
    }
  }
  async function draftAction(action) {
    const request = { ...review.request, reviewDigest: review.digest, confirmed: true };
    const endpoint = path() + "/trial/drafts/";
    const render = () => draw(4, view.frame(4, "Check both drafts", pairResult(pairResultData, request, pairReceipt, pack, draft), project));
    const status = data => draw(4, view.frame(4, data.state === "working" ? "Preparing both drafts" : "Drafts stopped", pairMessage(data), project));
    if (action === "pair-save") return savePair(pairReceipt);
    if (action === "pair-text-0" || action === "pair-text-1") {
      const i = Number(action.at(-1));
      const { text, replySha256 } = pairResultData.children[i];
      return saveReplyText(text, replySha256, "AMC-draft-" + (i + 1) + ".txt");
    }
    if (action.startsWith("pair-proof-") || action.startsWith("pair-private-")) {
      const i = Number(action.at(-1));
      const child = pairResultData.children[i], panel = el("pairProof" + i);
      const { taskId, sessionId } = child;
      const record = await post(path() + "/trial/manifest", { taskId, sessionId });
      const checks = request.drafts[i].checks ?? undefined;
      const file = await evidenceDownload(record, action.startsWith("pair-private-") ? { reply: child.text, checks } : null);
      if (!editorActive() || !panel?.isConnected || pairResultData?.children[i] !== child) return;
      saveFile(file.bytes, file.name, "application/json");
      el("pairCode" + i).value = record.runCode;
      panel.hidden = false;
      el("pairCode" + i).focus();
      await prepareRuleFile(panel, checks, record.replyRulesSha256, record.runCode);
      return;
    }
    if (action === "pair-keep") {
      const data = await post(endpoint + "keep", { ...request, mergeDigest: pairResultData.mergeDigest });
      if (data.state !== "separate") return status(data);
      pairResultData = data;
      return render();
    }
    if (action === "pair-combine") {
      el("trialStatus").textContent = "Checking the replies and preparing both files…";
      try {
        const data = await post(endpoint + "merge", { ...request, mergeDigest: pairResultData.mergeDigest });
        if (data.state !== "combined") return status(data);
        pairReceipt = data;
        render();
        return savePair(data);
      } finally { el("trialStatus").textContent = ""; }
    }
    const generation = ++pollGeneration;
    if (action === "pair-run") {
      el("trialStatus").textContent = request.connection === "codex"
        ? "Waiting for the first draft. AMC checks its record before sending the second example. Keep this window open."
        : "Starting both drafts…";
      const result = await post(endpoint + "run", request);
      status(result);
      if (result.state !== "working") return;
    }
    const retry = root.querySelector('[data-trial="pair-check"]');
    if (retry) retry.hidden = true;
    const check = async () => {
      for (let attempt = 0; attempt < 120 && generation === pollGeneration; attempt++) {
        const data = await post(endpoint + "read", request);
        if (generation !== pollGeneration) return;
        if (data.state === "blocked") return status(data);
        if (data.state !== "working") {
          pairResultData = data;
          return render();
        }
        await new Promise(done => setTimeout(done, attempt < 3 ? 1000 : 2500));
      }
      if (generation === pollGeneration) el("trialStatus").textContent = "Still waiting. Choose Check again to refresh without starting another run.";
    };
    void check().catch(error => { if (generation === pollGeneration) fail(error); })
      .finally(() => { if (generation === pollGeneration && retry?.isConnected) retry.hidden = false; });
  }
  async function prepareExample() {
    const request = { ...selection, example: selection.practice ? undefined : selection.example, practice: selection.practice || undefined,
      clientRequestId: uuid(), expectedHeadSeq: project.headSeq };
    const data = await post(path() + "/trial/review", request);
    review = { request, digest: data.reviewDigest };
    draw(3, view.review(project, data, request.checks));
  }
  async function launch() {
    const key = el("trialKey");
    const fields = { ...review.request, reviewDigest: review.digest, confirmed: true, ...(key ? { apiKey: key.value.trim() } : {}) };
    if (key) key.value = "";
    el("trialStatus").textContent = "Starting your one-time run…";
    try {
      const data = await post(path() + "/trial/run", fields);
      if (tuning) tuning.nextTask = data.task.taskId;
      updateAddress(data.task.taskId);
      void follow(data.task.taskId, true);
    } finally { delete fields.apiKey; }
  }
  async function follow(id, verify) {
    const generation = ++pollGeneration;
    const fullId = params.get("task") === id && params.get("fullId") === "1";
    const current = () => generation === pollGeneration && editorActive();
    draw(4, view.waiting(project, null, "Checking the recorded task…"));
    const deadline = Date.now() + 155_000;
    try {
      let poll;
      for (;;) {
        poll = await apiNativeRequest(taskPath(id) + "&cursor=0");
        if (!current()) return;
        task = poll.task;
        if (task.taskId !== id || task.agentId !== project.agentId || task.trial?.projectId !== project.projectId)
          throw new Error("This run belongs to another project.");
        if (!["starting", "running", "cancel-requested", "verifying"].includes(task.state)) break;
        if (Date.now() > deadline) throw new Error("This run is taking longer than expected. Reopen the saved task to check it.");
        if (!root.querySelector('[data-trial="cancel"]')) draw(4, view.waiting(project, task, "Waiting for a reply…", fullId), false);
        await new Promise(done => setTimeout(done, 800));
      }
      if (verify && task.sessionId && (task.state === "idle" || (task.state === "closed" && (verify === "again" || task.verification === "not-verified")))) {
        draw(4, view.waiting(project, null, "Checking the signed record…"), false);
        task = await post(taskPath(id, "/verify"), { expectedRevision: task.revision });
        poll = await apiNativeRequest(taskPath(id) + "&cursor=0");
        if (!current()) return;
        task = poll.task;
      }
      const [currentProject, assessment, report] = await Promise.all([
        apiNativeRequest(path()).catch(() => null),
        task.trial?.practice || task.provider === "stub" ? null : readOwnerAssessment(project, id, () => apiNativeRequest(path() + "/comments?card=trial-" + id)),
        (task.trial?.practice || task.trial?.checksDigest || task.trial?.repeatOf) && task.sessionId && task.state === "closed" && verifiedTask(task)
          ? post(path() + "/trial/manifest", { taskId: id, sessionId: task.sessionId }).catch(() => null) : null
      ]);
      if (!current()) return;
      const details = {
        incomplete: poll.truncated || task.droppedEvents > 0, latest: currentProject, pack, draft, assessment,
        wording: task.trial?.reviewDigest === review?.digest ? review?.request?.checks : undefined
      };
      const showResult = (signed, focus) => {
        if (!current()) return;
        candidate = retainCase(project, task, poll.events, { ...details, report: signed });
        const earlier = tuning?.nextTask === id ? tuning.before : undefined;
        draw(4, view.result(project, task, poll.events, { ...details, report: signed, retest: candidate, earlier, fullId }), focus);
        const button = el("trialReplyFile");
        if (button) displayedReplies.set(button, view.replyText(poll.events));
        mountDraftReview(root.querySelector("[data-review-draft]"), currentProject, task);
      };
      showResult(report, true);
      // A transient read may fail even though the independent checker already signed its result.
      const panel = el("trialEvidence");
      if (panel && task.trial?.checksDigest && !report?.replyCheck)
        retryReport.set(panel, signed => showResult(signed, false));
    } catch (error) {
      if (!current()) return;
      el("trialAlert").after(Object.assign(document.createElement("a"), { textContent: "Reopen the task",
        href: "./native-tasks?agent=" + encodeURIComponent(project.agentId) + "&task=" + encodeURIComponent(id) }));
      fail(error);
    }
  }
  async function tune() {
    const before = candidate;
    if (!before || before.taskId !== task.taskId || before.sessionId !== task.sessionId) return;
    const original = task.trial.reviewDigest === review?.digest ? review?.request?.checks : undefined;
    const previousPack = exampleChoice(pack, draft, before.example)?.checks;
    const fresh = await post(path() + "/trial/manifest", { taskId: before.taskId, sessionId: before.sessionId });
    if (before.inbox && recordedInbox(task.trial, fresh)?.record !== before.inbox.record)
      throw new Error("The original inbox decisions could not be checked again. Reopen the run to review them.");
    const checks = await retestRules(before, [original, previousPack]);
    await loadDraft(before.projectId);
    if (before !== candidate || project.agentId !== before.agentId || !activeDraft(project) ||
        project.aspireAnswersDigest !== before.answersDigest || (project.industryPack?.digest ?? null) !== before.packDigest)
      throw new Error("This draft changed. Reopen the project to review its current instructions.");
    tuning = { before, checks };
    selection = { provider: before.provider, model: before.model, connection: before.connection,
      ...(before.inbox ? { practice: true } : { example: before.example, checks }) };
    // Never carry consent, a shortcut, a one-time key or a previous review into the edited run.
    suggestedFor = pairInput = exercise = review = candidate = undefined;
    updateAddress();
    draw(1, view.define(pack, draft, project));
  }
  async function reuseOriginal() {
    const input = el("trialExample"), id = selection.repeatOf;
    if (!id || !el("repeatTask") || !input || input.value) return;
    el("trialAlert").hidden = true;
    const poll = await apiNativeRequest(taskPath(id) + "&cursor=0");
    const prior = poll.task;
    const source = originalExample(poll.events);
    if (!source || poll.truncated || prior.droppedEvents > 0 || prior.history?.status !== "authenticated" ||
        prior.taskId !== id || prior.agentId !== project.agentId || prior.trial?.projectId !== project.projectId ||
        prior.trial.practice || prior.archived || !prior.sessionId || prior.state !== "closed" ||
        prior.tools !== "none" || prior.turnEndReason !== "complete")
      throw new Error("The original input is unavailable. Enter a fictional example to continue.");
    await post(path() + "/trial/manifest", { taskId: id, sessionId: prior.sessionId });
    // Keep edits made while the record was being checked. The normal review rechecks this setup before any model call.
    if (el("trialExample") !== input || input.value || selection.repeatOf !== id) return;
    input.value = source;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
    el("trialStatus").textContent = "Original input filled in. Review it before you send it.";
  }
  root.addEventListener("input", event => {
    if (event.target.id === "trialSearch") {
      const { note, html } = view.findPacks(starters, event.target.value);
      el("trialMatchCount").textContent = note;
      el("trialMatches").innerHTML = html;
      return;
    }
    if (event.target.id === "trialExample") {
      if (el("trialConfirmPhrase")) el("trialConfirmPhrase").checked = false;
      if (el("trialSuggested")) el("trialSuggested").checked = false;
      if (el("trialReuse")) el("trialReuse").hidden = !!event.target.value;
      if (el("repeatTask")) el("trialStatus").textContent = "";
    }
    updateSuggestion();
  });
  root.addEventListener("change", event => {
    if (busy) return;
    if (event.target.id === "trialMode" || event.target.id === "trialProvider") practiceFields();
    if (event.target.id === "trialStation") choose(starters.find(item => item.stationId === event.target.value), "#trialStation");
    if (event.target.id === "trialPack") choose(starters.find(item => item.id === event.target.value), "#trialPack");
    if (event.target.id === "trialProvider") {
      const selected = config.providers.find(item => item.id === event.target.value);
      for (const shortcut of root.querySelectorAll("[data-quick-model]"))
        shortcut.setAttribute("aria-pressed", String(shortcut.dataset.quickModel === selected.id));
      el("trialConnectionFields").innerHTML = view.connectionOptions(selected);
      const submit = el("trialConnect").querySelector("button[type=submit]");
      if (!["pair", "station"].includes(el("trialMode").value)) submit.textContent = view.reviewLabel(selected);
      submit.disabled = false;
      if (selected.id === "chatgpt") mountChatGPT(post);
    }
  });
  root.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    if (form.id === "trialManualReview") {
      const reply = el("trialPaste").value;
      if (!reply.trim()) return fail(new Error("Paste the reply first."));
      const result = pastedChecks && { rules: pastedChecks.match(reply, pastedChecks.rules), wording: pastedChecks.rules };
      el("trialPaste").value = "";
      draw(4, view.manualResult(project, selection.example, reply, draft.check, result, { pack, draft }));
    } else if (form.id === "trialRun" && review) void perform(launch);
    else if (step === 1 || step === 2) void perform(() => step === 1 ? save(form) : preview(form));
  });
  root.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || busy) return;
    const shortcut = button.dataset.quickModel;
    if (shortcut) {
      const picker = el("trialProvider");
      if (!picker || picker.disabled || picker.value === shortcut ||
          !Array.from(picker.options).some(item => item.value === shortcut && !item.disabled)) return;
      picker.value = shortcut;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    const station = button.dataset.trialStation;
    if (button.dataset.trialPack) {
      const match = starters.find(item => item.id === button.dataset.trialPack);
      if (match) {
        const text = el("trialSearch").value.trim();
        const reuse = text.split(/\s+/).length >= 3 && !button.hasAttribute("data-exact");
        choose(match, "#trialPack", reuse ? text : "");
        root.scrollIntoView({ block: "start" });
      }
      return;
    }
    if (station) return choose(starters.find(item => item.stationId === station), `[data-trial-station="${station}"]`);
    const action = button.dataset.trial;
    if (action === "ask-why") return askWhy(draft, root);
    if (action === "tune") return void perform(tune);
    if (["again", "repeat", "edit-setup", "save-setup", "remove-setup"].includes(action)) tuning = undefined;
    if (action?.startsWith("station-")) return void perform(() => stationAction(action));
    if (action === "edit-draft-checks") return editDraftChecks(el("trialConnect"), pack, draft);
    if (action === "use-alternative" || action === "swap-example") {
      const single = action === "swap-example";
      const next = single ? singleChoice()?.next : offerAlternative()?.example;
      if (!next || button.hidden) return;
      const field = el(single ? "trialExample" : "trialSecond");
      field.value = next;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
      return;
    }
    if (action?.startsWith("pair-")) return void perform(() => draftAction(action));
    if (action === "custom" || action === "from-search") {
      const useWords = action === "from-search" && proposedJob;
      draft = { ...view.draftFor(pack), name: useWords ? pack.name + " helper" : "", job: useWords || "", check: "" };
      selection.example = "";
      draw(1, view.define(pack, draft, project));
    } else if (action === "choose" || (action === "back" && step === 2)) draw(1, view.define(pack, draft, project));
    else if (action === "back" && step === 1 && !project) choose(pack, "#trialPack", proposedJob);
    else if (action === "save-setup" || action === "remove-setup") void perform(async () => {
      const save = action === "save-setup";
      if (save && (!el("trialSaveTask") || (task.trial?.checksDigest && review?.digest !== task.trial.reviewDigest)))
        throw new Error("Run the task again and review the checks before saving.");
      const checks = save && task.trial?.checksDigest ? review.request.checks : undefined;
      await saveStep(path() + "/comments", shortcutNote(save ? task : null, checks, suggestedFor === selection));
      selection = { provider: catalog.onDevice ? "ondevice" : "stub", example: "" };
      review = null;
      await loadDraft(project.projectId);
      await connect(save ? "saved" : "edit");
      el("trialStatus").textContent = save ? "Saved. Choose Build an agent, then Saved tasks to run it again." : "Shortcut removed. Earlier notes and records remain.";
    });
    else if (action === "history") {
      const output = el("trialHistory");
      if (!output || !selection.repeatOf) return;
      el("trialAlert").hidden = true;
      const expand = output.hidden;
      output.hidden = !expand;
      button.setAttribute("aria-expanded", String(expand));
      button.textContent = expand ? "Hide recent runs" : "Check recent runs";
      if (!expand) {
        output.replaceChildren();
        return;
      }
      void perform(async () => {
        output.textContent = "Checking recent records…";
        try {
          const { tasks } = await apiNativeRequest(native + query());
          const html = await recentRunsHtml(project, selection.repeatOf, tasks,
            item => post(path() + "/trial/manifest", item),
            id => apiNativeRequest(path() + "/comments?card=trial-" + encodeURIComponent(id)));
          if (output !== el("trialHistory") || !editorActive()) return;
          output.innerHTML = html;
          if (document.activeElement === document.body || document.activeElement === button) {
            output.focus({ preventScroll: true });
            button.scrollIntoView({ block: "start" });
          }
        } catch (error) {
          output.textContent = "Recent results unavailable. Try again after checking your access and connection.";
          throw error;
        }
      });
    }
    else if (action === "reuse") void perform(reuseOriginal);
    else if (action === "repeat" || (action === "back" && selection.repeatOf))
      void perform(() => connect(action === "repeat" ? "saved" : "return"));
    else if (action === "back" || action === "again" || action === "edit-setup") void perform(connect);
    else if (action === "evidence" || action === "inbox-evidence" || action === "reply-evidence") void perform(async () => {
      const { taskId, sessionId } = task;
      const panel = el("trialEvidence");
      const record = await post(path() + "/trial/manifest", { taskId, sessionId });
      if (!editorActive() || task.taskId !== taskId || task.sessionId !== sessionId || !panel || panel !== el("trialEvidence")) return;
      if (record.replyCheck) retryReport.get(panel)?.(record);
      if (!el("trialEvidence")) return;
      const { manifest, runCode, replyTextSha256, replyRulesSha256, practice } = record;
      const inbox = action === "inbox-evidence";
      if (inbox && (!practice?.proof || !task.trial?.practice ||
          practice.batch !== task.trial.practice || practice.review !== task.trial.reviewDigest))
        throw new Error("AMC could not match these decisions to the run. Choose Save evidence for the run record alone.");
      const active = el("trialEvidence");
      const checks = task.trial?.reviewDigest === review?.digest ? review?.request?.checks : undefined;
      const privateText = action === "reply-evidence" ? { reply: displayedReplies.get(el("trialReplyFile")), checks } : null;
      const file = inbox ? {
        bytes: JSON.stringify({ kind: "amc.practice-evidence/v1", manifest, proof: practice.proof }, null, 2) + "\n",
        name: "AMC-inbox-" + runCode.slice(-12) + ".json"
      } : await evidenceDownload(record, privateText);
      if (!editorActive() || !active?.isConnected || task.taskId !== taskId || task.sessionId !== sessionId) return;
      el("trialCode").value = runCode;
      active.hidden = false;
      saveFile(file.bytes, file.name, "application/json");
      el("trialStatus").textContent = inbox ? "Inbox evidence prepared. Keep your run check code separately." :
        privateText ? "Private file prepared. Keep your code separate from the file." :
        "Evidence file prepared. Keep your run check code separately.";
      el("trialCode").focus();
      const button = el("trialReplyFile");
      if (button) await prepareReplyFile(button, replyTextSha256, runCode);
      if (active.isConnected) await prepareRuleFile(active, checks, replyRulesSha256, runCode);
    });
    else if (action === "copy" || action === "code" || action?.startsWith("draft-code-")) void perform(async () => {
      const prompt = el(action === "copy" ? "trialCopy" : action === "code" ? "trialCode" : "pairCode" + action.at(-1));
      try {
        await navigator.clipboard.writeText(prompt.value);
        el("trialStatus").textContent = action === "copy" ? "Prompt copied. Paste it into a new chat." : "Run check code copied.";
      } catch {
        prompt.focus();
        prompt.select();
        el("trialStatus").textContent = "Text selected. Use Copy on your device.";
      }
    });
    else if (action === "models") void perform(async () => {
      const provider = el("trialProvider").value;
      el("trialAlert").hidden = true;
      el("trialStatus").textContent = "Reading this local server’s model names…";
      try {
        const data = await post(API + "/connections/local-models", { provider });
        if (el("trialProvider")?.value !== provider || data.provider !== provider) return;
        if (!data.models?.length) throw new Error("This server listed no usable models. Load a model first.");
        const select = Object.assign(document.createElement("select"), { name: "Model", id: "trialModel", required: true });
        for (const id of data.models) select.add(new Option(id, id));
        el("trialModel").replaceWith(select);
        select.focus();
      } finally { if (el("trialStatus")) el("trialStatus").textContent = ""; }
    });
    else if (action === "verify-past") void perform(() => pastRuns(true));
    else if (action === "verify") void follow(task.taskId, "again");
    else if (action === "retry-assessment") void follow(task.taskId, task.state === "closed");
    else if (action === "accept" || action === "revise") void perform(async () => {
      const note = assessmentNote(task.taskId, action === "accept");
      await saveStep(path() + "/comments", { cardId: "trial-" + task.taskId, body: note });
      await loadDraft(project.projectId);
      // The comment can move the ledger head. Recheck a stale signature before offering a shortcut.
      await follow(task.taskId, true);
    });
    else if (action === "refresh-start") void follow(task.taskId, true);
    else if (action === "cancel-start") void perform(async () => {
      if (!task.pendingExampleStart || task.sessionId || !task.trial?.approvedPlan) return;
      const id = task.taskId;
      await post(taskPath(id, "/cancel"), { expectedRevision: task.revision });
      await follow(id, false);
    });
    else if (action === "cancel") void perform(async () => {
      await post(taskPath(task.taskId, "/cancel"), { expectedRevision: task.revision });
      el("trialStatus").textContent = "Cancellation requested. A provider may already have received the input.";
    });
  });
  const id = params.get("project");
  if (id === null) {
    if (pack.id && params.get("brief") === "1") return draw(1, view.define(pack, draft), false);
    return draw(0, view.choose(starters, pack), false);
  }
  draw(0, view.frame(0, "Open your draft", '<a href="./a4?try=1">Start a new example</a>'), false);
  await perform(async () => {
    if (!/^a4p_[0-9a-f]{32}$/.test(id)) throw new Error("This project link is incomplete. Open it from Agent projects.");
    if (await loadDraft(id, true) === false) return;
    selection.example = startingInput(pack, draft);
    const existing = params.get("task");
    if (existing && /^[0-9a-f]{64}$/.test(existing)) void follow(existing, true);
    else if (params.get("tune") === "1" && activeDraft(project)) draw(1, view.define(pack, draft, project));
    else if (project.revisionNo) await connect("saved");
    else draw(1, view.define(pack, draft, project));
  });
}
