// The request on this turn is a pointer. The same reader, paper, eligibility checks and signed decision as Approvals
// own the action. Keep the exact reading behind the button until a person decides.
import { decisionActs, message } from "../approvals/actions.js";
import { callPaper } from "../approvals/call.js";
import { choices, factsFor } from "../approvals/decision.js";
import { changed, digest, outcome, when } from "../approvals/facts.js";
import { loadScreen } from "../approvals/page.js";
import { PATH } from "../aiRules/ownYes.js";
import { readApi } from "../hpKit.js";
import { mustUncover } from "../look/coverRule.js";
import { html } from "../look/html.js";
import { number } from "../home/facts.js";
import { workspaceName } from "../look/places.js";
import { owner } from "../self/facts.js";
import { actions } from "../self/policy.js";
import { commandsRun, loadAllowed, smallRuns } from "./allowed.js";
import { alwaysButton, nameLine, neverLine, pagesLine, sitesLine } from "./always.js";
import { everyLine } from "./every.js";
import { readEarlier } from "../approvals/earlier.js";
import { ownerWords, STILL_ASKS } from "../approvals/smallChanges.js";
import { noButton, noForm, remarkButton, remarkForm } from "./no.js";
import { writing } from "./live.js";
import { programOfTool, toolOfProgram } from "./serverNames.js";
import { requestTitle } from "./workFacts.js";

export function permission(s, pointer, agent) {
  const r = s?.record, request = r?.request;
  if (!request || request.agentId !== agent || request.approvalRequestId !== pointer.approvalRequestId
    || !digest(pointer.requestDigestSha256) || r.requestDigestSha256 !== pointer.requestDigestSha256
    || request.toolName !== pointer.toolName || request.actionClass !== pointer.actionClass || request.expiresTs !== pointer.expiresTs
    || r.quorum?.required !== pointer.required || request.requiredApprovals !== pointer.required) return { reason: changed };
  const facts = factsFor(s);
  const multi = facts.required > 1;
  const needs = facts.signed || request.esignRequirement?.decisions?.includes("DENY");
  const allowed = choices(s, facts);
  // Nobody else could answer a person who works here alone, so the no stands here.
  const onlyNo = multi && s.lonely === true && allowed.includes("no");
  const reason = multi && !onlyNo ? `This needs ${facts.required} people.` : needs ? "This needs a signature and your password."
    : request.reasonRequired || s.q?.needsReason ? "This needs a written reason."
    : request.passwordRequired || s.q?.needsPassword ? "Enter your password in Approvals."
    : onlyNo ? "" : facts.warning || (!allowed.includes("yes") || !allowed.includes("no") ? "Open Approvals to review this request." : "");
  return { facts, reason, onlyNo };
}

const link = (agent, id) => html`<a class="c-act" href="./approvals?agent=${encodeURIComponent(agent)}&amp;approval=${encodeURIComponent(id)}"
  target="_blank" rel="noopener">Open Approvals in a new tab</a>`;

// Only the folder label changes. Keep the original lines, request and binding for the decision.
function namedCall(call) {
  if (!call || call.withheld || call.unavailable) return call;
  const name = folder => folder === "." ? workspaceName(globalThis.location?.pathname ?? "") : folder;
  const label = paper => paper?.kind === "command" ? { ...paper, folder: name(paper.folder) } : paper;
  return { ...call, folder: name(call.folder), paper: Array.isArray(call.paper) ? call.paper.map(label) : label(call.paper) };
}

const deadline = (p, stop) => Number.isFinite(stop) && stop < p.expiresTs ? stop : p.expiresTs;

