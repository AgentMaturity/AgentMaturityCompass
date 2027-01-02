import { memoryFacts, memoryPaper } from "./memory.js";
import { gateFacts, gatePaper } from "./gate.js";
import { html } from "../look/html.js";
import { btn, face } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { aiRequest, clock, deadline } from "../home/facts.js";
import { closed, queue, remaining, reviewers, vote, when } from "./facts.js";
import { signatureRequirementText } from "../approvalSign.js";
import { callFacts, callPaper } from "./call.js";

const screens = { memory: [memoryFacts, memoryPaper], gate: [gateFacts, gatePaper], call: [callFacts, callPaper] };
export const factsFor = s => screens[s.screen][0](s);
const titles = { yes: "Yes, approve", no: "No", dry: "Dry run only", change: "Ask for a change",
  cancel: "Take this question back", accept: "Yes, remember it", reject: "No, refuse it" };

export function choices(s, f) {
  if (s.error || s.result || s.signedOut) return [];
  if (s.screen === "memory") return [f.yes && "accept", f.no && "reject"].filter(Boolean);
  return [f.yes && !f.signed && "yes", f.no && "no", f.change && "change",
    f.yes && s.screen === "call" && !f.signed && "dry", f.cancel && "cancel"].filter(Boolean);
}

function controls(s, f) {
  return html`<div class="d-answers actions" data-reviewed-binding data-agent="${s.record?.request.agentId || ""}" data-digest="${s.record?.requestBindingDigestSha256 || ""}">
    ${choices(s, f).map(step => html`<button type="button" class="btn ${["accept", "yes"].includes(step) ? "go big" : step === "dry" ? "quiet pro" : ""}"
      data-act="step" data-val="${step}" ${step === "yes" && html`data-approve="${s.id}"`}${step === "no" && html`data-deny="${s.id}"`}${step === "dry" && html`data-sim="${s.id}"`}>${titles[step]}</button>`)}
    ${f.sign && html`<button class="btn ${f.signed && f.yes ? "go" : "quiet"}" type="button" data-sign="${s.id}"
      data-sign-approve="${f.yes ? "1" : "0"}">${f.signed && f.yes ? "Sign to decide" : "Sign a decision"}</button>`}</div>
    ${f.sign && f.signed && html`<p>Needs your password again. ${signatureRequirementText(s.record.request.esignRequirement)}</p>`}
    ${f.sign && f.yes && !f.signed && html`<p class="pro small">A dry run only records your choice. It does not count as a yes. If two different people must decide, you cannot say yes afterwards.</p>`}`;
}

function form(s, f) {
  const gate = s.screen === "gate", memory = s.screen === "memory";
  const reason = s.step !== "cancel" && !memory;
  const limit = gate ? 2000 : 1000, no = s.screen === "call" && s.step === "no"
    && /^(apr_|hook-)/.test(s.record.request.intentId); // the questions of an AI at work
  const prompt = gate ? ({ yes: "Why is this right?", no: "Why not?", change: "What should change?" })[s.step] : no ? "Why not, or what instead? The AI reads this." : s.screen === "call" && f.required === 1 && s.record.request.intentId?.startsWith("apr_") ? "A note (optional). The AI reads this." : "Your reason (optional)";
  return html`<form data-act="save" id="d-answer">
    <h2 data-result>${titles[s.step]}</h2>
    ${s.screen === "call" && s.step === "yes" && html`<p>${remaining(f)} ${f.requirement}</p><p>${f.after}</p>`}
    ${reason && html`<p>${gate ? "AMC needs your reason in writing. " : ""}${no ? "It also goes into the record with your name."
      : "Your reason goes into the record with your name."} Write no passwords here.</p>
      <label>${prompt}<textarea name="reason" id="why" rows="4" maxlength="${limit}" ${gate && html`required`}>${s.reason || ""}</textarea></label>
      <span class="small" id="d-count">${s.reason?.length || 0} of ${limit}</span>`}
    ${s.step === "cancel" && html`<p>This ends the question. It cannot be reopened.</p>`}
    ${memory && html`<p>${s.step === "reject" ? "Refusing removes the text. This cannot be undone." : f.after}</p>
      <label>Your password<input id="d-password" name="password" type="password" autocomplete="current-password" maxlength="4096" required></label>`}
    ${s.step === "dry" && html`<p>This does not start a preview or count as a yes.</p>`}
    ${s.refusal && html`<p role="alert">${s.refusal}</p>`}
    <div class="actions"><button class="btn go" id="d-save" type="submit" ${gate && !s.reason?.trim() && html`disabled`}>
      ${gate ? "Record my answer" : "Record decision"}</button>${btn("Go back", { act: "back", quiet: true })}</div></form>`;
}

