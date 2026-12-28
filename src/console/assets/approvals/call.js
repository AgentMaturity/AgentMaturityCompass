import { callTitle } from "../chat/workFacts.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { plainCode } from "../plainError.js";
import { aiPaper } from "../make/switchView.js";
import { aiRequest, clock, demo, planUrl, workspaceStop } from "../home/facts.js";
import { reasonText } from "./refusals.js";
import { offersApprove } from "../approvalCallView.js";
import { activation, admin, changed, closed, digest, outcome, reviewers, rowFacts, safeId, starterListed } from "./facts.js";

// Studio rejects invisible text in an approval name. Keep the same exclusions for a displayed decision.
const visible = text => typeof text === "string" &&
  !/[\p{Cf}\p{Zl}\p{Zp}\p{Zs}\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u.test(text.replaceAll(" ", "")) &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/g, ""));
const hasText = text => visible(text) && !!text.trim();
const readable = value => {
  if (typeof value === "string") return visible(value) && !value.includes(" more characters not shown)");
  return value === null || typeof value !== "object" || Object.entries(value).every(([k,v]) => visible(k) && readable(v));
};
export { readable };

// Hash the server's canonical text, then draw only the paper parsed from those same bytes.
export async function checkedAiPaper({ request, call }) {
  if (!aiRequest(request) || !digest(call?.digest) || call.digest !== request.boundHashes?.intentHash ||
      typeof call.aiReview !== "string") return null;
  try {
    const bytes = new TextEncoder().encode(call.aiReview);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (Array.from(hash, n => n.toString(16).padStart(2, "0")).join("") !== call.digest) return null;
    const { paper, askedBy, initiator } = JSON.parse(call.aiReview);
    if (initiator !== request.initiator || !hasText(askedBy) || !hasText(paper.title) || !hasText(paper.place) ||
        ![paper.ais, paper.added, paper.changed, paper.removedNames].every(Array.isArray) ||
        !paper.ais.length || !paper.ais.every(ai => hasText(ai.name) && hasText(ai.place)) || !readable(paper)) return null;
    return { ...paper, askedBy, digest: call.digest };
  } catch { return null; }
}

function destination(s, r) {
  const q = s.q;
  if (activation(r) && (q?.kind === "step" || r.planReview === "project")) {
    if (q?.projectId) return rowFacts(q, s.now, s.plans);
    return { button: "Check the current plan", to: "./fleet" };
  }
  if (q?.kind === "step" || /^(a4-|catalog-refresh-|resolve:)/.test(r.intentId))
    return { button: "Open the project", to: q?.projectId ? planUrl(q) : "./fleet" };
  if (r.toolName === "audit.request.fulfill") return { button: "Open requests for evidence", to: "./auditRequests" };
}

function incomplete(call, copy, r, binding, status, checked) {
  if (aiRequest(r)) {
    if (!checked) return call?.unavailable || (call?.withheld ? "AMC withheld this list because it may contain a secret." :
      "AMC could not check this list. Open the request again.");
    if (status !== "PENDING") return "";
  }
  if (status !== "PENDING" && call?.unavailable) return "";
  if (!call) return "Your role sees the request, not what is in it.";
  if (call.withheld) return "This looks like it contains a secret. AMC has withheld the call.";
  if (call.unavailable) return call.unavailable;
  const expected = r.authorizationIntent?.argumentsDigest ?? r.boundHashes?.intentHash;
  if (!offersApprove({ call }) || call.complete !== true || !digest(call.digest) || (expected && expected !== call.digest)
    || !hasText(call.title) || !hasText(call.folder) || !Array.isArray(call.lines) || !call.lines.some(hasText)
    || !call.lines.every(visible) || !readable(call)) return "Part of this call is missing or unreadable. You cannot approve it here.";
  if (r.toolName === "audit.binder.export" && (!copy || copy.requestDigestSha256 !== binding || !Array.isArray(copy.papers)
    || !copy.papers.length || !copy.externalShare || !digest(copy.digest) || !readable(copy))) return "AMC cannot show the exact copy for sharing. Open the report to check it.";
  return "";
}

