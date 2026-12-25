import { apiGet, apiPost } from "./api.js";
import { guarded, requireEditor, showClaims } from "./a4Send.js";
import { assessmentClaim, assessmentGuide, assessmentMenu, assessmentWindows, canAssess, evidencePeriod, projectActions, projectChange, scorePanel, toolPanel, windowNote } from "./a4ProjectTools.js";

// A refresh of the stage can rebuild the DOM while an assessment is in flight.
// Keep one controller per editor, discard the panel when the project head changes
// and never repeat a write to recover a lost acknowledgement.
export function projectToolController(root, session, initialTool) {
  let ctx, binding, open = "", period, read = 0;
  let history, message = "", busy = false, posting = 0;
  let menu, settingsOpen = false;
  let draft = {};
  const panel = () => root.querySelector("#a4ToolPanel");
  function draw(focus = false) {
    const target = panel();
    if (!target) return;
    const claim = open === "score" && !busy && history?.state === "reported" ? assessmentClaim(history.latest) : null;
    showClaims(claim ? [claim] : [], "assessment");
    for (const button of root.querySelectorAll("[data-project-tool]")) {
      button.setAttribute("aria-expanded", String(button.dataset.projectTool === open));
    }
    target.hidden = !open;
    if (open !== "score") {
      target.innerHTML = open ? toolPanel(ctx, open, draft) : "";
      return;
    }
    target.innerHTML = (message ? `<p role="status">${message}</p>` : "") + (busy ? "" : scorePanel(ctx, history, period, menu));
    const settings = target.querySelector('[data-a4-open="assessment-settings"]');
    if (settings && settingsOpen) settings.open = true;
    if (focus) {
      const heading = target.querySelector("h3, [role=status]");
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    }
  }

  async function assess(run = false) {
    if (busy || open !== "score") return;
    if (run && (!menu || !canAssess(ctx) || history?.agentId !== ctx.project.agentId || !["reported", "empty"].includes(history?.state))) return;
    const token = ++read, agentId = ctx.project.agentId;
    const questionSetVersion = menu?.version, window = period ?? "14d";
    const active = () => read === token && root.isConnected && !!panel();
    let sent = false;
    busy = true;
    message = run ? "Assessing recorded evidence…" : "Checking this agent’s history…";
    draw(run);
    try {
      await requireEditor();
      if (!active() || !await session.current() || !active()) return;
      let expected;
      if (run) {
        sent = true;
        posting = token;
        const result = await apiPost("/api/v1/score/run", { agentId, window, claimMode: "auto", questionSetVersion });
        await requireEditor();
        if (!active()) return;
        posting = 0;
        if (result?.data?.agentId !== agentId || !result.data.runId) throw new Error("assessment response mismatch");
        expected = result.data.runId;
      }
      const result = await apiGet("/agents/" + encodeURIComponent(agentId) + "/status?view=assessment");
      if (!active()) return;
      if (result?.agentId !== agentId || (expected && result.state !== "untrusted" && (result.latest?.runId !== expected || result.latest.questions !== questionSetVersion
        || evidencePeriod(result.latest) !== window))) throw new Error("assessment history mismatch");
      const options = canAssess(ctx) && ["reported", "empty"].includes(result.state)
        ? await apiGet("/api/v1/score/question-sets").catch(() => null) : null;
      await requireEditor();
      if (!active() || !await session.current() || !active()) return;
      menu = assessmentMenu(options?.data?.questionSets, questionSetVersion ?? result.latest?.questions);
      history = result;
      period ??= evidencePeriod(result.latest);
      message = sent && result.state === "untrusted" ? "AMC could not verify the saved assessment. Check history before trying again." : "";
    } catch (error) {
      if (!active()) return;
      history = error?.code === "AGENT_CONTEXT_REQUIRED" ? { agentId, state: "setup" } : null;
      message = sent && !history ? "AMC could not confirm this assessment. It may have been saved. Check history before starting another." : "";
    } finally {
      if (posting === token) posting = 0;
      if (active()) {
        busy = false;
        draw(open === "score" && panel().contains(document.activeElement));
      }
    }
  }

  // Another window can change the agent's assessment without advancing the
  // project head. Drop every older read, but let a submitted write finish once.
  function pauseScore() {
    if (!posting) {
      ++read;
      busy = false;
    }
    history = undefined;
    showClaims([], "assessment");
    if (open === "score") panel()?.replaceChildren();
  }
  function resumeScore() {
    if (open !== "score") return;
    if (posting) draw();
    else void assess();
  }

  function change(action) {
    if (open !== "tune" || !panel()) return;
    if (action === "edit") {
      draft.review = null;
      draw();
      panel().querySelector("#a4ChangeTarget")?.focus();
      return;
    }
    const target = panel().querySelector("#a4ChangeTarget");
    const reason = panel().querySelector("#a4ChangeReason");
    if (!target || !reason) return;
    draft.review = projectChange(ctx, target.value, reason.value);
    if (!draft.review) {
      const warning = panel().querySelector("#a4ChangeError");
      warning.hidden = false;
      warning.textContent = target.value ? "Write a reason for the project record." : "Choose what to change.";
      (target.value ? reason : target).focus();
      return;
    }
    draft.target = target.value;
    draft.reason = reason.value;
    draw();
    panel().querySelector("#a4ChangeHeading")?.focus();
  }
  // The approval is for these inputs at this project head. Never substitute the
  // current version, a changed permission or the default choice for what was reviewed.
  function reviewedChange(button) {
    if (!draft.review || open !== "tune" || !button.isConnected || !panel()?.contains(button)) return null;
    const current = projectChange(ctx, draft.target, draft.reason);
    return JSON.stringify(current) === JSON.stringify(draft.review) ? draft.review : null;
  }
  root.addEventListener("input", event => {
    if (open !== "tune" || draft.review) return;
    if (event.target.id === "a4ChangeTarget") draft.target = event.target.value;
    if (event.target.id === "a4ChangeReason") draft.reason = event.target.value;
  });
  root.addEventListener("click", event => {
    const tool = event.target.closest?.("[data-project-tool]")?.dataset.projectTool;
    if (tool) {
      draft = {};
      open = open === tool ? "" : tool;
      if (open === "score" && !busy) void assess();
      else draw();
      return;
    }
    const task = event.target.closest?.("[data-change]")?.dataset.change;
    if (task) return change(task);
    const action = event.target.closest?.("[data-assess]")?.dataset.assess;
    if (action === "refresh") void assess();
    if (action === "run") void guarded(() => assess(true));
  });
  root.addEventListener("toggle", event => {
    if (event.target.matches?.('[data-a4-open="assessment-settings"]') && panel()?.contains(event.target)) settingsOpen = event.target.open;
  }, true);
  root.addEventListener("change", event => {
    if (event.target.id === "a4QuestionSet" && menu?.sets.some(set => set.version === event.target.value)) {
      menu = assessmentMenu(menu.sets, event.target.value);
      panel().querySelector("#a4SetTitle").textContent = menu.title;
      panel().querySelector("#a4Dimensions").textContent = menu.description;
    } else if (event.target.id === "a4ScoreWindow" && assessmentWindows.includes(event.target.value)) {
      period = event.target.value;
    } else return;
    const guide = panel()?.querySelector("#a4LevelGuide");
    if (guide && menu) {
      const content = assessmentGuide(menu, period);
      guide.innerHTML = content;
      guide.hidden = !content;
    }
    const hint = panel()?.querySelector("#a4WindowNote");
    if (hint) hint.textContent = windowNote(history?.latest, period ?? "14d", menu?.version);
  });
  function refreshTools(next, previouslyFocused) {
    const { project } = next;
    const first = binding === undefined;
    const key = JSON.stringify([project.projectId, project.agentId, project.headSeq, project.hold, project.stage, project.deployedReleaseId,
      next.allowed?.tune?.allowed, next.allowed?.reopen?.allowed]);
    if (key !== binding) {
      ++read;
      posting = 0;
      binding = key;
      draft = {};
      busy = false;
      history = undefined;
      menu = undefined;
      settingsOpen = false;
      open = "";
      period = undefined;
      message = "";
    }
    ctx = next;
    // A link from a trial can open this agent's history once. Only a button starts an assessment.
    if (first && initialTool === "score" && panel()) {
      open = "score";
      void assess();
      return;
    }
    if (first && projectActions.some(([key]) => key === initialTool)) open = initialTool;
    draw();
    const tool = previouslyFocused?.dataset.projectTool;
    const action = previouslyFocused?.dataset.assess;
    const controls = root.querySelectorAll("[data-project-tool], [data-assess], #a4ScoreWindow, #a4QuestionSet, #a4GuideTitle, #a4MatchesTitle");
    const control = [...controls].find(node => (tool && node.dataset.projectTool === tool) ||
      (action && node.dataset.assess === action) || (node.id && previouslyFocused?.id === node.id));
    control?.focus({ preventScroll: true });
    if (open === "tune" && ["a4ChangeTarget", "a4ChangeReason"].includes(previouslyFocused?.id)) {
      const field = panel()?.querySelector("#" + previouslyFocused.id);
      field?.focus({ preventScroll: true });
      if (field?.id === "a4ChangeReason") field.setSelectionRange(previouslyFocused.selectionStart, previouslyFocused.selectionEnd);
    }
  }
  return { refreshTools, reviewedChange, pauseScore, resumeScore };
}