/** `told`: AMC says in its own sentences what the step does, so the general words for its kind would only repeat or contradict them. */
function waiting(p, stop, now, told) {
  const end = deadline(p, stop);
  const roles = p.rolesAllowed?.map(role => role.toLowerCase()).join(" or ");
  const rule = Object.hasOwn(actions, p.actionClass) && actions[p.actionClass];
  const amount = n => number(n).toLowerCase();
  const kind = p.actionClass === "WRITE_LOW" ? "A small change" : rule;
  const needed = p.required === 1 ? "one yes" : amount(p.required) + " people";
  const votes = p.received ? ", " + amount(p.received) + " said yes" : "";
  return html`<p>${kind && !told && kind + ". "}It needs ${needed}${votes}. This chat waits until ${when(end, now)}.
    ${roles && html`<span class="pro">An ${roles} can answer.</span>`}</p>`;
}

export function waitingLine(task, decisions, stale) {
  if (stale || task?.approvalError || !task?.approvals?.length) return "";
  const mine = task.approvals.some(p => {
    const slot = decisions?.[p.approvalRequestId];
    return slot?.taskId === task.taskId && slot.revision === task.revision && slot.screen && !slot.result &&
      permission(slot.screen, p, task.agentId).facts?.yes;
  });
  return mine ? "waits for your yes" : "waits for a yes";
}

const deciders = q => Array.isArray(q?.canDecide) ? q.canDecide.length : q?.canDecide;
/** The part of the rules in which the own yes of an owner stands, for each tool that it can count for. */
const OWN_YES = { bash: "commands", web_fetch: "sites", web_search: "sites" };
/** The owner asked this, and nobody here can say yes to it. Where work is regulated AMC offers no chat that asks before everything
 *  (chatWay.ts), and it never advises one person in place of two there. */
const lonely = ({ me, q }, can) => Boolean(can?.scope?.ways?.includes("ask-all") && owner(me) && q?.askedBy?.you && deciders(q) === 0);
/** The own yes of this owner could be enough ("sign": only a signature on its page changes that), or is enough since then ("ask": a
 *  question keeps the number of people that it began with). For a tool program the paper opens at the question, and the answer names it. */
async function ownYesWay(screen, task) {
  const { toolName } = screen.record.request, part = OWN_YES[toolName], program = programOfTool(task, toolName);
  if (!screen.lonely || (!part && !program)) return false;
  const rules = await readApi(PATH);
  if (program) return rules.programs?.some(({ id, on, refusal }) => id === program && !on && refusal === null) && { program };
  const { on, refusal } = rules[part]?.ownYes ?? {};
  return refusal === null && (on ? "ask" : "sign");
}

/** Who can decide, and what a yes does. */
function afterYes({ record: r, q, me, alone }, facts, ended) {
  const count = deciders(q);
  const known = Number.isInteger(count) && count >= 0;
  const outcomeText = outcome({ sentence: r.sentence || q?.sentence, afterYes: r.afterYes || q?.afterYes });
  const sentence = r.status === "PENDING" && r.afterYes === "runs" ? outcomeText.replace("It runs when ", "It can run when ") : outcomeText;
  if (ended || r.status !== "PENDING" || !q || ["unknown", "blocked"].includes(q.you)) return html`<p>${facts.requirement} ${sentence}</p>`;
  const needed = r.request.requireDistinctUsers === false ? 1 : facts.required - facts.received;
  const short = known ? count < needed : sentence.includes("Too few people here may say yes");
  const note = sentence.replace("Too few people here may say yes, so it cannot run yet. Invite someone.", "").trim();
  const context = html`<p>${facts.requirement} ${note}</p>`;
  if (!short) return context;
  const several = facts.required > 1;
  const other = q.askedBy?.you && r.request.requireDistinctUsers && facts.required === 2 && !facts.received;
  const why = other ? "Two other people must say yes" : "Too few people here can say yes";
  if (!owner(me)) return html`${context}<p>${why}. Ask an owner to invite someone or review the approval rule.</p>`;
  if (alone === "ask") return html`${context}<p>Your own yes is enough here now. AMC asked this before that, so stop this answer and ask again.</p>`;
  if (alone?.program) return html`${context}<p>You work here alone, so your own yes can be enough for the tools of ${alone.program}. Read what that means and sign it, or say no.</p>`;
  if (alone) return html`${context}<p>You work here alone, so your own yes can be enough. On the page What an AI may do, press “Make my own yes enough”. After that, stop this answer and ask again.</p>
    <div class="actions"><a class="btn" href="./ai-rules" target="_blank" rel="noopener">What an AI may do</a><a class="btn" href="./users" target="_blank" rel="noopener">Invite someone</a></div>`;
  // House rules keep two people once a rule asks for two, so no button here may offer less.
  return html`${context}<p>${why}. ${several ? "Invite someone, or say no and write what the AI shall do instead."
    : "Invite someone who can approve this."}${several && facts.yes && " Your yes counts here."}</p>
    <div class="actions"><a class="btn" href="./users" target="_blank" rel="noopener">Invite someone</a></div>`;
}