/** Of a step of a chat the person knows where to go on. */
const late = (r) => r.intentId?.startsWith("apr_") ? "Time is up, so this step did not run. In the chat, ask the AI to try it once more." : "Time is up. It must be asked again.";

function blocked(s, r) {
  const { record, q, me, kill, now } = s;
  if (record.requestIntegrity?.valid !== true || record.chainIntegrity?.valid !== true) return "AMC could not check this request and its answers.";
  if (record.contextIntegrity?.valid !== true) return "The rules changed since this was asked. It must be asked again.";
  if (record.status === "EXPIRED") return late(r);
  if (record.status !== "PENDING") return closed[record.status] || "This request is closed.";
  if (!(r.expiresTs > now)) return late(r);
  if (!digest(record.requestBindingDigestSha256) || !q || q.id !== s.id || q.agentId !== r.agentId ||
      q.status !== "PENDING" || q.createdTs !== r.createdTs || q.expiresTs !== r.expiresTs || r.approvalRequestId !== s.id) return changed;
  if (!kill || !Array.isArray(kill.kills) || typeof kill.active !== "boolean") return "AMC could not check whether work is stopped.";
  if (workspaceStop(kill) || q.stopped) return "Work is stopped. Answer after the agents run again.";
  if (q.you === "terminal" || r.toolName === "amc.vault.dsar.erase") return "Decide this request in a terminal.";
  if (demo(me) || me.thisComputer) return "Sign in to decide for real.";
  if (!admin(me) && (!me.nativeCsrfToken || s.waiting?.person?.username !== me.username)) return "Sign in again and reopen this request.";
  if (!["decide", "only_no", "decided"].includes(q.you) || (!admin(me) && !r.rolesAllowed?.some(role =>
    ["APPROVER", "AUDITOR", "OWNER"].includes(role) && q.rolesAllowed?.includes(role) && me.roles.includes(role))))
    return "Your role may not decide this kind of action.";
  return "";
}

export function callFacts(s) {
  const { record, q, me } = s;
  const { request: r, call, requestBindingDigestSha256: binding } = record;
  const link = destination(s, r);
  const hold = blocked(s, r);
  const mine = q?.askedBy?.you || [me.userId, me.username].includes(r.initiator?.replace(/^(LOCAL_USER|WORKSPACE_ROUTER):/, ""));
  const starter = starterListed(q, me) && r.requireDistinctUsers === false && r.requiredApprovals === 1 &&
    record.quorum?.required === 1 && record.quorum.received === 0;
  const canWithdraw = me.roles.includes("OWNER") || r.initiator === me.userId ||
    r.initiator?.endsWith(":" + me.userId) || (q?.askedBy?.you && r.initiator?.startsWith("sha256-16:"));
  const ai = aiRequest(r);
  const checked = ai && s.aiPaper?.digest && s.aiPaper.digest === r.boundHashes?.intentHash && call?.digest === s.aiPaper.digest;
  const missing = incomplete(call, s.copy, r, binding, record.status, checked);
  const note = reasonText(q?.why) || (admin(me) ? "Sign in as a person to say yes." : mine && !starter ? "You started this work. Someone else must say yes."
    : q?.you === "decided" ? "You already answered. Another reviewer needs to decide."
    : q?.you !== "decide" ? "Someone else must say yes." : missing);
  const no = !hold && !link && (!ai || !missing);
  const yes = no && !note && q?.you === "decide" && ["call", "other"].includes(q.kind);
  const sign = no && !admin(me);
  const signed = q?.needsSignature || r.esignRequirement?.decisions?.includes("APPROVE_EXECUTE");
  const after = ai ? "Once enough people say yes, an owner can use the new list under House rules." : outcome(record.sentence || record.happened || record.afterYes !== undefined ? record : q);
  const people = reviewers(q, { ...record.quorum, after }, me.username);
  const agent = q?.agentName || r.agentId;
  const title = ai ? (checked ? s.aiPaper.title : q?.summary || "Change the AIs allowed here")
    : r.toolName ? callTitle(agent, q?.toolWords ?? r.toolName) : call?.title || "One request";
  return { title, subject: "",
    requirement: html`${people} ${call?.paper?.kind === "message" || (Array.isArray(call?.paper) && call.paper[0]?.kind === "message")
      ? "A sent message cannot be taken back." : ""}`,
    question: ai ? "Allow this list?" : "Allow this action?", warning: hold || (ai && note === missing ? "" : note), missing, yes, no, sign, signed, link,
    cancel: (!ai || !missing) && !link && record.status === "PENDING" && q?.status === "PENDING" && q.id === s.id && !demo(me) && !me.thisComputer &&
      (admin(me) || canWithdraw) && (admin(me) || me.nativeCsrfToken && s.waiting?.person?.username === me.username),
    after, decisions: record.decisions, status: record.status,
    required: record.quorum?.required, received: record.quorum?.received, created: r.createdTs, end: r.expiresTs };
}

