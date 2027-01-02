import { stamp } from "../home/facts.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { cmd, line } from "../look/kit.js";
import { completionWords, queueActive, queueWords, taskRouteSteps, taskStateLabel, waitingForPin, usageFacts } from "../nativeTasksView.js";
import { evidence } from "../run/trials.js";
import { onWeb, setupProblem, withWork } from "./setup.js";
import { planDone, writing } from "./live.js";
import { act, options, read } from "./server.js";
import { serverWords } from "./fails.js";
import { failFor, leave, learnMore, now, openChat, put, sameScope, takeRules } from "./flow.js";
import { requests } from "./requests.js";
import { onlyPrograms } from "./servers.js";
import { fromAddress } from "./setups.js";
import { changedFiles } from "./workFacts.js";
import { changesLink, filesLink } from "./workView.js";
import { forkWhole } from "./whole.js";

const date = n => Number.isFinite(n) ? stamp(n) : "Unknown";
const verification = {
  "workspace-key-consistency": "Verified against workspace keys",
  "externally-anchored": "Verified against the configured monitor fingerprint",
  "anchored-prefix": "Only the first part of the record was checked.",
  failed: "Evidence verification failed", "not-verified": "AMC recorded this chat. Nobody has checked the whole record yet."
};

/** The server's words when the last check met nothing but a key that nobody confirmed, and the records of the folder went on since. */
const CHECK_AGAIN = "Refresh the record and verify it again before trusting the signing key.";

function verdict(view) {
  const { task: t, fail } = view;
  const text = waitingForPin(t) ? "Recorded, not yet verified" : t.error?.startsWith("NOT EVALUATED:")
    ? "AMC could not read all the evidence." : verification[t.verification] || "Verification unavailable";
  if (waitingForPin(t)) return html`<div id="nativeTaskVerification"><p><strong>${text}</strong> The record fits together. Nobody has confirmed whose key signed it.</p>
    <details><summary>How to confirm the key</summary><p>${t.error}</p></details></div>`;
  if (t.verification === "failed" && t.error === CHECK_AGAIN) return html`<p id="nativeTaskVerification"><strong>Recorded, not yet verified.</strong>
    Newer records came after the last check.${controls(view).some(([name]) => name === "verify") && " Choose “Verify evidence” in the menu of this chat to check again."}</p>`;
  const { plain, recorded } = serverWords(t, fail);
  return html`<p id="nativeTaskVerification"><strong>${text}</strong>
    ${t.verification === "anchored-prefix" && html`Open records · ${t.verificationScope?.unfinalizedSessions?.join(", ")}`}
    ${plain} ${recorded && html`<span class="pro">${recorded}</span>`}</p>${t.verification === "not-verified" && t.sessionId && html`<div class="pro">${cmd(`amc agent-loop verify ${t.sessionId}${t.agentId === "default" ? "" : ` --agent ${t.agentId}`}`, "Check it in the terminal")}</div>`}`;
}

function usage(t) {
  const counts = usageFacts(t);
  if (!counts) return t.provider === "stub" ? "Made-up counts are synthetic." : "No confirmed token counts.";
  const { fields, usage: u } = counts;
  return html`<p>${u.reportedRequests} reports · ${u.completeRequests} complete · ${u.pendingRequests} pending ·
    ${u.unreportedRequests} missing · ${u.syntheticRequests} synthetic requests excluded</p>
    ${fields.map(([key, name]) => html`<p>${name} · ${u.totals[key].observedTokens ?? "Unknown"} tokens
      (${u.totals[key].reportedRequests} reports)</p>`)}
    <p>Reported subtotals may overlap. Do not add them for billing.</p>`;
}

/** Endings of an answer that say something about the person's checks. That a step did not run stands in the list of steps. */
export const CHECKS = ["checks-failed", "checks-modified", "editable-check", "day-limit"];

