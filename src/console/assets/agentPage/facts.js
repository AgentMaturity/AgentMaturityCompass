import { agents, describe, jobOf, manualIds } from "../agents/facts.js";
import { agentUrl, builder, carry, chatWith, demo, owner, planUrl, workspaceStop } from "../home/facts.js";
import { stops, workLink } from "../home/routes.js";

export function selected(s) {
  const found = agents(s).find(a => a.agentId === s.id);
  const a = found ?? describe(s, { ...s.config, agentId: s.id }, null, null,
    (s.waiting?.items ?? []).filter(q => q.agentId === s.id));
  const registered = !!(a.registered || s.config?.id === s.id);
  const unknown = !found && !s.config && s.configError === 404 && s.id !== "default";
  const stop = !!(owner(s.me) && !s.writing && registered && !a.watched && !s.offline && s.inventory && typeof s.freeze?.active === "boolean" && Array.isArray(s.kill?.kills) &&
    !workspaceStop(s.kill) && !s.kill.kills?.some(k => k.scope.kind === "agent" && k.scope.id === s.id));
  const ids = manualIds(s.freeze);
  const partial = !!s.freeze?.integrityProblems?.length || !Array.isArray(s.freeze?.incidentIds) ||
    s.freeze.incidentIds.some(id => !/^(?:incident_[a-zA-Z0-9_-]+|kill-switch:[a-zA-Z0-9_-]+)$/.test(id) ||
      id === "kill-switch:unreadable" || id === "kill-switch:unverifiable");
  const name = a.name === s.id ? s.config?.agentName || a.name : a.name;
  // The brief holds "name: job". The name stands above it already.
  const said = answer(s.aspire, "agent"), told = said.startsWith(name + ": ") ? said.slice(name.length + 2) : said === name ? "" : said;
  const job = told || a.job || jobOf(s.config);
  const score = !a.watched && (registered || s.id === "default") && !demo(s.me) && !s.me.thisComputer && !s.host && !s.offline &&
    s.me.roles.some(r => ["OPERATOR", "OWNER"].includes(r));
  return { ...a, job, name, registered, unknown, score, stopIds: ids, mayStop: stop && !s.freeze.active && !a.stopped && !partial,
    mayLift: stop && !!ids.length && !partial && s.me.userId !== "bootstrap-admin" };
}

export function answer(revision, question) {
  const value = revision?.spec?.answers?.find(q => q.questionId === question)?.value;
  if (Array.isArray(value)) return value.filter(v => typeof v === "string").join(", ");
  return typeof value === "string" ? value : "";
}

export function latestGate(s, a) {
  const p = a.project;
  if (!p || a.live) return "";
  const gate = s.gates?.gates?.filter(g => g.stage === p.stage && g.revisionNo === p.revisionNo && !g.supersededBy)
    .sort((a, b) => b.ts - a.ts)[0];
  const words = { DENIED: "The review ended with a no", EXPIRED: "The time for review ended", CHANGES_REQUESTED: "A reviewer asked for changes" };
  return words[gate?.status] || "";
}

export function nextStep(a, s) {
  const runs = workLink("agent-runs", a.agentId);
  if (a.watched) return builder(s)
    ? ["AMC only watches this one", "A new agent has its own rules. The watched program stays separate.", "Start with its job", "./a4?new=1"]
    : ["AMC only watches this one", "AMC cannot stop it.", "See what it did", runs];
  if (workspaceStop(s.kill)) return ["It is stopped with the others", "Check the workspace stop before reopening work.", "See what stopped", stops];
  if (a.stopped) return ["Check what happened", a.stop?.reason || "Check the stop before letting it work again.", "See what it did last", runs];
  if (a.project?.hold) return ["On hold", a.project.holdReason, "Open the plan", planUrl(a.project)];
  if (a.limit?.ok === false) return ["Check its limit", "AMC checks the available allowance before a call.", "Open the limits", "./budgets"];
  if (a.next === "Make a new version" && !a.live) return [a.next, "A rule or resource changed.", "Open the plan", planUrl(a.project)];
  if (a.here) return ["It works here", "It knows its job. Give it something to do in Chat. Work without you needs a server.", "Open a chat with it", chatWith(a.agentId)];
  const gate = latestGate(s, a);
  if (gate) return [gate, "Open this version to see the review and decide what to change.", "Open the plan", planUrl(a.project)];
  const quorum = s.readiness?.items?.find(row => row.id === "sod");
  if (a.project && !s.readiness?.selfApprovalAllowed && quorum?.reasonCodes?.some(reason =>
    ["QUORUM_UNREACHABLE", "SOD_VIOLATION"].includes(reason))) {
    return [s.readiness.nextAction?.label || "Someone else must review the plan",
      "Adding a member cancels the open request. Ask for approval again after that.", "Open the plan", planUrl(a.project)];
  }
  if (a.pending) return [a.pending.title, `${a.pending.votes} ${a.pending.note}`, a.pending.button, a.pending.to];
  if (a.project && (!a.live || a.done !== 32)) {
    const step = carry(a.inbox) ? "Carry out the plan" : a.next;
    return [step, s.readiness?.nextAction?.label || "Check what is ready before going on.", "Open the plan", planUrl(a.project)];
  }
  return ["See what it did", a.alert || (a.say === a.last ? "" : a.last), "See every action", runs];
}

export function runButton(s, a) {
  if (s.host) return "Run the score from a terminal in the workspace folder.";
  if (s.offline) return "Wait for AMC to answer before running a score.";
  if (!a.registered && a.agentId !== "default") return "Set up this agent before running a score.";
  if (!a.score) return "Only an owner or operator can run the full score.";
  return "";
}

export const scoreUrl = id => agentUrl(id) + "&tab=score";