const span = ms => ms < 1000 ? "less than a second" : ms % 60000 || ms < 120000 ? count(Math.ceil(ms / 1000), "second") : count(ms / 60000, "minute");
const count = (n, word) => n + " " + word + (n === 1 ? "" : "s");

/** What the call does, in AMC's own sentences. A line of package.json in it is text of the project and stays text. */
function inWords(call) {
  if (!Array.isArray(call?.plain) || !call.plain.length || !call.plain.every(hasText)) return "";
  return html`<ul class="d-plain">${call.plain.map(words => html`<li>${words.startsWith("Careful: ") ? html`<strong>${words}</strong>` : words}</li>`)}</ul>`;
}

/** The lines of the call as AMC wrote them. Why AMC could not read a command is a line for Pro, because AMC's own sentences
 *  above say already that it could not. After "Command: " every line of the AI stands behind a heading or a margin, so none
 *  of them can look like this one. */
function callLines({ lines, plain }, tool) {
  const said = tool === "bash" && plain?.length > 0 && lines[0]?.startsWith("Command: ");
  return lines.map((text, i) => {
    const line = (i ? "\n" : "") + text;
    return said && text.startsWith("AMC could not read this command") ? html`<span class="pro">${line}</span>` : line;
  });
}

function paper(p, i, all) {
  if (!p || !["message", "file", "change", "command", "web"].includes(p.kind)) return "";
  const head = {
    message: ["Message", p.to, p.subject], file: ["New file", p.path], change: ["Change to", p.path],
    command: ["Command", p.folder === "." ? "In this folder" : p.folder], web: [p.reads ? "Web page" : p.method, p.address]
  }[p.kind];
  if (!head.every(hasText)) return "";
  if (p.kind === "change" ? ![p.removed, p.added].every(lines => Array.isArray(lines) && lines.every(visible))
    : p.kind === "web" ? !visible(p.text) : !hasText(p.line ?? p.text)) return "";
  if (p.said !== undefined && !hasText(p.said) || p.reads !== undefined && !hasText(p.reads)) return "";
  return html`<article class="paper"><header class="d-to d-text"><span>${head[0]}${all.length > 1 && ` ${i + 1} of ${all.length}`}</span>
    <strong>${head[1]}</strong>${head[2]}</header>
    ${p.kind === "change" ? html`<pre><del>${p.removed.join("\n")}</del></pre><pre><ins>${p.added.join("\n")}</ins></pre>`
      : (p.line ?? p.text) && html`<div class="d-text">${p.line ?? p.text}</div>`}
    ${p.said && html`<p>The AI wrote: ${p.said}</p>`}${p.reads && html`<p>${p.reads}</p>`}
    ${Number.isInteger(p.stopsAfterMs) && html`<p>AMC stops it after ${span(p.stopsAfterMs)} at the latest.</p>`}</article>`;
}

/** Where the step works. A chat that works in a copy of the folder changes files only there. */
function place(folder) {
  const copy = folder.startsWith(".agents/copies/") && folder.slice(folder.lastIndexOf("/") + 1);
  return folder === "." ? "It works in the folder of this workspace." : copy ? `It works in ${copy}, a copy of the folder.` : html`Working folder <code class="approval-folder">${folder}</code>`;
}

