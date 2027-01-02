import { html } from "../look/html.js";
import { aiRequest, clock, deadline, demo, number, planUrl, request, stamp, workspaceStop } from "../home/facts.js";

export const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const safeId = value => typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(value);
export const admin = me => me?.userId === "bootstrap-admin";
export const changed = "It changed while you were reading. Open it again.";
export const closed = {
  DENIED: "Someone said no.", QUORUM_MET: "Enough people said yes.", CANCELLED: "It was taken back.",
  EXPIRED: "Time is up.", CONSUMED: "The approval was used.", STALE: "This version was replaced.",
  CHANGES_REQUESTED: "Someone asked for a change.", HELD: "On hold.", READY: "Ready to save.",
  unavailable: "Unavailable.", UNAVAILABLE: "Unavailable.",
  CLOSED: "Closed.", accept: "Accepted.", reject: "Refused."
};
export const vote = decision => ({
  APPROVE_EXECUTE: "said yes", APPROVE_SIMULATE: "chose a dry run only", DENY: "said no",
  accept: "accepted the note", reject: "refused the note"
})[decision] || "answered";

export function outcome(answer) {
  if (typeof answer?.sentence === "string" && answer.sentence.trim()) return answer.sentence;
  if (answer?.happened === "unclear") return "AMC cannot confirm what happened. Check the record.";
  return ({
    simulated: "AMC only simulates it here, even after a yes.", refused: "AMC would refuse this action.",
    next_step: "Another step follows approval.", runs: "The action can run after approval."
  })[answer?.afterYes] || "AMC cannot say yet what happens after a yes.";
}

export function when(ts, now) {
  if (!(ts > 0 && Number.isFinite(new Date(ts).getTime()))) return "time unknown";
  return new Date(ts).toDateString() === new Date(now).toDateString() ? clock(ts) + " today" : stamp(ts);
}

export function remaining(q) {
  const n = q.required - q.received;
  if (!Number.isInteger(n) || n <= 0 || !q.required) return "";
  if (!q.received) return q.required === 1 ? "One yes is enough." : number(n) + " people must say yes.";
  return number(n) + (n === 1 ? " more person" : " more people") + " must say yes.";
}

// The waiting list already applied the current rule and excluded earlier voters.
export const starterListed = (q, me) => q?.kind === "call" && q.you === "decide" && q.askedBy?.you === true &&
  q.required === 1 && q.received === 0 && Array.isArray(q.canDecide) && q.canDecide.includes(me.username);

export function reviewers(q, counts = q, reader) {
  const names = q?.canDecide;
  const count = Array.isArray(names) ? names.length : names;
  if (!Number.isSafeInteger(count) || count < 0 || q.you === "unknown") return "";
  const short = q.kind === "call" && count < counts.required - counts.received && !counts.after?.includes("Too few people");
  const note = short ? " Too few people here may say yes, so it cannot run yet. Invite someone." : "";
  if (count && Array.isArray(names)) {
    const people = names.filter(name => name !== reader).map(name => html`<bdi>${name}</bdi>`);
    if (names.includes(reader)) people.unshift("You");
    return html`${people.map((name, i) => html`${i ? i === people.length - 1 ? " and " : ", " : ""}${name}`)} can decide.${note}`;
  }
  const who = !count ? "Nobody here can decide."
    : number(count) + (count === 1 ? " person" : " people") + " can decide.";
  return who + note;
}

export const activation = q => q.toolName === "catalog.plan.activate" && q.kind !== "other";
export function rowFacts(q, now, plans = {}, reader) {
  const r = request(q);
  const id = encodeURIComponent(q.id);
  const name = q.projectName || q.agentName || q.agentId;
  const end = closed[q.status];
  let { title, to, button } = r;
  if (aiRequest(q)) {
    button = "Read the request";
  } else if (q.kind === "memory") {
    title = "A note from a run of " + name;
    to += q.status ? "" : "&item=" + id;
  } else if (q.kind === "gate") {
    const kind = { direction: "Plan", completion: "Sign-off", policy: "Approval rules" }[q.gate] || "Review";
    title = kind + " for " + name;
    // An open question about a plan leads to the plan itself: it says in words what is asked, with the same answers beside it.
    if (q.gate === "policy" || end) to = "./approvals?project=" + encodeURIComponent(q.projectId) + "&gate=" + id;
  } else if (activation(q) && q.status === "PENDING") {
    const verified = plans[q.id] === q.projectId && q.projectId;
    button = verified ? "Review plan and storage" : "Check the current plan";
    to = verified ? planUrl({ ...q, stage: "adapt" }) + "&card=activation&review=" + id : "./fleet";
  } else if (q.kind === "step") {
    to = q.projectId ? planUrl(q) : "./fleet";
    button = "Open the project";
  } else if (q.kind === "call" && q.you === "decide" && !q.stopped) button = "See the call to decide";
  const times = [q.createdTs && "Asked " + when(q.createdTs, now) + ".", q.expiresTs && !end && "Ends " + when(q.expiresTs, now) + "."];
  return { ...r, title, to, button: end ? "Take a look" : button, left: end || deadline(q.expiresTs, now),
    times: times.filter(Boolean).join(" "), note: end ? "" : [q.askedBy?.you && q.kind !== "memory" && "You asked for this.",
      q.kind === "call" && q.you === "decide" && !q.stopped ? outcome(q) : r.note].filter(Boolean).join(" "),
    people: end ? "" : html`${remaining(q)} ${reviewers(q, q, reader)}` };
}