/** `quiet`: what stands above it while something needs a look. In a calm chat it waits in here. */
function detail(t, quiet) {
  return html`<details class="c-work pro" id="c-record"><summary>Record details</summary>${quiet}
    ${taskRouteSteps(t).map(s => html`<p>${s.label} · ${s.state} ${s.hint}</p>`)}
    <p>${t.agentId} · ${t.provider} ${t.model} · Chat ${t.taskId} · Revision ${t.revision}</p>
    ${t.hosts?.length > 0 && html`<p>Your questions went to ${t.hosts.join(", ")}</p>`}
    <p>Session ${t.sessionId || "None"} · ${date(t.createdAt)} to ${date(t.updatedAt)}</p>
    <p>Limits · ${t.maxSteps} steps · ${t.maxTokens} output tokens</p>
    <p>Tools · ${t.toolNames?.join(", ") || t.tools} · ${t.toolsDigest}</p>
    ${t.settings && html`<p>Settings · ${Object.entries(t.settings).map(([id, value]) => `${id} ${JSON.stringify(value)}`).join(" · ")}</p>`}
    ${t.fast && html`<p>Speed · Faster, for more money</p>`}
    <p>History · ${t.history.status} ${t.history.backend} · ${t.history.message}</p>
    <p>${t.history.eventCount} events · ${t.history.headEventHash}</p>
    ${t.delegation && html`<h3>Delegation</h3><pre>${JSON.stringify(t.delegation, null, 2)}</pre>`}
    <div id="nativeTaskUsage">${usage(t)}</div>
    <a href="./runtime?agent=${encodeURIComponent(t.agentId)}">Runtime records</a>
    <a href="./evidence?agent=${encodeURIComponent(t.agentId)}">Workspace evidence</a></details>`;
}

const NO_WHOLE = "It got no whole answer. The page Schedules says when AMC asks again.";
/** What a plan did, in the words of its person. A reason that needs a look keeps its own words. */
const planWords = (q) => ({ FAILED: NO_WHOLE, DEAD_LETTER: NO_WHOLE, CANCELLED: "It was stopped." })[q.teardown === "unconfirmed" ? "" : q.state] ?? queueWords(q);
function background(t) {
  const q = t.queue;
  if (!q || planDone(t)) return "";
  if (q.plan) return writing(t) && ["QUEUED", "CLAIMED", "RUNNING"].includes(q.state) ? html`<div id="nativeTaskRecovery"><p>AMC asks this by itself now, by your plan.</p></div>`
    : html`<div id="nativeTaskRecovery"><p>AMC asked this by itself, by your plan. ${planWords(q)}</p><p class="pro">Queue record ${q.eventId}</p></div>`;
  const check = q.verdict;
  return html`<div id="nativeTaskRecovery"><p>${queueWords(q)} Attempt ${q.attempt} · ${
    ({ sealed: "Session sealed", released: "Released", "not-started": "Never started", unconfirmed: "Cleanup unconfirmed" })[q.teardown]}</p>
    ${check?.scope === "file-digests" && html`<p>${check.claimed ? "The AI may have claimed completion." : "No completion claim detected."}
      ${q.state === "VERIFIED" && check.status === "passed" ? `A separate check confirmed ${check.count} file comparisons at read time.`
        : "A separate check could not confirm every file."}</p>`}
    <p class="pro">Queue record ${q.eventId}</p></div>`;
}

export function projectLink(view) {
  const id = view.task?.trial?.projectId ?? view.project;
  if (!id) return "";
  const score = view.score && id === view.project;
  return html`<a class="c-act" id="a4BackLink" href="./a4Project?project=${encodeURIComponent(id)}&amp;${
    score ? "tool=score" : "stage=assemble"}">${score ? "Back to A4 score" : "Back to the agent project"}</a>`;
}

function reviews(rows) {
  return html`<section><h2>Test run · Made-up data</h2>
    ${rows ? rows.map(r => html`<details><summary>${r.name || "Reply check"} · ${r.status}</summary>
      ${r.request && html`<p>Asked · ${r.request}</p>`}${r.expected && html`<p>Expected · ${r.expected}</p>`}
      ${r.reply && html`<p>Answer · ${r.reply}</p>`}${r.reason && html`<p>${r.reason}</p>`}</details>`)
      : "Reading reviews…"}</section>`;
}

export async function loadReviews(api) {
  const { chat } = api.state, t = chat?.task;
  if (!t?.trial || writing(t) || api.state.reviews || api.state.readingReviews === chat) return;
  api.set({ readingReviews: chat });
  const rows = await evidence(api, t.trial, t).catch(() => [{ status: "Review unavailable" }]);
  if (api.state.chat === chat) api.draw({ reviews: rows });
}

