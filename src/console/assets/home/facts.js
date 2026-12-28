import { clock, stamp } from "../look/dates.js";
import { asksLine } from "../chat/handed.js";
import { callTitle } from "../chat/workFacts.js";
import { canCreate, isOwner } from "../a4Who.js";
import { shownAs } from "../look/kit.js";
import { QUARTERS } from "../look/parts/dial.js";

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export function greetingName(me, note) {
  const shown = shownAs(me).name;
  if (shown) return shown;
  const line = note?.on && note.allowed !== false && !note.damaged && Array.isArray(note.lines)
    && note.lines.findLast(l => l?.kind === "name" && l.on && typeof l.text === "string" && l.text.trim());
  if (line) {
    const name = line.text.trim().replace(/^Call me\s+/i, "").replace(/\.$/, "").trim();
    if (name) return name;
  }
  const name = me?.fullName?.trim().split(/\s+/)[0] || me?.username || "";
  return me?.thisComputer || /^(owner|admin|user|operator|viewer|auditor|local|demo|test|root|amc|me)$/i.test(name) ? "" : name;
}

export const number = n => ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][n] ?? String(n);
export { clock, stamp };
export const demo = me => me?.userId === "local-demo";
export const owner = me => isOwner(me) && !demo(me) && !me.thisComputer;
export const builder = s => !demo(s.me) && !s.me.thisComputer && !s.offline && canCreate(s.me, s.options) && Array.isArray(s.projects?.projects);
export const agentUrl = id => "./agent?agent=" + encodeURIComponent(id);
export const planUrl = p => `./a4Project?project=${encodeURIComponent(p.projectId)}${p.stage ? "&stage=" + encodeURIComponent(p.stage) : ""}`;
export const workspaceStop = kill => kill?.unverifiable > 0 || (kill?.active && !kill.kills?.length) || (kill?.active && kill.kills?.find(k => k.scope.kind === "workspace"));
export const projects = s => s.projects?.projects?.filter(p => p.stage !== "retired") ?? [];

export function records(ts, now) {
  if (ts === null) return "No record yet";
  if (!Number.isFinite(ts)) return "Last record time unknown";
  const minutes = Math.floor((now - ts) / 60000);
  if (minutes < 0) return "Last record is ahead of this clock";
  if (minutes === 0) return "Last record just now";
  if (minutes >= 1440) return "Last record on " + stamp(ts);
  return `Last record ${minutes < 60 ? count(minutes, "minute") : count(Math.floor(minutes / 60), "hour")} ago`;
}

export function deadline(ts, now) {
  if (!Number.isFinite(ts)) return "No end time given";
  const left = Math.ceil((ts - now) / 60000);
  if (left <= 0) return "Time is up";
  return (left >= 1440 ? count(Math.floor(left / 1440), "day")
    : left >= 60 ? count(Math.floor(left / 60), "hour") : count(left, "minute")) + " left";
}

export function cost(bucket) {
  if (!bucket) return "Cost is not known";
  if (bucket.requests === 0) return "No calls counted";
  if (!Number.isFinite(bucket.usd)) return "No price reported";
  const partial = bucket.unknownRequests ? ` and ${count(bucket.unknownRequests, "call")} without a price` : "";
  return (bucket.usd > 0 && bucket.usd < 0.01 ? "Under $0.01" : "$" + bucket.usd.toFixed(2)) + partial;
}

export const aiRequest = q => q?.toolName === "residency.allowed-ais";

export function request(q) {
  const name = q.projectName || q.agentName || q.agentId;
  const agent = encodeURIComponent(q.agentId);
  const details = {
    memory: [`${name} wants to remember something`, `./memory?agent=${agent}`, "memory"],
    evidence: [`A request for evidence from ${name}`, "./auditRequests", "evidence"],
    call: [aiRequest(q) ? q.summary || "Change the AIs allowed here" : callTitle(name, q.toolWords ?? q.toolName), `./approvals?agent=${agent}&approval=${encodeURIComponent(q.id)}`, "toolbox"]
  };
  const [title, to, icon] = q.projectId ? [`${name} needs a review`, planUrl(q), "file"]
    : details[q.kind] ?? [`A request from ${name}`, `./approvals?agent=${agent}&approval=${encodeURIComponent(q.id)}`, "approvals"];
  const state = { terminal: "Decide in the terminal.", decided: "You already answered.", only_no: "You cannot say yes.",
    no_role: "Someone else decides.", blocked: "This request is on hold.", unknown: "AMC cannot tell whose turn it is." };
  const effect = { simulated: "AMC only simulates it here.", next_step: "Another step follows approval.",
    refused: "AMC would refuse this action.", runs: "The action can run after approval." };
  const votes = q.required > 0 ? `${q.received} of ${q.required} approvals recorded.` : "";
  const note = q.stopped ? "This agent is stopped." : state[q.you] || effect[q.afterYes] || "";
  return { ...q, title, to, icon, votes, note, button: q.you === "decide" && !q.stopped ? "Read it and decide" : "Read the request" };
}