const SMALL = "Yes, and all small changes in this chat";

/** What still asks after a yes for small changes. */
const smallAsks = commands => commands ? STILL_ASKS.replace("Commands, sending", "Sending") : STILL_ASKS;
const RUNS_ITS_OWN = "The AI can then also run a program that it changed itself.";

/** The one owner of a folder reads what it means before it counts. */
function commandsForm(id, binding, small) {
  return html`<form class="c-paper" data-act="decide" data-val="yes" data-lasts="commands" data-request="${id}" data-binding="${binding}">
    <p id="c-commands-${id}" tabindex="-1">From now on the AI runs commands in this folder without asking you, until this chat ends, 8 hours at most.
      AMC reads the command and not the program that it starts. Such a program can change or delete files here, and send to a web site that is open for commands. ${small && RUNS_ITS_OWN}</p>
    <p>A command that deletes, moves or sends still asks. So do several commands in one line, commands in the background, places outside this folder, and what AMC cannot read.
      A text from the web or from another program ends this sooner.</p>
    <div class="actions"><button type="submit" class="btn">Let commands run</button><button type="button" class="btn quiet" data-act="allcommands" data-val="${id}">Go back</button></div></form>`;
}

/** The first time in a folder: an owner reads what it means and allows it for everybody together with this yes. */
function smallForm(id, binding, commands) {
  return html`<form class="c-paper" data-act="decide" data-val="yes" data-lasts="small-changes" data-request="${id}" data-binding="${binding}">
    ${ownerWords("c-weaker-" + id, true, smallAsks(commands))}
    <div class="actions"><button type="submit" class="btn">Allow small changes</button><button type="button" class="btn quiet" data-act="allsmall" data-val="${id}">Go back</button></div></form>`;
}
/** Opens such a form, or closes it again. */
const opens = (kind, act, first) => (id, _button, api) => {
  const slot = api.state.decisions?.[id];
  if (!slot?.screen || slot.sending || slot.result) return;
  api.draw({ decisions: { ...api.state.decisions, [id]: { ...slot, saying: slot.saying ? false : kind, note: "" } } });
  const one = document.getElementById(first + id) ?? document.querySelector(`[data-act="${act}"][data-val="${CSS.escape(id)}"]`);
  one?.focus();
  one?.closest("form")?.scrollIntoView({ block: "nearest" }); // the buttons below the words too
};
export const allsmall = opens("small", "allsmall", "c-weaker-"), allcommands = opens("commands", "allcommands", "c-commands-");