export function record(view) {
  const { task: t, stale, busy } = view;
  if (!t || !(view.work || withWork(t))) return "";
  const unread = stale || t.approvalError || t.history?.status === "unavailable" ||
    t.approvals?.some(p => view.decisions?.[p.approvalRequestId]?.error);
  const attention = unread || t.error || t.failure || t.state === "failed" || t.turnEndReason && t.turnEndReason !== "complete"
    || ["failed", "anchored-prefix"].includes(t.verification) || ["pending", "failed", "unavailable"].includes(t.validation?.status)
    || CHECKS.includes(t.completion?.reason);
  const quiet = !attention && !busy && (!t.queue || planDone(t)) && !t.trial;
  const state = html`<strong id="nativeTaskState">${stale ? "Status unconfirmed" : taskStateLabel(t)}</strong>`;
  const outcome = html`<p id="nativeTaskOutcome">${t.turnEndReason === "complete" && `${completionWords(t)}.`}
        A record does not tell you whether the answer is correct.</p>${verdict(view)}`;
  const checked = html`${view.observed && html`<small>Status of ${stamp(view.observed)}</small>`}
      ${!view.pending && html`<button type="button" class="c-act" id="nativeTaskRefresh" data-act="recheck">Refresh status</button>`}`; // admission.js has one of its own then
  return html`<div class="c-work" id="nativeTaskRecord" aria-busy="${String(Boolean(view.changing))}">
    ${t.trial && reviews(view.reviews)}
    ${!quiet && !t.queue?.plan && state}
    ${stale ? html`<p id="nativeTaskError">${view.notice}</p><p id="nativeTaskUsage">Current status is unconfirmed.</p>` : html`
      ${background(t)}${t.recovery && html`<p id="nativeTaskRecovery" data-native-recovery-state="${t.recovery.state}">${t.recovery.message}</p>`}
      ${t.resumeBlockedReason && !t.queue?.plan && html`<p>${t.resumeBlockedReason}</p>`}
      ${!view.turns.length && !t.trial && requests(view)}
      ${!busy && !quiet && outcome}${detail(t, quiet && html`${state}${outcome}${checked}`)}`}
    ${busy && html`<button class="c-act" type="button" data-act="latest">Jump to new activity</button>`}
    ${!quiet && html`<div class="${unread ? "" : "pro"}">${checked}</div>`}
    ${t.continuedBy && html`<button class="c-act" data-act="open" data-val="${t.continuedBy}">Open the next chat</button>`}
    </div>`;
}

export function controls(view) {
  const { task: t, stale, changing, pending } = view;
  if (!t || stale || changing || pending || t.trial || queueActive(t) || view.readOnly || view.busy) return [];
  const checked = t.history?.status === "authenticated" && t.sessionId;
  const list = [];
  if (checked && ["idle", "released", "closed", "failed"].includes(t.state))
    list.push(["verify", t.state === "idle" ? "Close and verify" : "Verify evidence"]);
  if (checked && t.state === "closed" && !t.archived) list.push(["archive", "Close for good"]);
  if (t.canResume && !setupProblem({ ...view, changing: false, resuming: true })) list.push(["resume", t.recovery?.state === "interrupted" ? "Recover interrupted chat" : "Go on after a break"]);
  if (t.pendingLeaseRetirement && !t.sessionId) list.push(["retire", "End temporary permission"]);
  // A chat that rests can be woken by a question that AMC sends by itself, also from another window.
  else if (!t.queue && t.sessionId && (["idle", "failed"].includes(t.state) || t.state === "released" && !t.pausedByPerson && t.wentByItself?.length)) list.push(["release", "Pause this chat"]);
  if (!t.queue && checked && !t.archived && !t.continuedBy && !setupProblem({ ...view, chat: null,
    folder: t.tools === "workspace" ? t.toolsDigest : null, settings: { validation: t.validationSelection } }))
    list.push(["fork", "New chat from here"]);
  return list;
}

