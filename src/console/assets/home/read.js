// The frame loads the main fact first. Later reads run in order because several verify the same ledger.
import { account } from "../self/facts.js";
import { greetingName, owner } from "./facts.js";
import { apiGet, apiNativeRequest, installConsoleWorker } from "../api.js";
import { confirmedAssessment } from "../firstScore.js";

const routes = {
  kill: "/runtime/kill-switch", waiting: "/console/waiting", options: "/a4/options",
  projects: "/a4/projects", inbox: "/a4/inbox", inventory: "/fleet/inventory?light=1",
  usage: "/usage", today: "/console/today", runtime: "/runtime/now", reports: "/incidents?agent=*&status=open&limit=50",
  sets: "/score/question-sets", house: "/console/house-rules"
};

export function path(key, s) {
  const id = encodeURIComponent(s.id);
  if (s.page === "fleet" && (key === "tasks" || key === "setup") &&
      !s.inventory?.agents?.some(a => a.agentId === "default" && a.agentName === "Default Agent")) return;
  const project = s.projects?.projects?.find(p => p.agentId === s.id && p.stage !== "retired");
  if (key === "setup") return "/onboarding/status?agentId=" + id;
  if (key === "assessment") return `/agents/${id}/status?view=assessment`;
  if (key === "config" && (s.id === "default" || project || s.inventory?.agents?.some(a => a.agentId === s.id) ||
      s.inventory?.unregistered?.some(a => a.agentId === s.id && a.hooks?.length))) return;
  if (key === "company") return "/auth/organisation";
  if (key === "limits" && !s.inventory?.agents?.some(a => a.agentId === s.id && a.limit?.ok === false)) return;
  if (key === "house" && !owner(s.me)) return;
  if (key === "counts" && !project?.deployedReleaseId) return;
  if (key === "trials" && !s.me.roles.some(role => ["OWNER", "APPROVER"].includes(role))) return;
  if (key === "sets" && s.assessment?.state !== "reported") return;
  if (key === "aspire" || key === "assemble") {
    const latest = s.revisions?.revisions?.filter(r => r.stage === key).sort((a, b) => b.revisionNo - a.revisionNo)[0];
    return latest && project && `/api/v1/a4/projects/${encodeURIComponent(project.projectId)}/revisions/${latest.revisionNo}`;
  }
  const resource = routes[key] ?? {
    tasks: "/native-tasks?agentId=" + id + "&includeArchived=true", freeze: "/fleet/freeze/status?agentId=" + id,
    config: "/fleet/agents/" + id, rules: "/governor/outcomes?agentId=" + id,
    counts: `/agents/${id}/counts?since=release`, limits: "/console/limits-today?agentId=" + id,
    gates: project && `/a4/projects/${encodeURIComponent(project.projectId)}/gates`,
    readiness: project && `/a4/projects/${encodeURIComponent(project.projectId)}/readiness`,
    trials: project && `/a4/projects/${encodeURIComponent(project.projectId)}/trial/results`,
    revisions: project && `/a4/projects/${encodeURIComponent(project.projectId)}/revisions`
  }[key];
  return resource && "/api/v1" + resource;
}

// The latest summary and the saved run must refer to the same agent and the same evidence.
export function verifiedLayers(report, row, id) {
  const layers = report?.layerScores;
  if (!row || row.level === null || report?.agentId !== id || report.runId !== row.runId ||
    report.evidenceReadiness?.status !== row.evidenceStatus || report.evidenceReadiness?.claimEligible !== true ||
    !Array.isArray(layers) || !layers.length || layers.some(r => !Number.isFinite(r.avgFinalLevel) || r.avgFinalLevel < 0 || r.avgFinalLevel > 5) ||
    row.level !== layers.reduce((sum, layer) => sum + layer.avgFinalLevel, 0) / layers.length) return null;
  return layers.map(({ layerName, avgFinalLevel }) => ({ name: layerName, level: avgFinalLevel }));
}

async function checkAssessment(value, s) {
  if (!["reported", "untrusted"].includes(value.state)) return value;
  const id = encodeURIComponent(s.id);
  const status = await apiGet(`/agents/${id}/status`);
  if (value.state === "untrusted") return { ...value, sealFailed: status?.latestRun?.sealVerified === false };
  const row = await confirmedAssessment(async () => value, s.id, status);
  if (!row) return { ...value, confirmed: false };
  if (s.page === "home" || row.level === null) return value;
  const report = await apiGet(`/runs/${encodeURIComponent(row.runId)}/report?agentId=${id}`);
  const layers = verifiedLayers(report, row, s.id);
  if (!layers) return { ...value, confirmed: false };
  return { ...value, layers, integrity: report.integrityIndex, boundary: report.evidenceReadiness.claimBoundary };
}

