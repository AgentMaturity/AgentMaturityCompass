import { chosen } from "../choices.js";
import { QUARTERS } from "../look/parts/dial.js";
import { carry, clock, connected, cost, hasWork, nextFor, number, outdated, projects, records, request, worksHere, workspaceStop } from "../home/facts.js";

const stages = ["aspire", "assemble", "adapt", "activate"];
const steps = ["asked", "understood", "explained", "proposed", "direction_approved", "built", "reviewed", "completion_approved"];
const next = ["Check the job", "Read the explanation", "Read the plan", "Check the approval",
  "Carry out the plan", "Look at the work", "Check the sign-off", "See the way to live work"];

export function progress(project, inbox) {
  const quarter = stages.indexOf(project?.stage), step = steps.indexOf(project?.step);
  if (quarter < 0 || step < 0 || step === 0 && !inbox?.blockers) return null;
  return quarter * 8 + step + (step === 0 && inbox.blockers.some(b => b.id === "ask_complete") ? 0 : 1);
}

/** Where an agent stands on its way: "Setup, step 2 of 8". One that works here has no way left that somebody waits for. */
function wayOf(project, inbox, live) {
  const done = progress(project, inbox);
  if (done === null || done === 32 || !live && worksHere(inbox)) return "";
  return `${live ? "New version · " : ""}${QUARTERS[Math.floor(done / 8)]}, step ${done % 8 + 1} of 8`;
}

function nextStep(p, inbox, me) {
  if (!p) return "";
  const blockers = inbox?.blockers ?? [];
  if (outdated(inbox)) return "Make a new version";
  if (worksHere(inbox)) return "Give it a job";
  const mine = nextFor(inbox, p, me);
  if (mine) return mine;
  const missing = blockers.find(b => b.id === "ask_complete")?.reasonCodes?.filter(c => /^ANSWER_(MISSING|STALE):/.test(c));
  if (missing?.length) return `Answer ${missing.length} question${missing.length === 1 ? "" : "s"}`;
  if (carry(inbox)) return "Carry out the plan";
  if (p.step === "direction_approved" && !inbox?.allowed?.build?.allowed) return "An owner carries out the plan";
  return next[steps.indexOf(p.step)] ?? "Open the plan";
}

export function manualIds(freeze) {
  return freeze?.active ? (freeze.incidentIds ?? []).filter(id => id.startsWith("incident_")) : [];
}

function state(a, s) {
  if (a.stopped) {
    const by = a.stop?.frozenBy;
    return by ? `Stopped by ${by === s.me?.username ? "you" : by} at ${clock(a.stop.createdTs)}` : "Stopped";
  }
  if (a.watched) {
    if (a.hooks.every(h => h.state === "expired")) return "Connection ended";
    if (a.hooks.every(h => h.state !== "installed")) return "Connection changed";
    return a.last;
  }
  if (a.registered && (!a.freeze || a.freeze.incidentIds?.some(id => ["kill-switch:unreadable", "kill-switch:unverifiable"].includes(id)))) return "AMC cannot tell if this agent is stopped.";
  if (a.project?.hold) return "On hold";
  if (a.limit?.ok === false) return "Check its limit";
  if (!a.live && a.next === "Make a new version") return a.next;
  if (a.pending) {
    if (a.pending.stopped) return "A request is on hold";
    if (a.pending.you === "decide") return "Waits for you";
    if (["only_no", "decided", "no_role"].includes(a.pending.you)) {
      const { canDecide } = a.pending;
      return (Array.isArray(canDecide) ? canDecide.length : canDecide) === 0 ? "Nobody can decide it yet" : "Waits for someone else";
    }
    return "A request is open";
  }
  if (a.here) return "Works here, in Chat";
  if (a.project && !a.live) return a.next;
  if (a.making) return "Not at work yet";
  if (s.runtime?.tasks?.some(t => t.agentId === a.agentId && t.alive === true)) return "Working";
  return a.last;
}

export function jobOf(row) {
  const job = row?.primaryTask || row?.primaryTasks?.[0] || row?.role || row?.domain || "";
  if ((row?.agentId ?? row?.id) !== "default" || job !== "support") return job;
  return row?.role && !["assistant", "support"].includes(row.role) ? row.role : "";
}

