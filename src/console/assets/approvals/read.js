import { apiGet, apiNativeRequest } from "../api.js";
import { a4Projects } from "../a4Approvals.js";
import { endAnywhere, readAllowed } from "../chat/allowed.js";
import { readTeaching } from "./earlier.js";
import { demo } from "../home/facts.js";
import { activation, admin, digest, previewOf, queue } from "./facts.js";

export const get = path => apiGet(path, { signal: AbortSignal.timeout(30000) });
export const project = id => "/api/v1/a4/projects/" + encodeURIComponent(id);
export const one = id => "/approvals/requests/" + encodeURIComponent(id);
export async function data(path) {
  const body = await get("/api/v1/" + path);
  if (body?.ok !== true || !body.data) throw new Error("Missing answer");
  return body.data;
}

async function waitingList(tab, retry = true) {
  const waiting = await data("console/waiting" + (tab === "you" ? "" : "?view=" + tab + "&limit=200"));
  if (!Array.isArray(waiting.items) || !waiting.items.every(q => q?.id && q.agentId && q.kind && q.you)
    || !Number.isFinite(Date.parse(waiting.evaluatedAt))) throw new Error("Missing requests");
  if (retry && waiting.problems?.some(p => p.reasonCodes?.includes("APPROVAL_ACTIVITY_INVENTORY_CHANGED"))) return waitingList(tab, false);
  return waiting;
}

async function plansFor(waiting) {
  const plans = {};
  const rows = waiting.items.filter(q => activation(q) && q.projectId && q.status === "PENDING");
  if (rows.length) {
    const projects = await a4Projects();
    for (const { projectId, agentId } of projects) {
      const match = rows.filter(q => q.projectId === projectId && q.agentId === agentId);
      if (!match.length) continue;
      const result = await apiNativeRequest(project(projectId)).catch(() => null);
      for (const q of match) if (result?.planStorage?.approvalRequestId === q.id) plans[q.id] = projectId;
    }
  }
  return plans;
}

export async function readQueue(me, tab = "you", agent = "") {
  if (demo(me)) return { me, tab, agent };
  const waiting = await waitingList(tab);
  const now = Date.parse(waiting.evaluatedAt);
  const [kill, allowed] = await Promise.all([data("runtime/kill-switch").catch(() => null), tab === "you" ? readAllowed() : []]);
  return { me, waiting, allowed, tab, agent, now, offset: now - Date.now(), kill, plans: await plansFor(waiting), error: "" };
}

function showGroup(api, group, backwards = false) {
  if (api.state.signedOut || api.state.busy) return;
  api.draw({ group });
  const links = document.querySelectorAll("#app .d-q");
  links[backwards ? links.length - 1 : 0]?.focus();
  api.say(document.querySelector("#app [data-range]")?.textContent || "");
}

/** The search at the foot of the page, for its form and for a link that brings its filters. */
export async function readActivity(filters) {
  const params = new URLSearchParams();
  for (const [key, text] of Object.entries(filters)) {
    if (!text) continue;
    const name = ({ Agent: "agentId", ActivityQuery: "query" })[key] || key[0].toLowerCase() + key.slice(1);
    params.set(name, name.startsWith("created") ? new Date(text).toISOString() : text);
  }
  let activity, searchError;
  try {
    const path = "/approvals/requests?" + params;
    activity = await get(path);
    if (activity.integrity?.reasonCodes?.includes("APPROVAL_ACTIVITY_INVENTORY_CHANGED")) activity = await get(path);
  } catch { searchError = "AMC could not read these requests. Check the filters and try again."; }
  return { activity, searchError, filters, searching: true };
}