const sourceNames = { approvals: "requests", projects: "plans", evidence: "requests for evidence", memory: "notes" };

function decisions(s) {
  const list = Array.isArray(s.waiting?.items) ? s.waiting.items.map(request) : [];
  const person = s.waiting?.person && s.me?.userId !== "bootstrap-admin";
  const expired = q => Number.isFinite(q.expiresTs) && q.expiresTs <= s.now;
  const mine = list.filter(q => person && q.you === "decide" && !q.stopped && !expired(q));
  const notes = list.some(expired) ? ["A deadline has passed. Look again to check what still needs you."] : [];
  const missing = Object.keys(sourceNames).filter(k => !["ok", "not_allowed", "off"].includes(s.waiting?.sources?.[k]));
  if (s.waiting?.truncated) notes.push("Only part of the request list is shown.");
  if (!Array.isArray(s.waiting?.items)) notes.push("AMC could not check what waits for you.");
  else for (const k of missing) notes.push(`AMC could not check all the ${sourceNames[k]}.`);
  const unknown = list.filter(q => q.you === "unknown").length;
  const terminal = list.filter(q => q.you === "terminal").length;
  if (unknown) notes.push(`For ${count(unknown, "request")} AMC cannot tell whose turn it is.`);
  if (terminal) notes.push(`${count(terminal, "request")} to decide in the terminal.`);
  if (!person && s.waiting) notes.push("Sign in as a person to answer requests.");
  const first = mine[0];
  return { notes, first, list, rest: [...mine.slice(1), ...list.filter(q => !mine.includes(q))],
    incomplete: !!missing.length || !Array.isArray(s.waiting?.items) || !!s.waiting.truncated, partial: !!missing.length || !!unknown || list.some(expired), person, n: mine.length };
}

export function carry(row) {
  return row?.gates?.direction?.status === "QUORUM_MET" && row.allowed?.progress?.allowed && row.allowed?.build?.allowed && !row.hold;
}

/** The server says it (a4Deploy.ts, worksHere): this agent works here, for whoever asks it in Chat, and what is left needs other people or a server. */
export const worksHere = row => row?.worksHere === true && !row.hold;
export const chatWith = id => `./chat?agent=${encodeURIComponent(id)}&chat=new`;

/** Does the plan need a new version, because a rule or a file is another one now? Switching any rules on in the workspace moves the journal's
 *  head: an agent that works here goes on under the rules that count now. While a part still asks, the next answer makes the new version. */
export function outdated(row) {
  const moved = row?.blockers?.find(b => b.id === "resources.current" && b.reasonCodes?.includes("RESOURCE_DRIFTED"))?.reasonCodes;
  return Boolean(moved) && !(worksHere(row) ? moved.every(c => c === "RESOURCE_DRIFTED" || c === "plan.journalEntrySha256")
    : row.step === "asked" && row.blockers.some(b => b.id === "ask_complete"));
}

