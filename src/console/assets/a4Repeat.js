import { esc } from "./a4Html.js";
import { activeDraft } from "./a4Who.js";
import { previewReplyRules, replyRuleLabels, textRuleNames } from "./a4TrialChecks.js";
import { providerLabel } from "./nativeTasksView.js";

// The encrypted note holds an ID and any shared rules. Exact checks can include a whole reply.
// The comment is a convenience only. Studio checks the original signed run on every review and submission.
export const shortcutCard = "trial-shortcut-v1";
export const assessmentNote = (id, accepted) => `My assessment of trial ${id} — ${accepted ? "Meets my check" : "Needs changes"}`;
// The project records who wrote the note. Its judgement stays separate from the signed text checks.
// Match the newest relevant comment exactly. Never resurface an older assessment after a read error.
export function ownerAssessment(project, id, discussion) {
  if (!project.createdByKey || !Array.isArray(discussion?.comments) ||
      discussion.comments.some(item => typeof item?.cardId !== "string" || !item.cardId.trim() ||
        typeof item.authorKey !== "string" || !item.authorKey.trim() || !["studio", "mcp", null].includes(item.via)))
    return "unavailable";
  const last = discussion.comments.filter(item => item.authorKey === project.createdByKey &&
    item.cardId === "trial-" + id && item.via === "studio").at(-1);
  if (!last) return "none";
  if (last.reasonCode) return "unavailable";
  if (last.body === assessmentNote(id, true)) return "met";
  if (last.body === assessmentNote(id, false)) return "revise";
  return "unavailable";
}

export async function readOwnerAssessment(project, id, readNotes) {
  let discussion;
  try {
    discussion = await readNotes(id);
  } catch (error) {
    // A comment fetch can lose its connection or return unreadable JSON.
    // A refusal of access or a retired editor still stops the entire view.
    const status = error?.status;
    const disconnected = status == null && error instanceof TypeError;
    const unreadable = Number.isInteger(status) && status >= 200 && status < 300 && error?.code === "INVALID_RESPONSE";
    if (error?.name === "AbortError" || !(disconnected || unreadable || [404, 408, 429, 500, 502, 503, 504].includes(status))) throw error;
    return "unavailable";
  }
  return ownerAssessment(project, id, discussion);
}

export function shortcutNote(task, checks, fromStarter = false) {
  const body = task ? JSON.stringify({ taskId: task.taskId, checks, ...(checks?.include ? { fromStarter } : {}) }) : "Shortcut removed";
  return { cardId: shortcutCard, body };
}

/** Load the ordinary project index on demand. Only the selected draft needs run history or check text. */
export function mountDrafts(element, owner, load) {
  const list = element.querySelector("div");
  element.addEventListener("toggle", async () => {
    if (!element.open) return;
    list.textContent = "Looking for drafts…";
    try {
      const { projects } = await load();
      const drafts = projects.filter(row => row.createdByKey === owner && activeDraft(row))
        .sort((a, b) => b.updatedTs - a.updatedTs);
      if (!drafts.length) {
        list.textContent = "No active drafts yet. Start with an example below.";
        return;
      }
      list.innerHTML = `<p>Open a draft to use its saved setup or choose a model.</p>
        <ul>${drafts.slice(0, 8).map(row => `<li><a href="./a4?try=1&amp;project=${encodeURIComponent(row.projectId)}">${esc(row.name)}</a>
          <small> · ${esc(new Date(row.updatedTs).toLocaleString())}</small></li>`).join("")}</ul>
        ${drafts.length > 8 ? '<a href="./a4">See all projects</a>' : ""}`;
    } catch {
      list.textContent = "Couldn’t open your drafts. Check Agent projects for details.";
    }
  });
}

function parseRules(value) {
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  if (!entries.length) return;
  for (const [key, field] of entries) {
    if (key === "maxCharacters" && Number.isInteger(field) && field >= 1 && field <= 8192) continue;
    if (!textRuleNames.includes(key) || typeof field !== "string" || !field.trim() ||
        field.length > (key === "exact" ? 2000 : 240)) return;
  }
  return Object.fromEntries(entries);
}

export function savedSetup(project, previous, providers, notes) {
  const note = notes?.comments?.filter(item => item.authorKey === project.createdByKey &&
    item.cardId === shortcutCard && item.via === "studio").at(-1);
  if (!note || note.body === "Shortcut removed") return null;
  const blocked = { unavailable: true };
  let saved;
  try { saved = JSON.parse(note.body); } catch { return blocked; }
  const task = previous.find(row => row.taskId === saved?.taskId);
  if (!task?.trial || task.trial.projectId !== project.projectId || task.trial.practice ||
      task.trial.answersDigest !== project.aspireAnswersDigest || task.trial.packDigest !== (project.industryPack?.digest ?? null) ||
      task.provider === "stub" || !task.model || !providers.some(p => p.id === task.provider) || task.archived) return blocked;
  const checks = parseRules(saved.checks);
  if (Boolean(task.trial.checksDigest) !== !!checks || (saved.checks !== undefined && !checks)) return blocked;
  if (saved.fromStarter !== undefined && (typeof saved.fromStarter !== "boolean" || !checks?.include)) return blocked;
  // Earlier shortcuts did not record who chose the phrase. Ask again for those too.
  return { ...(checks?.include && saved.fromStarter !== false ? { fromStarter: true } : {}), repeatOf: task.taskId, provider: task.provider, model: task.model, connection: task.trial.connection,
    ...(checks ? { checks } : {}) };
}