export function callPaper(s, facts, fold = false) {
  const { request: r, call } = s.record;
  if (aiRequest(r)) return html`<div class="approval-call d-letters">
    ${facts.missing ? html`<p>${facts.missing}</p>` : html`<p><bdi>${s.aiPaper.askedBy}</bdi> asked to change the list.</p>
      ${aiPaper(s.aiPaper)}<p class="pro">Request fingerprint ${s.record.requestBindingDigestSha256}</p>`}
    <a class="link" href="./house-rules#allowed-ais">Open House rules</a></div>`;
  const rules = s.rules?.agentId === r.agentId ? s.rules : null;
  const kind = Array.isArray(rules?.outcomes) && rules.outcomes.find(item => item?.actionClass === r.actionClass);
  const shown = call && !call.withheld && !call.unavailable && Array.isArray(call.lines);
  const papers = shown && call.paper ? [call.paper].flat() : [];
  const readablePapers = papers.map(paper);
  const compact = fold && !facts.missing && call?.complete && readablePapers.length && readablePapers.every(Boolean);
  const exact = html`<article class="paper"><header class="d-to"><h2>${!fold && shown && call.complete && !facts.missing && "The exact call · "}${s.q?.toolWords || r.toolName || "Requested action"}</h2>
      <span>${plainCode(r.actionClass)}</span><span class="pro">Approval risk · ${r.riskTier || "unknown"}</span></header>
      ${shown && html`<p>${place(call.folder)}</p>
        <pre class="approval-call-lines"><code>${callLines(call, r.toolName)}</code></pre>`}
      ${facts.missing && html`<p>${facts.missing}</p>`}
    </article>`;
  return html`<div class="approval-call d-letters">
    ${shown && inWords(call)}
    ${shown && call.adjusted && html`<p>${call.adjusted}</p>`}
    ${hasText(s.record.earlierNo?.by) && html`<p><strong>${s.record.earlierNo.by === s.me?.username ? "You" : s.record.earlierNo.by} said no to this same step at ${clock(s.record.earlierNo.at)}.</strong></p>`}
    ${hasText(s.earlier) && html`<p>${s.earlier}</p>`}
    ${papers.length > 1 && html`<p>Read all ${papers.length} parts before you answer.</p>`}
    ${readablePapers}
    ${s.result?.step === "yes" && s.result.happened === "waiting" && s.record.status === "PENDING" && html`<p>Another reviewer needs to decide.</p>`}
    ${compact ? html`<details><summary>The exact call</summary>${exact}</details>` : exact}
    ${s.record.status !== "PENDING" && html`<p>This request is closed. The record shows what happened.</p>`}
    ${Array.isArray(s.copy?.papers) && s.copy.requestDigestSha256 === s.record.requestBindingDigestSha256 && html`<article class="paper"><h2>Copy for sharing</h2>
      ${s.copy.papers.map(p => html`<pre>${JSON.stringify(p, null, 2)}</pre>`)}<p>Fingerprint ${s.copy.digest}</p></article>`}
    ${facts.link && btn(facts.link.button, { to: facts.link.to, go: true })}
    ${rules?.canSwitchOn === true && s.me.roles.includes("OWNER") && btn("Review workspace rules", { to: "./agent-rules?agent=" + encodeURIComponent(r.agentId) })}
    <div class="pro"><p>${r.toolName} · ${r.actionClass} · Approvals required for this request · ${facts.required ?? "unknown"}</p>
    ${Number.isInteger(kind?.peopleNeeded) && Number.isInteger(kind?.peopleHere) && html`<p>General rule for this kind of action · ${kind.peopleNeeded} needed · ${kind.peopleHere} with a matching role. This request can have different limits.</p>`}
    <p>Request fingerprint ${s.record.requestBindingDigestSha256 || "unavailable"}</p>
    ${call?.digest && html`<p>Arguments fingerprint ${call.digest}</p>`}
    ${safeId(s.id) && safeId(r.agentId) && cmd("amc approvals show " + s.id + " --agent " + r.agentId, "Read the request in a terminal")}</div>
    </div>`;
}