function card(task, p, slot, allowed, goesOn) {
  const id = p.approvalRequestId, s = slot?.screen, r = s?.record;
  const { facts, reason, onlyNo } = s ? permission(s, p, task.agentId) : {};
  const now = Date.now() + (s?.offset || 0), ended = deadline(p, task.runtimeStopsAt) <= now;
  const call = facts && namedCall(r.call), program = programOfTool(task, p.toolName);
  // Work that goes on after the person left has nobody who sees what runs without a question.
  const forChat = r?.chatYes === true && !task.queue && !slot.onceOnly;
  const small = !task.queue && !slot?.onceOnly && ["yes", "owner"].includes(r?.smallChanges) && r.smallChanges;
  const commands = forChat && !goesOn && r.chatCommands === true, smallHere = smallRuns({ task, allowed }), commandsHere = commandsRun({ task, allowed });
  const why = slot?.error || (ended ? "Time is up, so this step did not run. “Ask me again” at the step asks once more." : reason);
  return html`<article class="c-work c-request native-task-approval" aria-label="Request for permission" tabindex="0" id="c-request-${id}">
    <strong>${requestTitle(p.toolName, call, task)}</strong>
    ${p.helper && html`<p>The helper <bdi>${p.helper}</bdi> asks for this. A helper asks each time.</p>`}
    ${waiting(facts ? { ...p, received: facts.received } : p, task.runtimeStopsAt, now, !facts || call?.plain?.length > 0)}
    ${facts && html`${callPaper({ ...s, record: { ...r, call } }, facts, true)}
      ${afterYes(s, facts, ended)}`}
    <p class="pro">${id} · ${p.actionClass} · ${p.riskTier} · ${p.requestDigestSha256}</p>
    ${why ? html`<p role="status">${why}</p>` : !facts ? html`<p>Reading the request…</p>` : slot.sending
      ? html`<p role="status">Recording your answer…</p>`
      : small === "owner" && slot.saying === "small" ? smallForm(id, r.requestBindingDigestSha256, commandsHere)
      : commands && slot.saying === "commands" ? commandsForm(id, r.requestBindingDigestSha256, smallHere)
      : slot.saying === "yes" ? html`<div class="c-vote glass">${remarkForm(id, r.requestBindingDigestSha256, slot)}</div>`
      : slot.saying ? html`<div class="c-vote glass">${noForm(id, r.requestBindingDigestSha256, slot, Boolean(task.queue))}</div>`
      : onlyNo ? html`<div class="c-vote glass">${slot.note && html`<p role="alert">${slot.note}</p>`}<div class="actions">${s.alone?.program && !task.queue && html`<button type="button" class="btn" data-act="own-yes" data-val="${id}">My own yes is enough…</button>`}<button
          type="button" class="btn" data-act="decide" data-val="no" data-request="${id}" data-binding="${r.requestBindingDigestSha256}" aria-describedby="c-means-${id}">No</button></div>
          <div class="actions">${noButton(id)}</div><p class="small" id="c-means-${id}">After “No” ${task.queue ? "this work stops." : "the AI goes on without it, and “No, because …” tells it why."}</p></div>`
      : html`${forChat && html`<p id="c-lasts-${id}">With “Yes, for this chat”, ${program ? html`the AI uses ${toolOfProgram(task, p.toolName)}` : "this same command in this folder runs"} without a question until this chat ends, 8 hours at most.
          ${program && html`What the AI asks there goes to ${program}.`} A text from the web ${program && "or from another program "}can end this sooner.</p>`}
        ${small === "yes" && html`<p id="c-lasts-${id}">With “${SMALL}”, the AI changes files without asking you until this chat ends, 8 hours at most. A text from the web can end this sooner. ${smallAsks(commandsHere)} ${commandsHere && RUNS_ITS_OWN}</p>`}
        <div class="c-vote glass">${slot.note && html`<p role="alert">${slot.note}</p>`}${!task.queue && !p.helper && (nameLine(s) || sitesLine(s) || pagesLine(s))}<div class="actions">${
        [["yes", "Yes, once"], forChat && ["yes", "Yes, for this chat", "chat"], small && ["yes", SMALL, "small-changes"], ["no", "No"]].filter(Boolean).map(([step, words, lasts]) =>
          lasts && small === "owner" ? html`<button type="button" class="btn" data-act="allsmall" data-val="${id}">${words}</button>` : html`<button type="button" class="btn" data-act="decide" data-val="${step}" data-lasts="${lasts || ""}" data-request="${id}"
          data-binding="${r.requestBindingDigestSha256}" aria-describedby="${lasts ? "c-lasts-" : "c-means-"}${id}">${words}</button>`).toSpliced(forChat ? 2 : 1, 0, r.chatYes === true && !task.queue && !p.helper && alwaysButton(s) || "")}</div>
          <div class="actions">${remarkButton(id)}${commands && html`<button type="button" class="btn quiet" data-act="allcommands" data-val="${id}">Yes, and commands without asking in this chat</button>`}${noButton(id)}</div>
          <p class="small" id="c-means-${id}">“Yes, once” counts for this step only. After “No” ${task.queue ? "this work stops." : "the AI goes on without it, and “No, because …” tells it why."}</p></div>
        ${!task.queue && !p.helper && neverLine(s)}`}
    <p>${link(task.agentId, id)}</p></article>`;
}

