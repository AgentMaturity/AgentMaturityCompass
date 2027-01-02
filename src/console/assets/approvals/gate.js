import { reasonText } from "./refusals.js";
import { approveOffer } from "../a4View.js";
import { QUESTION_LABELS } from "../a4Questions.js";
import { planUrl, workspaceStop } from "../home/facts.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { ruleRow } from "../make/partQuestions.js";
import { answerWords } from "../make/planWords.js";
import { admin, changed, closed, digest, safeId, when } from "./facts.js";
import { readable } from "./call.js";
import { get, project } from "./read.js";

export async function readGate(route, base) {
  if (!safeId(route.projectId)) throw Object.assign(new Error(), { status: 404 });
  const url = project(route.projectId);
  const read = async path => (await get(url + path)).data;
  const head = await read("");
  const gate = (await read("/gates")).gates.find(g => g.gateId === route.id);
  if (!gate || gate.projectId !== route.projectId) throw Object.assign(new Error(), { status: 404 });
  const q = base.waiting.items.find(item => item.id === route.id && item.projectId === route.projectId);
  const readiness = await read("/readiness?stage=" + encodeURIComponent(gate.stage));
  const number = gate.revisionNo;
  const revision = number && gate.gate !== "policy" ? await read("/revisions/" + number + "/resolved").catch(() => null) : null;
  const trials = (await read("/trial/results").catch(() => null))?.items;
  const previous = (await read("/revisions").catch(() => null))?.revisions
    ?.filter(r => r.stage === gate.stage && r.revisionNo < number).sort((a,b) => b.revisionNo - a.revisionNo)[0];
  const changes = previous && (await read("/revisions/diff?from=" + previous.revisionNo + "&to=" + number).catch(() => null))?.changed;
  return { ...base, ...route, q, gate, readiness, head, revision, trials, previous, changes };
}

function hold(s, current) {
  const { gate: g, readiness: r, head, me, q } = s;
  if (g.status !== "PENDING") return closed[g.status] || "This review ended.";
  if (g.gate === "policy") return "Review the project’s approval rules in a terminal.";
  if (head.hold) return "This project is on hold. An owner can let it go on.";
  const reasons = r.allowed?.decide?.reasonCodes || [];
  if (!s.kill || !Array.isArray(s.kill.kills) || typeof s.kill.active !== "boolean" || q?.stopped || workspaceStop(s.kill) || reasons.includes("FREEZE_ACTIVE")) return "Work may be stopped. Check the project before you answer.";
  if (reasons.includes("resources.current")) return "A rule or file changed. Ask for a new version.";
  if (!Number.isFinite(g.expiresTs) || g.expiresTs - s.now < 60000) return "Less than a minute remains. Ask for a new request.";
  if (g.integrity?.bindingDigestValid !== true || g.integrity?.decisionsBound !== true || r.integrity?.valid !== true ||
    !digest(g.bindingDigest) || !digest(r.bindingDigest) || current?.gateId !== g.gateId || current?.status !== "PENDING" ||
    !Number.isSafeInteger(current.requestedSeq) || current.revisionNo !== g.revisionNo || head.revisionNo !== g.revisionNo ||
    head.projectId !== g.projectId || q?.kind !== "gate" || q.id !== g.gateId || q.projectId !== g.projectId || q.revisionNo !== g.revisionNo) return changed;
  if (admin(me) || me.thisComputer || !me.nativeCsrfToken || s.waiting?.person?.username !== me.username) return "Sign in as a person to decide.";
  if (q.you === "decided") return "You already decided this one.";
  return "";
}

export function gateFacts(s) {
  const { head, gate: g, readiness: r, me, q, revision } = s;
  const current = r.gates?.[g.gate];
  const warning = hold(s, current);
  const refused = !r.allowed?.decide?.allowed && reasonText(r.allowed?.decide?.reasonCodes);
  const no = !warning && r.allowed?.decide?.allowed === true && ["decide", "only_no"].includes(q.you);
  const change = !warning && r.allowed?.requestChanges?.allowed === true;
  const full = revision?.projectId === g.projectId && revision.revisionNo === g.revisionNo &&
    (!revision.stage || revision.stage === g.stage) && (!head.revision || head.revision.specDigest === revision.specDigest) &&
    digest(revision.specDigest) &&
    revision.specDigest === g.intent?.specDigest && revision.spec && Object.keys(revision.spec).length && readable(revision.spec) && readable(g.boundItems);
  const author = q?.askedBy?.you || g.requestedByKey?.endsWith(":" + me.userId);
  const yes = no && full && !author && q.you === "decide" && Array.isArray(g.excludedKeys) &&
    approveOffer(r.allowed.decide, { ...current, ...g }, r, me)?.allowed === true;
  const kind = g.gate === "completion" ? "Sign-off" : g.gate === "policy" ? "Approval rules" : g.stage === "adapt" ? "New rules" : "Plan";
  const failed = s.trials?.some(t => !t.earlierPack && t.revisionNo === g.revisionNo && t.status === "did-not-pass");
  const subject = q?.askedBy?.username;
  return { title: kind + " for " + head.name, question: g.gate === "completion" ? "Sign off this version?" :
    g.stage === "adapt" ? "Approve these rules?" : "Approve this plan?", subject: subject ? subject + " asked for this review." : "Project review",
    requirement: r.items?.some(item => item.id === "gate.required_reviews" && item.reasonCodes?.includes("role_vote:AUDITOR"))
      ? "An auditor still needs to say yes." : "",
    status: g.status, decisions: g.decisions, created: g.ts, end: g.expiresTs, required: g.quorum.required, received: g.quorum.approvals,
    yes, no, change, after: "An owner still has to carry out the next step. This answer alone puts nothing live.",
    deny: "This version ends for good.", warning: warning || refused || (!full ? "AMC cannot show this whole version. You cannot approve it here."
      : author ? "You asked for this review. Someone else must say yes." : !yes ? "Someone else must give this approval."
      : failed ? "At least one test did not pass for this version." : "A decision cannot be taken back.") };
}