export function prepared(s, a) {
  return a.agentId === "default" && a.name === "Default Agent" && !a.job && !a.project && !connected(a) &&
    !a.pending && !a.stopped && !a.freeze?.active && !a.alert && !hasWork(s, a.agentId) &&
    !s.runtime?.tasks?.some(t => t.agentId === a.agentId && t.alive === true);
}

export function describe(s, row, project, inbox, requests = []) {
  const agentId = row?.agentId ?? project.agentId;
  const freeze = s.id === agentId && s.freeze !== undefined ? s.freeze : row?.freeze;
  const watched = !!row?.hooks?.length && row.hooks.every(h => !h.controlVerified);
  const live = !!project?.deployedReleaseId, making = !project && !watched && row?.making === true;
  const scoped = s.kill?.kills?.some(k => k.scope.kind === "agent" && k.scope.id === agentId);
  const ids = manualIds(freeze);
  const stopped = !watched && !!(workspaceStop(s.kill) || scoped || ids.length || freeze?.incidentIds?.includes("integrity"));
  const pending = requests.find(q => q.you === "decide" && !q.stopped) ?? requests[0];
  const price = s.usage?.known && s.usage.agent?.find(b => b.key === agentId);
  const last = records(s.inventory?.lastSeenKnown ? row?.lastSeenTs : undefined, s.now);
  const near = row?.limit?.nearest?.percent >= Number(chosen("limit.notice") ?? 80) && row.limit.nearest.percent;
  const alert = row?.limit?.ok === false ? "Check its limit." : near ? `${near} percent of a limit for today is used.` :
    s.inventory?.lastSeenKnown && row?.quietKnown && row.quiet?.overdueSinceTs != null
      ? `${last}. Its owner asked for a record every ${row.quiet.everyHours} hours.` : "";
  const a = { ...row, agentId, project, inbox, watched, live, here: !live && worksHere(inbox), stopped, freeze, last, alert,
    stop: freeze?.incidents?.find(i => ids.includes(i.incidentId)), name: project?.name || row?.agentName || agentId,
    job: jobOf(row),
    making, field: watched ? "Only watched" : live ? "Live" : QUARTERS[stages.indexOf(project?.stage)] ?? (making ? "On its way" : "At work"),
    done: progress(project, inbox), way: wayOf(project, inbox, live), next: project && !s.inbox ? s.inbox === null ? "AMC could not read its next step" : "Reading its next step…" : nextStep(project, inbox, s.me), pending: pending && request(pending),
    price: s.usage?.known && Array.isArray(s.usage.agent) && !price ? "No calls counted" : cost(price) };
  return { ...a, say: state(a, s) };
}

export function agents(s) {
  const plans = new Map(projects(s).map(p => [p.agentId, p]));
  const rows = new Map((s.inventory?.agents ?? []).map(a => [a.agentId, a]));
  for (const a of s.inventory?.unregistered ?? []) if (plans.has(a.agentId) || a.hooks?.length) rows.set(a.agentId, a);
  const inbox = new Map((s.inbox?.items ?? []).map(i => [i.projectId, i]));
  const requests = new Map();
  for (const q of s.waiting?.items ?? []) {
    if (!requests.has(q.agentId)) requests.set(q.agentId, []);
    requests.get(q.agentId).push(q);
  }
  return [...new Set([...rows.keys(), ...plans.keys()])].map(id => {
    const p = plans.get(id);
    return describe(s, rows.get(id), p, inbox.get(p?.projectId), requests.get(id));
  });
}

export function fleetSummary(list) {
  const watched = list.filter(a => a.watched).length;
  if (watched && watched === list.length) return watched === 1 ? "One agent is only watched. AMC cannot stop it."
    : `${number(watched)} agents are only watched. AMC cannot stop them.`;
  const onTheWay = list.filter(a => (a.project || a.making) && !a.live && !a.here && !a.watched && !a.stopped).length;
  const totals = [[list.filter(a => a.live && !a.watched && !a.stopped).length, "live"],
    [list.filter(a => a.here && !a.stopped).length, "at work here"],
    [list.filter(a => a.stopped).length, "stopped"], [watched, "only watched"],
    [onTheWay, onTheWay === 1 ? "on its way" : "on their way"]];
  return totals.filter(([n]) => n).map(([n, label]) => n + " " + label).join(" · ") || "Agents you can see";
}