const said = (words, stops) => html`${words && html`<p>“${words}”</p>`}${
  stops && html`<p>This work stops here.${words && " Your words stand in the record."}</p>`}`;

/** "It can run now" is old once the answer is there: the step above says what happened. How long a yes lasts stays true. */
const afterwards = (result, task) => result?.happened === "allowed" && !writing(task) ? result.lasts?.trim() : result?.detail;

/** The answer is there: its list of steps says what became of a plain yes or no. A yes that lasts still stands here. */
const over = ({ result }, task) => !writing(task) && !task.queue && (result?.happened === "allowed" ? !result.lasts?.trim() : result?.step === "no");

export function requests({ task, decisions = {}, stale, allowed = [], goOn = null, open = "" }) {
  if (!task || task.trial) return "";
  // AMC sends messages in this chat by itself, so nobody lets its commands run.
  const goesOn = Boolean(goOn || everyLine({ open }));
  const entries = Object.values(decisions).filter(d => d.taskId === task.taskId && d.revision === task.revision);
  return html`${entries.filter(d => d.result && !over(d, task) || d.sending && !task.approvals?.some(p => p.approvalRequestId === d.id))
    .map(d => html`<article role="status" class="c-work"><strong>${d.result?.title || "Recording your answer…"}</strong>
      <p>${afterwards(d.result, task)}</p>${d.result?.step === "no" && said(d.result.reason, task.queue)}${link(task.agentId, d.id)}</article>`)}
    ${task.approvalError || stale ? html`<p>AMC could not confirm pending requests. <a href="./approvals">Open Approvals</a></p>` :
    task.approvals?.map(p => {
      const d = entries.find(entry => entry.id === p.approvalRequestId);
      return !d?.result && card(task, p, d, allowed, goesOn);
    })}`;
}

const current = (api, slot) => !api.state.signedOut && api.state.open === slot.taskId
  && api.state.chat?.task.revision === slot.revision && api.state.decisions?.[slot.id] === slot;

/** The answers lie over the end of a long question. How far to go on until they cover nothing of it, as long as its headline
 *  stays in sight. The paper goes before the headline, but its first line stays too. */
function covered(card, area) {
  const at = (one) => one.getBoundingClientRect(), votes = card.querySelector(".c-vote"), paper = card.querySelector(".paper");
  if (!votes || !paper) return 0;
  const go = (under, first) => Math.max(0, Math.min(under, first - at(area).top - 12));
  return Math.max(go(at(card).bottom - at(votes).bottom, at(card).top), go(at(paper).bottom + 12 - at(votes).top, at(paper).top))
    * area.offsetHeight / at(area).height; // "Text size" makes what is measured larger, and not what is scrolled
}

let left = -1; // where the last revealed question left the conversation
function update(api, slot, patch) {
  if (!current(api, slot)) return;
  const stood = document.getElementById("c-request-" + slot.id)?.closest(".c-scroll")?.scrollTop;
  api.draw({ decisions: { ...api.state.decisions, [slot.id]: { ...slot, ...patch } } });
  // The frame restores the previous scroll position. Reveal a new question once, without taking keyboard focus, and again
  // when a line came in above its paper while the person had not moved.
  if (patch.screen && (!slot.screen || stood === left)) {
    const card = document.getElementById("c-request-" + slot.id);
    const area = card?.closest(".c-scroll");
    if (area) {
      const fits = card.offsetHeight + 24 <= area.clientHeight;
      const target = fits ? card : card.querySelector(".paper") ?? card;
      target.scrollIntoView({ block: target.offsetHeight > area.clientHeight ? "start" : "nearest" });
      if (!fits) area.scrollTop += covered(card, area);
      left = area.scrollTop;
    }
  }
}