function usable(key, value, s) {
  if (!value || typeof value !== "object") return false;
  const rows = list => Array.isArray(list) && list.every(item => item && typeof item === "object");
  const freeze = f => typeof f?.active === "boolean" && Array.isArray(f.incidentIds) &&
    f.incidentIds.every(id => typeof id === "string") && f.active === !!f.incidentIds.length;
  if (key === "freeze") return value.agentId === s.id && freeze(value) && rows(value.incidents) && Array.isArray(value.integrityProblems);
  if (key === "kill") return typeof value.active === "boolean" && Number.isInteger(value.unverifiable) &&
    rows(value.kills) && value.kills.every(k => k.scope?.kind) && (value.active || !value.kills.length);
  if (key === "inventory") return [value.agents, value.unregistered].every(list => rows(list) && list.every(a =>
    typeof a.agentId === "string" && (a.hooks === undefined || rows(a.hooks)) &&
    (a.freeze == null || (freeze(a.freeze) && (a.freeze.incidents === undefined || rows(a.freeze.incidents))))));
  if (key === "waiting") return rows(value.items) && value.items.every(item =>
    ["call", "step", "gate", "memory", "evidence", "other"].includes(item.kind) &&
    ["decide", "only_no", "decided", "no_role", "terminal", "blocked", "unknown"].includes(item.you));
  if (key === "inbox") return rows(value.items) && value.items.every(item => !item.blockers || rows(item.blockers));
  if (key === "tasks" || key === "runtime") return rows(value.tasks);
  if (key === "reports") return rows(value.incidents);
  if (key === "setup") return (!value.state?.steps || rows(value.state.steps)) && (!value.activation ||
    (rows(value.activation.milestones) && value.activation.milestones.every(row => typeof row.status === "string" &&
      (row.evidence?.studioPath == null || typeof row.evidence.studioPath === "string"))));
  if (key === "projects") return rows(value.projects);
  if (key === "today") return rows(value.agents) && rows(value.last) && value.agents.every(a => rows(a.spans));
  if (key === "usage" && value.known) return [value.day, value.company, value.model, value.agent].every(rows) && value.window;
  if (key === "config") return value.id === s.id;
  return true;
}

export async function read(key, s) {
  // A4 refuses every demo request. There is no project list or inbox for this identity.
  if (s.me?.userId === "local-demo") {
    if (key === "projects") return { projects: { projects: [] } };
    if (key === "inbox") return { inbox: { items: [] } };
    if (key === "options") return {};
  }
  const url = path(key, s);
  if (!url) return {};
  try {
    const body = await apiGet(url, { signal: AbortSignal.timeout(30000) });
    let value = url.startsWith("/api/") ? body?.ok === true && body.data : body;
    if (key === "waiting" && value?.person && value.person.username !== s.me.username) return { signedOut: true };
    if (!usable(key, value, s)) return { [key]: null, [key + "Error"]: "INVALID" };
    if (key === "assessment") {
      if (value.agentId !== s.id) return { assessment: null };
      value = await checkAssessment(value, s);
    }
    return { [key]: value, [key + "Error"]: null };
  } catch (error) {
    if (error.status === 401) return { signedOut: true };
    if (error.status === 429 && s[key]) return { busy: true };
    if (!error.status) return { offline: true, [key + "Error"]: "UNAVAILABLE" };
    return { [key]: null, [key + "Error"]: error.code && error.code !== "HTTP_ERROR" ? error.code : error.status, ...(error.code === "PLAN_UNCHECKED" && { planWords: error.message }) };
  }
}

export async function readGreeting(me) {
  if (!account(me)) return "";
  const note = await apiNativeRequest("/api/v1/about-you", { signal: AbortSignal.timeout(3000) }).catch(() => null);
  return greetingName(me, note);
}