function receipt(s) {
  const next = s.waiting && queue({ ...s, tab: "you" }).mine.find(q => q.id !== s.id);
  const mark = ["no", "reject", "cancel"].includes(s.result.step) || s.result.happened === "ended" ? "close"
    : s.screen !== "call" || s.result.happened === "ran" ? "check"
      : ["unclear", undefined].includes(s.result.happened) && !aiRequest(s.record?.request) ? "unknown" : "approvals";
  return html`<div class="d-stack" data-result><p class="d-mark">${ico(mark, 28)}</p>
    <h2>${s.result.title}</h2><p>${s.result.detail}</p>
    ${s.result.reason && html`<blockquote>${s.result.reason}</blockquote>`}
    ${s.result.receipt && html`<p class="small">Signed receipt ${s.result.receipt}</p>`}
    <div class="actions">${next ? btn("Next · " + next.title, { to: next.to, go: true }) : btn("Back to Approvals", { to: "./approvals", go: true })}
      ${s.screen === "memory" ? btn("Held memory", { to: "./memory?agent=" + encodeURIComponent(s.agent) }) : btn("See the record", { act: "reload" })}</div></div>`;
}

function pane(s, f) {
  if (s.result) return receipt(s);
  if (s.error) return html`<p data-result>${s.error}</p>
    ${s.retry && btn("Try the same answer again", { act: "retry" })}${btn("Open it again", { act: "reload" })}`;
  if (s.step && choices(s, f).includes(s.step)) return form(s, f);
  const votes = f.decisions?.filter(v => v.decision === "APPROVE_EXECUTE") || [];
  const pending = f.status === "PENDING";
  return html`<div class="d-clock"><h2>${pending ? f.question : closed[f.status] || "Decision record"}</h2>
    ${pending && html`<strong>${deadline(f.end, s.now)}</strong>`}
    <p class="soft">Asked ${when(f.created, s.now)}. ${f.end && html`Deadline ${when(f.end, s.now)}.`}</p>
    ${pending && f.end > f.created && html`<meter aria-label="Time left" max="${f.end - f.created}" value="${Math.max(0, f.end - s.now)}"></meter>`}</div>
    ${votes.map(v => html`<p class="d-seat">${face(v.username)}${v.standing ? onYes(v, s.now) : html`${v.username} said yes · ${when(v.ts ?? v.decisionTs, s.now)}`}</p>`)}
    ${pending && html`<p>${remaining(f)} ${f.requirement} ${s.screen !== "call" && reviewers(s.q, f, s.me.username)}</p>
    <dl class="d-facts"><div><dt>If you say yes</dt><dd>${f.after}</dd></div>
    <div><dt>If you say no</dt><dd>${f.deny || "The request ends."}</dd></div>
    <div><dt>If you do nothing</dt><dd>${f.idle || "It can expire without your answer."}</dd></div></dl>`}
    ${!pending && s.record?.sentence && html`<p>${s.record.sentence}</p>`}
    ${f.warning && html`<p>${f.warning}</p>`}
    ${controls(s, f)}`;
}

/** Nobody answered at this moment: the step ran on a yes for its whole chat. */
const onYes = ({ username, standing, ts, decisionTs }, now) => `On the yes of ${username} from ${clock(standing.since)}, for this chat · ${when(ts ?? decisionTs, now)}`;

export function decisionView(s) {
  if (s.signedOut) return html`<h1>You are signed out.</h1>`;
  const f = factsFor(s);
  const list = s.waiting && queue({ ...s, tab: "you" }).personal;
  const index = list?.findIndex(q => q.id === s.id);
  return html`<section id="app" data-appr="${s.id}"><div class="d-top">${btn("Approvals", { icon: "back", to: "./approvals", quiet: true })}
    ${index >= 0 && !s.result && html`<span class="small">${index + 1} of ${list.length} that wait for you</span>`}</div>
    <div class="d-grid"><div>${f.subject && html`<p class="soft">${f.subject}</p>`}<h1>${f.title}</h1>
    <div class="d-thing d-stack">${screens[s.screen][1](s, f)}
      ${f.decisions?.length > 0 && html`<section><h2>Answers on record</h2>
        ${f.decisions.map(v => html`<div class="d-record"><p>${v.standing ? onYes(v, s.now) : html`${v.username} ${vote(v.decision)} · ${when(v.ts ?? v.decisionTs, s.now)}`}</p>
          ${v.reason && !v.standing && html`<blockquote>${v.reason}</blockquote>`}</div>`)}</section>`}
    </div></div><section class="pane d-pane" data-lamp=".9">${pane(s, f)}</section></div></section>`;
}