export function readRequests(api) {
  const { chat, stale } = api.state, task = chat?.task;
  if (!task || task.approvalError || stale || task.trial || document.hidden) return;
  for (const p of task.approvals ?? []) {
    const id = p.approvalRequestId, old = api.state.decisions?.[id];
    if (old?.revision === task.revision && (old.sending || old.result || old.key === JSON.stringify(p))) continue;
    const slot = { id, taskId: task.taskId, revision: task.revision, key: JSON.stringify(p) };
    api.set({ decisions: { ...api.state.decisions, [id]: slot } });
    void loadScreen(api.me, { screen: "call", id }).then(read => {
      const screen = { ...read, lonely: read.record !== undefined && lonely(read, api.state.can) }, { facts } = permission(screen, p, task.agentId);
      update(api, slot, facts ? { screen } : { error: changed });
      if (facts) void Promise.all([readEarlier(screen.record), ownYesWay(screen, task).catch(() => false)]).then(([earlier, alone]) => {
        const now = api.state.decisions?.[id];
        if ((earlier || alone) && now?.screen === screen && !now.sending && !now.saying) update(api, now, { screen: { ...screen, earlier, alone } });
      });
    }).catch(error => update(api, slot, { error: message(error) }));
  }
}

export async function decide(step, button, api) {
  const { request: id, binding } = button.dataset;
  const slot = api.state.decisions?.[id], task = api.state.chat?.task;
  const p = task?.approvals?.find(a => a.approvalRequestId === id);
  if (!p || deadline(p, task.runtimeStopsAt) <= Date.now() + (slot?.screen?.offset || 0) || !slot?.screen || !current(api, slot) || slot.sending || slot.result || slot.error || task.trial
    || api.state.stale || task.approvalError || !button.isConnected || !["yes", "no"].includes(step)
    || binding !== slot.screen.record.requestBindingDigestSha256 || permission(slot.screen, p, task.agentId).reason
    || (step === "yes" && permission(slot.screen, p, task.agentId).onlyNo) || mustUncover()) return;
  // Keep Approvals' transient form and queue updates separate from the conversation and the person's draft.
  const wanted = step === "yes" && button.dataset.lasts, { chatYes, chatCommands, smallChanges } = slot.screen.record;
  const lasts = (wanted === "chat" && chatYes === true) || (wanted === "small-changes" && smallChanges) || (wanted === "commands" && chatCommands === true) ? wanted : "";
  const weaker = lasts === "small-changes" && smallChanges === "owner" && button.elements?.weaker?.checked === true;
  if (lasts === "small-changes" && smallChanges === "owner" && !weaker) return;
  const pane = { me: api.me, state: { ...slot.screen, step, lasts, weaker },
    set(patch) { this.state = { ...this.state, ...patch }; },
    draw(patch) { this.set(patch); } };
  api.set({ decisions: { ...api.state.decisions, [id]: { ...slot, sending: true } } });
  const pending = api.state.decisions[id];
  // "No, because …" is a form with one field. The two buttons have no words.
  const words = button.elements?.reason?.value.trim() ?? "";
  const form = { isConnected: button.isConnected, elements: { reason: { value: words } } };
  api.draw({});
  try {
    await decisionActs.save("", form, pane);
    const { result, refusal, error, again } = pane.state, note = refusal || (again && error);
    // AMC did not take the words. The question still waits, so the person can write them again.
    // When it did not take the yes for the whole chat, a yes for this once is still there.
    // Without a word from AMC the same buttons stay, so the person can press again when it is back.
    update(api, pending, result ? { result, sending: false } : note ? { note, words, ...(lasts && { onceOnly: Boolean(refusal), saying: false }), sending: false } :
      { error: error || "Check the record in Approvals before trying again.", sending: false });
    if (result && lasts) loadAllowed(api, true);
  } catch (error) {
    update(api, pending, { error: message(error), sending: false });
  }
}