function fields(spec) {
  return html`<dl class="d-facts">${Object.entries(spec).map(([key, value]) => html`<div>
    <dt>${QUESTION_LABELS[key]?.[0] || key}</dt><dd>${key === "answers" && value && typeof value === "object" ?
      fields(value) : html`<pre>${value === null ? "Not set" : JSON.stringify(value, null, 2)}</pre>`}</dd></div>`)}</dl>`;
}

function tests(s) {
  const status = { passed: "Passed", "did-not-pass": "Did not pass", unchecked: "Not checked", unfinished: "Unfinished", unavailable: "Unavailable" };
  return html`<article class="paper d-pad"><header class="d-ph"><h2>What the tests showed</h2></header>
    ${!s.trials ? "AMC could not show the tests for this project." : !s.trials.length ? "No tests are listed." :
      table(["Version", "Case", "Result"], s.trials.map(t => [t.revisionNo ?? "Unknown",
        html`${t.caseId} · ${when(t.createdTs, s.now)}${t.earlierPack && html`<p>Made with an earlier version of this pack</p>`}${t.sample && html`<p>Made-up data. No AI ran.</p>`}`,
        html`${status[t.status] || "Unknown"}${t.checks?.map(c => html`<p>${c.kind} · ${c.passed ? "Passed" : "Did not pass"}</p>`)}`]))}</article>`;
}

/** The answers of this version, each with its question, in the words of the plan page. */
function told({ gate: g, revision }) {
  const answers = Array.isArray(revision?.spec?.answers) ? revision.spec.answers : [];
  return answers.length > 0 && html`<dl class="d-facts">${answers.map(answer => {
    const row = g.stage === "adapt" ? ruleRow(answer) : null;
    return html`<div><dt>${row?.ask ?? QUESTION_LABELS[answer.questionId]?.[0] ?? answer.questionId}</dt><dd dir="auto">${row?.answer ?? answerWords(answer)}</dd></div>`;
  })}</dl>`;
}

export function gatePaper(s) {
  const { gate: g, head, revision } = s;
  const who = head.members?.find(m => m.principalKey === head.revision?.createdByKey), words = told(s);
  return html`<article class="paper d-pad d-stack">
    <header class="d-ph"><h2 dir="auto">${head.name}</h2>
    <p>Project version ${g.revisionNo}${who && head.revision.revisionNo === g.revisionNo && html` · Written by ${who.username} · ${when(head.revision.ts, s.now)}`}</p></header>
    ${words || g.gate !== "policy" && html`<p>AMC could not read the answers of this version. Open the plan to see them.</p>`}
    ${head.practiceActive && html`<p>This project is for practice.</p>`}
    ${g.gate === "policy" && safeId(g.projectId) && html`<code>amc a4 guide ${g.projectId}</code>`}
    <p class="small">A change needs a new version.</p>
    <details class="d-more"${!words && g.gate === "policy" && html` open`}><summary>Details for experts</summary>
      ${s.previous && html`<h3>Changes since version ${s.previous.revisionNo}</h3>
        ${!s.changes ? "AMC could not compare these versions." : !s.changes.length ? "No changes listed." :
          table(["What changed", "Before", "Now"], s.changes.map(c => [c.path, c.from ?? "Not set", c.to ?? "Not set"]))}`}
      ${revision?.spec && html`<h3>Everything in this version</h3>${fields(revision.spec)}`}
      ${g.boundItems?.length > 0 && html`<h3>What this review covers</h3><pre>${JSON.stringify(g.boundItems, null, 2)}</pre>`}</details></article>${tests(s)}
    ${btn("Open the plan", { to: planUrl(g) })}
    <div class="pro"><p>Request fingerprint ${g.bindingDigest}</p><p>Readiness fingerprint ${s.readiness.bindingDigest}</p>
    ${cmd("amc a4 list", "All projects")}${safeId(g.projectId) && cmd("amc a4 show " + g.projectId, "This project")}</div>`;
}