/** Home leads here: ?agent=…&status=EXPIRED&after=<milliseconds>. The form shows the time in minutes of this computer. */
export function filtersFrom(params) {
  const after = new Date(Number(params.get("after")));
  const local = Number.isNaN(after.getTime()) ? "" : new Date(after.getTime() - after.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return { Agent: params.get("agent") || "default", Status: params.get("status") || "", CreatedAfter: local };
}

export const listActs = {
  "allowed-end": endAnywhere,
  group(value, button, api) { showGroup(api, Number(value)); },
  async tab(value, button, api) {
    if (api.state.busy || api.state.signedOut) return;
    api.set({ busy: true });
    try {
      const next = await readQueue(api.me, value, api.state.agent);
      if (api.state.signedOut) return;
      api.draw({ ...next, group: 0, searching: false, busy: false, preview: null, several: null });
      api.say(queue(next).title);
    } finally { api.set({ busy: false }); }
  },
  reset(value, button, api) {
    button.form.reset();
    location.assign("./approvals" + (api.state.agent ? "?agent=" + encodeURIComponent(api.state.agent) : ""));
  },
  async search(value, form, api) {
    if (api.state.busy) return;
    api.set({ busy: true });
    const filters = Object.fromEntries(new FormData(form));
    const found = await readActivity(filters);
    if (!api.state.signedOut) api.draw({ ...found, busy: false });
  }
};

async function assignments(link) {
  const seen = new Set();
  let total = 0, after = "", unavailable = false;
  do {
    const page = await get("/api/v1/decision-reads/annotations" + (after ? "?after=" + after : ""));
    if (!link.isConnected || !Array.isArray(page.items) || !Number.isInteger(page.unavailable)) return;
    total += page.items.length;
    unavailable ||= page.unavailable > 0;
    after = page.next;
    if (after === null) break;
    if (!digest(after) || seen.has(after)) { unavailable = true; break; }
    seen.add(after);
  } while (link.isConnected);
  if (!link.isConnected) return;
  if (total) link.textContent = total + (total === 1 ? " recorded case waits" : " recorded cases wait") + " for your judgement.";
  if (unavailable) link.textContent += " AMC could not check every assignment.";
}

export function mountList(main, api) {
  const s = api.state;
  if (!s.waiting) return;
  if (s.teaching === undefined && !s.busy) {
    api.set({ teaching: null });
    void readTeaching().then(teaching => {
      if (!teaching || api.state.signedOut) return;
      api.set({ teaching });
      // Never under the hands of a person: then it shows with the next look at the list.
      if (!api.state.busy && !api.state.several && !document.querySelector("dialog[open], #app details[open], #app :is(input,select,textarea):focus")) api.draw({});
    });
  }
  const link = main.querySelector("[data-assignments]");
  if (link && !admin(s.me) && !s.me.thisComputer) void assignments(link).catch(() => {});
  const current = queue(s);
  const front = s.tab === "you" && !current.group && current.mine[0];
  const preview = main.querySelector("[data-preview]");
  if (front?.kind === "call" && front.id !== s.preview?.id && preview) {
    void get(one(front.id)).then(({ call, request, status }) => {
      if (!preview.isConnected || request?.approvalRequestId !== front.id || request.agentId !== front.agentId ||
          status !== "PENDING" || call?.withheld || call?.unavailable || !Array.isArray(call?.lines)) return;
      const text = previewOf(call.lines);
      preview.textContent = text;
      api.set({ preview: { id: front.id, text } });
    }).catch(() => {});
  }
  const move = e => {
    if (document.documentElement.dataset.depth !== "pro" || e.metaKey || e.altKey || e.ctrlKey ||
        !/^[jk]$/i.test(e.key) || e.target.closest("input,textarea,select,dialog") || document.querySelector("dialog[open]")) return;
    const list = [...main.querySelectorAll(".d-q")], i = list.indexOf(document.activeElement);
    if (!list.length) return;
    const forward = e.key.toLowerCase() === "j";
    if (forward && i === list.length - 1 && current.group < current.last) return showGroup(api, current.group + 1);
    if (!forward && i === 0 && current.group > 0) return showGroup(api, current.group - 1, true);
    list[Math.max(0, Math.min(list.length - 1, i + (forward ? 1 : -1)))]?.focus();
  };
  document.addEventListener("keydown", move);
  return () => document.removeEventListener("keydown", move);
}