const sources = { approvals: "approval requests", projects: "plans", evidence: "requests for evidence", memory: "notes" };
function warnings(waiting, limits) {
  const notes = [];
  for (const [source, label] of Object.entries(sources)) {
    const state = waiting?.sources?.[source];
    if (state === "ok" || state === "off") continue;
    if (state === "not_allowed") limits.push("Your role cannot see " + label + ".");
    else notes.push("AMC could not check all the " + label + ".");
  }
  for (const p of waiting?.problems ?? []) {
    const who = p.agentId || p.projectId;
    if (who) notes.push("Check the " + (sources[p.source] || "records") + " for " + who + ".");
  }
  if (waiting?.truncated) notes.push("Only the newest " + waiting.items.length + " are shown.");
  return [...new Set(notes)];
}

/** The first words of a call for its card. A change to a file starts with marks that only a program reads: the card skips them.
 *  Why AMC could not read a command is a detail for Pro, and the whole request shows it there (callLines in call.js). */
export function previewOf(lines) {
  const change = /^(?:New file|Change to): /.test(lines[0]), command = lines[0]?.startsWith("Command: ");
  return lines.filter((line, i) => !(change && (i === 1 || i === 2 || line.startsWith("@@ "))))
    .map((line) => (command ? line.replace(/^(AMC could not read this command) \(.+\), so /, "$1, so ") : line)).join("\n").slice(0, 450);
}

const groupSize = 50;
export function queue({ waiting, me, now, tab, plans = {}, kill = {}, agent = "", group = 0 }) {
  const limits = [], notes = warnings(waiting, limits);
  if (kill === null) notes.push("AMC could not check whether work is stopped.");
  const all = agent ? waiting.items.filter(q => q.agentId === agent) : waiting.items;
  const stopped = Boolean(workspaceStop(kill));
  const person = !demo(me) && !admin(me) && waiting.person?.username === me?.username && !!me?.username;
  const mine = [], rest = [];
  for (const q of all) {
    const held = q.stopped || ((stopped || kill === null) && ["call", "gate", "step"].includes(q.kind));
    if (person && !closed[q.status] && q.you === "decide" && (!q.askedBy?.you || starterListed(q, me)) && !held && (q.expiresTs === null || q.expiresTs > now)) mine.push(q);
    else rest.push(q);
  }
  mine.sort((a, b) => (a.expiresTs ?? Infinity) - (b.expiresTs ?? Infinity));
  const n = mine.length;
  const open = all.filter(q => !closed[q.status]).length;
  let title = n ? number(n) + (n === 1 ? " thing needs you." : " things need you.")
    : stopped ? "Agents are stopped." : notes.length || !person ? "What AMC could read." : open ? "Waiting for others." : "Nothing waits for you.";
  if (tab === "asked") title = open ? "You wait for " + (open === 1 ? "one answer." : open + " answers.") : "What you asked.";
  if (tab === "decided") title = "What you decided.";
  if (!person) notes.push(admin(me) ? "Sign in as a person to say yes." : "AMC could not check whose turn it is.");
  else if (!me.roles.some(role => ["APPROVER", "OWNER", "AUDITOR"].includes(role))) notes.push("You can read this list. An approver decides.");
  // Rank the whole list, but format dates, names and links only for what is on the page.
  const last = Math.max(0, Math.ceil(all.length / groupSize) - 1);
  const current = Math.min(last, Math.max(0, group));
  const start = current * groupSize, end = Math.min(all.length, start + groupSize);
  const ordered = tab === "you" ? mine.concat(rest) : all;
  const rows = ordered.slice(start, end).map(q => rowFacts(q, now, plans, person ? me.username : undefined));
  const split = Math.max(0, n - start);
  return { mine: rows.slice(0, split), rest: rows.slice(split), all: rows, title, notes, limits, stopped, personal: mine,
    group: current, last, range: (start + 1) + "–" + end + " of " + all.length };
}