const ICONS = { verify: "evidence", archive: "close", resume: "retry", retire: "key", release: "stopped", fork: "copy" };
export const recordMenu = view => html`${view.task.tools === "workspace" && view.turns.some(turn => changedFiles(turn.steps)) && html`${
  line("file", "What changed", { to: changesLink(view.task), text: "In the files of this folder" })}${
  line("retry", "Put my files back", { to: changesLink(view.task, null, true), text: "To the state before this chat" })}`}${
  view.task.tools === "workspace" && !onWeb(view.task) && !onlyPrograms(view.task) && line("folder", "Files of this folder", { to: filesLink(view.task), text: "Look, read and ask about one" })}${controls(view).map(([name, label]) =>
  html`<button type="button" data-act="control" data-val="${name}" id="nativeTask${name[0].toUpperCase() + name.slice(1)}">${ico(ICONS[name])}<span><strong>${label}</strong></span></button>`)}
  ${view.archived ? line("back", "Back to your chats", { act: "history-list" }) : line("folder", "Open “Put away”", { act: "history-list" })}
  ${view.task.resumeBlockedReason && html`<p>${view.task.resumeBlockedReason}</p>`}`;

const warning = {
  verify: "This can end the chat. AMC checks the record. It cannot check whether the answer is correct.",
  archive: "Nobody can write in this chat again. It leaves the list, and you can still read it and its signed record under “Put away”.",
  retire: "This ends the temporary permission. You cannot use it again.",
  fork: "The new chat takes along what was said, and the steps where AMC can copy them. The permissions and checks stay the same. This chat stays as it is."
};

/** An open menu or question can still show a step that is over, because another window took it. */
const tooLate = (api) => {
  api.shut();
  api.toast("This chat changed meanwhile, so nothing was done. Open its menu again.", { stay: true });
};

/** `button`: a person pressed it. Without one the caller says by itself why nothing happened. */
export function confirmControl(name, button, api) {
  const task = api.state.chat?.task, item = controls({ ...api.state, task }).find(([key]) => key === name);
  if (!item) return button ? tooLate(api) : undefined;
  api.set({ controlFor: task.taskId });
  if (!warning[name]) return control(name, button, api);
  api.ask(item[1], warning[name], html`<button type="button" class="btn" data-act="confirmed" data-val="${name}">${item[1]}</button>`);
}

/** The page can read a chat again at any time, for example because another window paused it. It is the same chat by its number. */
const stillOpen = (api, { taskId }) => api.state.chat?.task.taskId === taskId;

async function control(name, _, api) {
  const { chat, controlFor } = api.state, task = chat?.task;
  if (!task || task.taskId !== controlFor) return;
  if (!controls({ ...api.state, task, busy: writing(task) }).some(([key]) => key === name)) return tooLate(api);
  if (name === "fork") return forkWhole(api);
  api.shut();
  api.draw({ changing: true, controlFor: null });
  try {
    if (name === "retire") await act(task, "release", { intent: "end-permission" });
    else await act(task, name, {});
    if (!stillOpen(api, task)) return;
    await recheck("", null, api);
  } catch (err) {
    if (stillOpen(api, task)) api.draw({ stale: true, notice: `${err.message} Refresh status before trying again.` });
  } finally {
    if (stillOpen(api, task)) api.draw({ changing: false });
  }
}

export async function recheck(_, __, api) {
  if (Object.values(api.state.decisions ?? {}).some(item => item.sending)) return;
  const { chat, open } = api.state;
  const token = {};
  api.set({ readingStatus: token });
  leave();
  try {
    const can = await options(), next = chat && await read(open, 0, sameScope(can.scope, api.state.can?.scope) ? chat : null);
    if (api.state.readingStatus !== token || api.state.chat !== chat || api.state.open !== open || api.state.signedOut) return;
    if (next && (next.task.revision < chat.task.revision || next.task.updatedAt < chat.task.updatedAt || next.task.revision === chat.task.revision && next.task.nextCursor < chat.task.nextCursor)) throw new Error("Old status.");
    takeRules(api, can);
    api.draw({ chat: next, stale: false, changing: false, observed: Date.now(), decisions: Object.fromEntries(Object.entries(api.state.decisions ?? {}).filter(([, d]) => d.result || d.sending)), notice:
      next && next.task.revision > chat.task.revision ? "Another window changed this chat. Review it before sending." : "",
      ...(next && { chats: put(api.state.chats, next.task, next.task.archived && !api.state.archived ? open : null)
        .filter(t => api.state.archived || !t.archived && !(t.trial?.approvedPlan && !t.sessionId && !t.pendingExampleStart)), times: [],
        fail: now({ ...api.state, chat: next }).waits ? api.state.fail : failFor({ ...api.state, can }, next) }) }); // a question that did not arrive keeps its card
    await learnMore(api);
  } catch (error) {
    if (api.state.readingStatus === token && api.state.chat === chat && api.state.open === open)
      api.draw({ stale: true, changing: false, notice: `${error.message} Refresh status.` });
  }
}