export async function load({ me }, page, first) {
  void installConsoleWorker();
  const params = new URLSearchParams(location.search);
  const id = params.get("agent") || "default";
  const s = { id, me, page, host: location.pathname.startsWith("/w/"), now: Date.now(), pack: params.get("pack") };
  const project = params.get("project");
  if (page === "home") s.base = new URL("../", location.href).href;
  if (params.get("tool") === "score" && /^a4p_[0-9a-f]{32}$/.test(project)) s.back = project;
  if (id.length > 128 || !/^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/.test(id)) return { ...s, invalid: true };
  const requests = first.map(key => read(key, s));
  if (page === "home") requests.push(readGreeting(me).then(greeting => ({ greeting })));
  const answers = await Promise.all(requests);
  const data = Object.assign({}, ...answers);
  const offset = (Date.parse(data.waiting?.evaluatedAt) || data.inventory?.generatedTs || Date.now()) - Date.now();
  return { ...s, ...data, offset, now: Date.now() + offset, starting: true,
    projectsAt: data.projects && Date.now(), inventoryAt: data.inventory && Date.now() };
}

function occupied() {
  return document.querySelector("dialog[open], #agentTools[open]") ||
    document.activeElement?.closest("main form, main select, main input, main textarea");
}

// Do not let a read from before a write replace the new result.
export async function refresh(api, keys) {
  const ticket = {};
  let busy = false;
  let painted = Date.now();
  api.set({ ticket });
  const queue = [...keys];
  for (const key of queue) {
    const s = api.state;
    if (s.signedOut || s.invalid || s.ticket !== ticket || s.writing) return;
    const patch = await read(key, s);
    if (api.state.ticket !== ticket || api.state.writing) return;
    if (patch.signedOut) {
      if (document.querySelector("dialog[open]")) api.shut();
      return api.draw(patch);
    }
    if (patch.offline) {
      api.draw({ ...patch, pendingDraw: false });
      return;
    }
    if (!Object.keys(patch).length) continue;
    if (patch.busy) busy = true;
    if (key === "waiting") patch.offset = (Date.parse(patch.waiting?.evaluatedAt) || Date.now()) - Date.now();
    if (key === "inventory") patch.inventoryAt = Date.now();
    if (key === "projects") {
      patch.projectsAt = Date.now();
      if (s.page === "agent" && !patch.busy) {
        const current = data => data?.projects?.find(p => p.agentId === s.id && p.stage !== "retired");
        const before = current(s.projects), next = current(patch.projects);
        if (before?.projectId !== next?.projectId || before?.headDigest !== next?.headDigest) {
          for (const field of ["gates", "readiness", "revisions", "aspire", "assemble", "trials", "counts"]) patch[field] = undefined;
          if (next) queue.push("gates", "readiness", "revisions", "aspire", "assemble", "trials", "counts");
        }
      }
    }
    const now = Date.now() + (patch.offset ?? s.offset ?? 0);
    api.set({ ...patch, now, offline: false, busy });
    if (!occupied() && Date.now() - painted > 250) {
      api.draw({ pendingDraw: false });
      painted = Date.now();
    }
  }
  if (queue.length && api.state.ticket === ticket) {
    if (occupied()) api.set({ pendingDraw: true });
    else api.draw({ pendingDraw: false });
  }
}

export function watch(api, more, regular) {
  if (api.state.signedOut || api.state.invalid) return;
  const tick = event => {
    const s = api.state;
    if (document.hidden || s.writing || document.querySelector("dialog[open]")) return;
    const keys = s.offline ? [...regular, ...more] : [...regular];
    if (s.page !== "score" && s.me.userId !== "local-demo" && Date.now() - (s.projectsAt || 0) >= 60000) keys.push("projects", "inbox", "options");
    if (s.me.userId !== "local-demo" && Date.now() - (s.inventoryAt || 0) >= 300000) keys.push("inventory", ...more.filter(key => ["runtime", "today", "usage", "reports", "tasks"].includes(key)));
    if (s.runtime?.working > 0) keys.push("runtime"); // "works now" must not grow old
    if (event?.type === "amc-requests-changed" && more.includes("tasks")) keys.push("tasks");
    void refresh(api, [...new Set(keys)]);
  };
  const flush = () => queueMicrotask(() => {
    if (api.state.pendingDraw && !occupied() && !api.state.writing && !api.state.signedOut) api.draw({ pendingDraw: false });
  });
  const timer = setInterval(tick, 30000);
  document.addEventListener("visibilitychange", tick);
  window.addEventListener("amc-requests-changed", tick);
  for (const type of ["focusout", "close", "toggle"]) document.addEventListener(type, flush, true);
  if (api.state.starting) {
    api.set({ starting: false });
    void refresh(api, more);
  }
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", tick);
    window.removeEventListener("amc-requests-changed", tick);
    for (const type of ["focusout", "close", "toggle"]) document.removeEventListener(type, flush, true);
  };
}