/** Read only the single user message in the guided format. Never recover text from an assistant reply. */
export function originalExample(events) {
  const marker = "\nFictional input: ";
  const messages = events.filter(event => event.kind === "user");
  const message = messages.length === 1 ? messages[0].text : undefined;
  if (typeof message !== "string") return;
  const start = message.lastIndexOf(marker);
  if (start < 0) return;
  try {
    const input = JSON.parse(message.slice(start + marker.length));
    if (typeof input === "string" && input.trim() && input.length <= 6000) return input;
  } catch { /* An incomplete record has no reusable example. */ }
}

export function repeatForm(project, draft, choice, example, plan) {
  const server = choice.provider === "ondevice" ? "Qwen3 4B on this Mac" : providerLabel(choice.provider) + " · " + choice.model;
  return `<form id="repeatTask" autocomplete="off">
    ${choice.checks ? `<div class="try-history-actions">
      <button id="trialHistoryButton" type="button" class="secondary" data-trial="history"
        aria-expanded="false" aria-controls="trialHistory">Check recent runs</button>
      <span class="muted">Compare up to five replies and the owner’s notes. No model call.</span>
    </div>
    <section id="trialHistory" aria-label="Recent runs" aria-live="polite" tabindex="-1" hidden></section>` : ""}
    <div class="try-columns">
    <div><h3>${esc(project.name)}</h3><p>${esc(draft.job)}</p>
    <label for="trialExample">New fictional input</label>
    <textarea id="trialExample" name="example" rows="5" required maxlength="6000" spellcheck="false"
      placeholder="Paste one example with made-up details.">${esc(example)}</textarea>
    <p>Leave out personal information and secrets. AMC records this run.</p>
    <button type="button" class="secondary" id="trialReuse" data-trial="reuse"${example ? " hidden" : ""}>Use the original input</button>
    <p>To check for a different answer, try the same fictional example. You’ll review it before sending.</p>
    ${choice.fromStarter ? `<label class="try-phrase">
      <input type="checkbox" id="trialConfirmPhrase" name="confirmPhrase" required>
      <span>Look for “${esc(choice.checks.include)}” and use the same text rules for this reply</span></label>
      <p>These checks were saved with the previous input. Choose Change setup to leave them out.</p>` : ""}
    ${plan}
    <div class="try-actions"><button type="submit">Review this run</button>
      <button type="button" data-trial="edit-setup" class="secondary">Change setup</button></div></div>
    <div class="try-note"><h3>Saved setup</h3><p>${esc(server)}</p>
      <p>One reply. No tools. ${choice.connection === "key" ? "Enter a key at the next step." : ""}</p>
      <strong>What to avoid</strong><p>${esc(draft.never)}</p>
      <strong>Your original success check</strong><p>${esc(draft.check)}</p>
      <p>If a check only fits the first example, choose Change setup before you run this one.</p>
      ${choice.checks ? previewReplyRules(choice.checks, true) : "<p>Review this reply yourself. No automatic checks are set.</p>"}
      <p><a href="./a4?try=1&amp;project=${encodeURIComponent(project.projectId)}&amp;task=${encodeURIComponent(choice.repeatOf)}">See the original run</a></p>
      <p class="muted">Removing the shortcut keeps your project notes and run history.</p>
      <button type="button" class="secondary" data-trial="remove-setup">Remove shortcut</button>
    </div></div></form>`;
}

async function repeatResult(source, task, read) {
  if (["running", "starting", "verifying"].includes(task.state)) return { detail: "Still running" };
  if (task.state !== "closed" || !task.sessionId || task.turnEndReason !== "complete") return { detail: "Run incomplete" };
  try {
    const { comparison, replyCheck } = await read({ taskId: task.taskId, sessionId: task.sessionId });
    if (!comparison?.changes || comparison.taskId !== source || comparison.earlier !== "passed" ||
        comparison.now !== replyCheck?.status || !["passed", "did-not-pass"].includes(comparison.now))
      return { detail: "Comparison unavailable" };
    const { request, replyText, rulesLost } = comparison.changes;
    const facts = [request === "same" ? "Same request" : "Different request", replyText === "same" ? "identical reply" : "different reply"];
    if (rulesLost.length) facts.push(rulesLost.map(id => replyRuleLabels[id]).join(", "));
    return { passed: comparison.now === "passed", detail: facts.join(" · ") };
  } catch (error) {
    if (error?.status !== 409 && error?.status !== 404) throw error;
    return { detail: "Record unavailable" };
  }
}

/** Verify on request, one at a time. Unfinished or unverified attempts still occupy a place in this window.
 * @param {(taskId: string) => Promise<unknown>} [readNotes] Read only the selected run's project comments.
 */