let later; // the look at the rules that waits for the end of an answer
/** An owner can change the rules of this folder on another page or in the terminal while this page is open. The page reads them again, and the
 *  chat with them: a chat can go on under a list where only the questions about commands changed, and AMC says that in the chat.
 *  While the AI writes, this waits for the end of its answer. */
export async function rulesAgain(api) {
  const free = () => { const { state } = api; return !state.signedOut && !state.readOnly && !state.stale && !state.pending && !state.changing && !state.steering && !state.sent
    && !state.two && !now(state).busy && !Object.values(state.decisions ?? {}).some(({ sending }) => sending); };
  clearTimeout(later);
  if (document.hidden) return;
  if (!free()) {
    if (!api.state.signedOut && now(api.state).busy) later = setTimeout(() => void rulesAgain(api).catch(() => undefined), 500);
    return;
  }
  const { chat, setup, can: { scope: was } } = api.state, can = await options();
  if (!free() || api.state.chat !== chat || sameScope(can.scope, was)) return;
  const start = !chat && setup ? await sameSetup(api, can, setup) : {};
  if (free() && api.state.chat === chat && api.state.setup === setup && sameScope(was, api.state.can.scope))
    await openChat(api, api.state.open, "replaceState", { can, start });
}
/** A new chat keeps its set-up under the new rules, or AMC says why it cannot. What the person chose on top of it stays too. */
async function sameSetup(api, can, { name }) {
  const { tune: _own, notice, ...start } = await fromAddress({ ...api.state, can }, name);
  return { ...start, ...(notice && { notice }) };
}

export const recordActs = {
  async "cancel-start"(_, __, api) {
    const { chat, readOnly, stale, changing } = api.state;
    if (!chat?.task.pendingExampleStart || chat.task.sessionId || readOnly || stale || changing) return;
    api.draw({ changing: true });
    try {
      await act(chat.task, "cancel");
      if (stillOpen(api, chat.task)) await recheck("", null, api);
    } finally {
      if (stillOpen(api, chat.task)) api.draw({ changing: false });
    }
  },
  control: confirmControl, confirmed: control, recheck,
  latest() {
    const area = document.querySelector(".c-scroll");
    if (area) area.scrollTop = area.scrollHeight;
  }
};

// Idle work has no word stream. Read only while visible, and discard a read overtaken by a control or another chat.
export function observe(api, signal) {
  let waiting = false;
  const check = async () => {
    const { chat, stale, work, pending, changing, sent, readingStatus } = api.state;
    if (Object.values(api.state.decisions ?? {}).some(item => item.sending)) return;
    if (waiting || !work || !chat || document.hidden || stale || pending || changing || sent || writing(chat.task)) return;
    const current = () => api.state.chat === chat && api.state.readingStatus === readingStatus &&
      !api.state.changing && !api.state.sent && !api.state.stale && !signal.aborted;
    waiting = true;
    try {
      await rulesAgain(api).catch(() => undefined); // the reading of the chat says what is wrong
      if (!current()) return;
      const next = await read(chat.task.taskId, 0, chat);
      if (!current() || next.task.revision < chat.task.revision || next.task.updatedAt < chat.task.updatedAt) return;
      if (JSON.stringify(next.task) === JSON.stringify(chat.task)) return;
      api.draw({ chat: next, observed: Date.now(), times: [], decisions: next.task.revision === chat.task.revision ? api.state.decisions : {}, fail: failFor(api.state, next),
        notice: next.task.revision !== chat.task.revision ? "Another window changed this chat. Review it before sending." : "" });
      await learnMore(api);
    } catch {
      if (current()) api.draw({ stale: true, notice: "AMC could not confirm the record. Refresh status." });
    } finally { waiting = false; }
  };
  const timer = setInterval(check, 30000);
  signal.addEventListener("abort", () => clearInterval(timer));
}