/** What an agent on its way needs from the person who makes it. Empty: other people go on, or AMC cannot tell. */
export function nextFor(row, project, me) {
  const makes = project?.members?.some(m => m.authSource === "LOCAL_USER" && m.username === me?.username &&
    m.roles?.some(role => role === "owner" || role === "builder"));
  if (!makes || !row || row.hold || worksHere(row)) return "";
  if (outdated(row)) return "Make a new version";
  const gate = row.gates?.completion ?? row.gates?.direction;
  if (gate?.status === "DENIED" || gate?.status === "CHANGES_REQUESTED") return "Read why somebody said no";
  if (gate?.status === "EXPIRED") return "Ask again. Nobody answered in time";
  if (gate?.status === "PENDING") return "";
  if (gate?.status === "QUORUM_MET") return row.gates.completion ? `Finish ${QUARTERS[["aspire", "assemble", "adapt", "activate"].indexOf(project.stage)]}` : "";
  const open = row.blockers?.find(b => b.id === "ask_complete")?.reasonCodes?.filter(code => /^ANSWER_(MISSING|STALE):/.test(code)) ?? [];
  if (open.length) return `Answer ${count(open.length, "question")}`;
  if (row.step === "proposed") return row.allowed?.requestGate?.reasonCodes?.includes("plan_unresolved") ? "Its rules need one more answer" : "Ask for approval";
  return { asked: "See what AMC understood", understood: "Ask for approval", explained: "Ask for approval",
    built: "Look at the work", reviewed: "Ask for the sign-off" }[row.step] ?? "";
}

// Sign-in and setup also write records for default. A completed turn can follow a sealed practice turn.
export function hasWork(s, id = s.id ?? "default") {
  if (s.tasks?.tasks?.some(t => t.agentId === id && !t.trial && t.provider && t.provider !== "stub" &&
      t.turnEndReason === "complete" && !t.failure && t.state !== "failed")) return true;
  const a = s.setup?.activation;
  const proof = a?.milestones?.find(m => m.id === "observed_action" && m.status === "COMPLETE")?.evidence;
  return a?.integrity?.valid === true && (a.agentId ?? s.id ?? "default") === id &&
    (proof?.standIn === false || ["gateway", "hook", "toolhub"].includes(proof?.source));
}

export const connected = row => row.watchedRuns > 0 || row.hooks?.length > 0;

/** The chats of the person on this page, first the ones that wait for an answer. */
export function chatsHere(s) {
  const chats = s.tasks?.tasks?.filter(t => !t.trial && !t.archived && t.agentId === s.id) ?? [];
  return [...chats.filter(asksLine), ...chats.filter(t => !asksLine(t))];
}

export function day(s) {
  const d = decisions(s);
  const result = (kind, title, extra = {}) => ({ ...d, kind, title, ...extra });
  if (workspaceStop(s.kill)) return result("stop", "Find out what went wrong.");
  if (s.offline || s.busy) return result("partial", "Check what’s waiting.");
  if (d.n) return result("busy", (d.incomplete ? "At least " + d.n : number(d.n)) + (d.n === 1 ? " thing needs you." : " things need you."));
  const step = owner(s.me) && s.inbox?.items?.find(row => carry(row) && projects(s).some(p => p.projectId === row.projectId));
  if (step) return result("step", "One step is ready for you.", { step });
  if (demo(s.me)) return result("first", s.me.a4Preview ? "Try the example." : "Your workspace");
  if (d.incomplete || typeof s.kill?.active !== "boolean" || !Array.isArray(s.kill.kills) ||
      !Array.isArray(s.projects?.projects) || !Array.isArray(s.inventory?.agents) ||
      !Array.isArray(s.inventory.unregistered) || s.inbox === null ||
      (s.page === "home" && !Array.isArray(s.inbox?.items))) return result("partial", "Check what’s waiting.");
  if (!d.person) return result("partial", d.list.length === 1 ? "1 request is open." : `${d.list.length} requests are open.`);
  if (d.partial) return result("partial", "Check what’s waiting.");
  const steps = projects(s).flatMap(p => {
    const text = nextFor(s.inbox?.items?.find(row => row.projectId === p.projectId), p, s.me);
    return text ? [{ name: p.name, text, part: p.stage, to: planUrl(p) }] : [];
  });
  const asking = chatsHere(s).filter(asksLine).length;
  if (asking) return result("quiet", `${number(asking)} chat${asking === 1 ? " waits" : "s wait"} for you.`, { steps });
  if (!d.list.length && !s.kill.active && s.inventory?.lastSeenKnown && s.projects?.projects?.length === 0 &&
      [...s.inventory.agents, ...s.inventory.unregistered].every(a => !connected(a) && !a.freeze?.active) && !hasWork(s)) {
    return result("first", "What do you need?");
  }
  if (steps.length) return result("quiet", `${number(steps.length)} agent${steps.length === 1 ? " waits" : "s wait"} for you.`, { steps });
  return result("quiet", s.me.roles?.every(r => r === "VIEWER") ? "Nothing waits for your decision." : "Nothing needs you.");
}