export async function recentRunsHtml(project, source, tasks, read, readNotes) {
  const runs = tasks.filter(row => !row.archived && row.agentId === project.agentId &&
    row.trial?.projectId === project.projectId && row.trial.repeatOf === source)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
  if (!runs.length) return "<p>No repeats found for this shortcut. Archived runs are outside this check.</p>";
  const rows = [];
  let passed = 0, failed = 0, met = 0, revise = 0, conflicts = 0;
  for (const task of runs) {
    const result = await repeatResult(source, task, read);
    if (result.passed === true) passed++;
    if (result.passed === false) failed++;
    const label = result.passed === true ? "Text checks passed" : result.passed === false ? "Missed a rule" : "Unconfirmed";
    let owner = "";
    if (readNotes && result.passed !== undefined) {
      const note = await readOwnerAssessment(project, task.taskId, readNotes);
      if (note === "met") {
        met++;
        owner = "Owner marked “Meets my check”";
      } else if (note === "revise") {
        revise++;
        if (result.passed) conflicts++;
        owner = "Owner marked “Needs changes”";
      } else owner = note === "none" ? "No owner assessment" : "Assessment unavailable";
    }
    const link = "./a4?try=1&amp;project=" + encodeURIComponent(project.projectId) + "&amp;task=" + encodeURIComponent(task.taskId);
    rows.push(`<li><a href="${link}">${esc(new Date(task.createdAt).toLocaleString())}</a>
      <strong${result.passed === false ? ' class="try-warn"' : ""}>${label}</strong>
      ${owner ? `<span>${esc(owner)}</span>` : ""}
      <span>${esc(result.detail)}</span></li>`);
  }
  const warn = conflicts === 1 ? "1 reply passed the text checks but the owner marked it “Needs changes”." :
    `${conflicts} replies passed the text checks but the owner marked them “Needs changes”.`;
  return `<h3>Recent runs</h3>
    ${conflicts ? `<p class="try-warn try-conflict"><strong>${warn}</strong></p>` : ""}
    <p>Text checks · <strong>${passed} passed · ${failed} missed a rule · ${runs.length - failed - passed} unconfirmed</strong></p>
    ${readNotes ? `<p>Owner notes (self-reported) · ${met + revise} reviewed · ${met} met the goal · ${revise} needed changes</p>` : ""}
    <ol>${rows.join("")}</ol>
    <p class="muted">Newest first. The original and archived runs are hidden. Text checks can miss mistakes. Owner notes do not approve a release.</p>`;
}

export function savePanel(checks) {
  return `<details id="trialSaveTask"><summary>Save this task for another day</summary>
    <p>Return to this project to try a new example with the same settings. Each run needs a fresh review.</p>
    <p>AMC will save a link to the run${checks ? " and your text checks" : ""} in an encrypted project note.
      ${checks ? "People on this project can read the checks." : "People on this project can read the note."}
      ${checks?.exact ? "<strong>The Exact reply check shares the full expected answer.</strong>" : ""}
      Removing a shortcut later keeps this note in the project. Your sign-in details stay out of the note.</p>
    ${checks ? previewReplyRules(checks, true) : ""}
    <button type="button" data-trial="save-setup">Save task for next time</button></details>`;
}

function describeChanges(changes) {
  if (!changes) return "<p>Exact request and reply comparison unavailable. Read both examples before deciding what changed.</p>";
  const { request, replyText, rulesLost, rulesGained } = changes;
  const summary = request === "same"
    ? replyText === "same" ? "The request and reply matched exactly." : "The same request got a different reply."
    : replyText === "same" ? "The request changed. The reply stayed the same." : "The request and reply both changed.";
  const list = (items, label) => items.length
    ? `<p><b>${label}</b> · ${items.map(id => esc(replyRuleLabels[id])).join(", ")}</p>` : "";
  return `<p>${summary}</p>${list(rulesLost, "Now failing")}${list(rulesGained, "Now passing")}
    <p>AMC compared the recorded request and reply text. A model can answer differently on a repeat run.
    This comparison cannot tell you why.</p>`;
}

export function comparisonPanel(project, comparison) {
  if (!comparison) return "";
  const title = comparison.earlier === "unavailable" ? "Earlier result unavailable" :
    comparison.earlier !== "passed" ? "No automatic comparison" :
    !comparison.changes && ["passed", "did-not-pass"].includes(comparison.now) ? "Exact comparison unavailable" :
    comparison.now === "passed" ? "Both replies passed the saved checks" :
    comparison.now === "did-not-pass" ? "A previously passing check failed" : "New result unavailable";
  const href = "./a4?try=1&amp;project=" + encodeURIComponent(project.projectId) + "&amp;task=" + encodeURIComponent(comparison.taskId);
  return `<section id="trialComparison" class="try-assess"><h4>${title}</h4>
    ${describeChanges(comparison.changes)}
    ${comparison.taskId ? `<a href="${href}">Open the earlier run</a>` : ""}</section>`;
}
