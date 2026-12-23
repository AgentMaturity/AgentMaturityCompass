import { apiGet, apiNativeRequest } from "../api.js";
import { recall } from "../chat/ais.js";
import { keys, options, plan } from "../chat/server.js";
import { installed } from "../home/routes.js";
import { watchRecord, waiting } from "./review.js";
import { wires } from "./art.js";
import { ais, buckets, family, hooks } from "./facts.js";

export const healthOf = async provider => (await apiGet(`/api/v1/watch/hooks/${provider}/health`)).data;
export const statusOf = () => apiGet("/integrations/status");
const get = async path => (await apiGet("/api/v1/" + path)).data;
const parts = async jobs => Object.fromEntries(await Promise.all(Object.entries(jobs).map(async ([key, job]) => {
  try { return [key, await job]; } catch { return [key, null]; }
})));

export function route(page, search) {
  const q = new URLSearchParams(search), what = q.get("what"), way = q.get("way");
  if (page === "integrations") return { view: q.has("open") ? "one" : ["ais","messages"].includes(q.get("view")) ? q.get("view") : null, open: q.get("open") };
  if (what === "ai" && way === "codex") return { view: "agent", app: "codex" };
  return { view: ["agent", "ai", "tool", "bring"].includes(what) ? what : "wall", app: q.get("app") || "claude-code",
    kind: ["web","mcp"].includes(q.get("kind")) ? q.get("kind") : "folder",
    way: ["key","local","chatgpt","openrouter"].includes(way) ? way : "" };
}

async function light({ me, view, open, remote }) {
  const local = me.thisComputer, owner = me.roles.includes("OWNER");
  const full = !local && !["wall","ai","bring","tool"].includes(view);
  const board = full && !["messages","agent","ais"].includes(view);
  const ai = !["agent","messages","tool","bring"].includes(view) && !/^(hook|channel|tools):/.test(open);
  const manage = full && owner && !remote && view !== "ais" && me.userId !== "local-demo"
    && ["localhost","127.0.0.1","[::1]"].includes(location.hostname) && location.protocol === "http:";
  let statusError = "";
  const jobs = {
    ...(view !== "bring" && { can: options() }),
    ...(ai && !local && view !== "wall" && { about: apiNativeRequest("/api/v1/about-you") }),
    ...(!local && (full || view === "tool") && { status: statusOf().catch(error => { statusError = error.code; return null; }) }),
    ...(manage && { mcp:get("mcp/servers") }),
    ...(manage && view === "agent" && { fleet:get("fleet/agents") }),
    ...(full && !view && me.roles.some(r=>["OWNER","OPERATOR","VIEWER","AUDITOR"].includes(r)) && { passes:apiGet("/leases") }),
    ...(board && { tools: apiGet("/toolhub/tools") }),
    ...(full && view !== "agent" && { stop: get("runtime/kill-switch") })
  };
  const seen = await parts(jobs);
  if (ai && view !== "ai" && !remote && (local || owner) && seen.can && !seen.can.demo) {
    try { seen.keys = await keys("status"); }
    catch (e) {
      seen.keys = null;
      seen.remote = e.status === 403;
      seen.keyError = e.code;
    }
    if (!seen.remote) Object.assign(seen, await parts({ plan: plan("status") }));
  }
  return { ...seen, statusError, direct:Boolean(seen.mcp), remembered: recall(), now: Date.now(), open };
}

async function heavy(s) {
  const board = !s.view || s.view === "one" && !/^(hook|channel|tools):/.test(s.open);
  const watch = !s.view || s.view === "agent" || s.open?.startsWith("hook:");
  const extras = await parts({
    ...(board && { usage: get("usage") }),
    ...(watch && { aggregate:get("watch/hooks") }),
    ...(!s.view && s.me.roles.includes("OWNER") && installed("skills") && { skills: apiNativeRequest("/api/v1/skills") })
  });
  const {aggregate,...other} = extras;
  const health = Object.fromEntries((aggregate?.hooks ?? []).map(h=>[h.provider,h]));
  const result = { health, ...other };
  const agent = hooks({ ...s, health }).find(p => p.id === s.open)?.h?.agentId;
  if (agent) Object.assign(result, await parts({ reports: get("incidents?status=open&agent=" + encodeURIComponent(agent)) }));
  const ai = ais(s).find(c => c.id === s.open);
  if (ai && result.usage?.known && !document.hidden) {
    const pairs = buckets(result.usage.pairs.filter(p => family(p.provider) === family(ai.provider)), p => p.agentId);
    const names = {};
    for (const { key } of pairs) {
      if (document.hidden) break;
      Object.assign(names, await parts({ [key]: get("fleet/agents/" + encodeURIComponent(key)) }));
    }
    result.names = names;
  }
  return result;
}

export const load = page => async ({ me }) => {
  const start = { me, ...route(page, location.search) };
  return { ...start, ...await light(start), pro: document.documentElement.dataset.depth === "pro" };
};

const periodic = s => !["wall", "ai", "bring", "tool"].includes(s.view);
let busy = false;
async function refresh(api, force = false) {
  const s = api.state, now = Date.now();
  if (busy || !api.me || s.review || s.changing || s.failure || s.statusError || (s.completed && !s.waitUntil) || document.hidden || document.querySelector("#pop[open]")) return;
  busy = true;
  try {
    const patch = {};
    if (s.pro && s.ports === undefined && !s.me.thisComputer && !s.view) Object.assign(patch, await parts({ ports: apiGet("/status") }));
    if (s.waitUntil > now && s.app !== "own") {
      const h = await healthOf(s.app).catch(()=>null);
      patch.health = {...s.health,[s.app]:h};
      const first = watchRecord(h,s,now);
      if (!h || first) {
        patch.waitUntil = 0;
        patch.result = first || "AMC could not check for a record. Look again when AMC is ready.";
      }
    } else if (s.waitUntil) {
      Object.assign(patch,{waitUntil:0,result:"Ten minutes passed. " + waiting});
    } else if (periodic(s) && !s.me.thisComputer && s.view !== "messages" && !force && (!s.checked || now - s.checked >= 300000)) {
      Object.assign(patch, await heavy(s), { checked: now });
    } else if (periodic(s) && (force || now - s.now >= 60000)) {
      const update = await light(s);
      if (update.can === null && !update.status) Object.assign(patch, { offline: true });
      else Object.assign(patch, update, { offline: false });
    }
    if (api.state === s && !editing() && !document.hidden && !document.querySelector("#pop[open]") && Object.keys(patch).length) { busy = false; api.draw(patch); }
  } finally { busy = false; }
}

const editing = () => document.querySelector("#teams-address")?.value ||
  document.querySelector("#teams-name")?.value || document.querySelector('form[data-act="addChannel"] input:checked') ||
  document.querySelector("#program-folder")?.value || document.querySelector("#watch-agent")?.selectedIndex > 0;

export function mount(main, api) {
  const clean = wires(main), s = api.state;
  if (s.review) {
    const timer = !s.expired && setTimeout(() => api.draw({expired:true}),Math.max(0,s.review.expiresTs - Date.now()));
    return () => clearTimeout(timer);
  }
  if (s.changing || (s.completed && !s.waitUntil)) return clean;
  const check = () => { if (!editing()) void refresh(api); };
  const clearAddress = () => {
    const field = main.querySelector("#teams-address");
    if (field) { field.value = ""; field.type = "password"; }
  };
  window.addEventListener("pagehide",clearAddress);
  const visible = () => {
    if (!document.hidden && !editing() && periodic(api.state)) void refresh(api, !!api.state.checked || api.state.view === "messages");
  };
  const change = new MutationObserver(() => { if (!editing()) api.draw({ pro: document.documentElement.dataset.depth === "pro" }); });
  change.observe(document.documentElement, { attributes: true, attributeFilter: ["data-depth"] });
  document.addEventListener("visibilitychange", visible);
  const timer = periodic(s) && setInterval(check, s.waitUntil ? 5000 : 60000);
  if (s.view === "ai" && s.can && !s.opened && !s.can.demo) {
    api.set({ opened: true });
    main.querySelector('[data-act="choose"]')?.click();
  }
  if ((periodic(s) && !s.checked && !s.me.thisComputer && s.view !== "messages") || (s.pro && s.ports === undefined && !s.view && !s.me.thisComputer)) queueMicrotask(check);
  return () => {
    clearAddress();
    window.removeEventListener("pagehide",clearAddress);
    clean?.();
    change.disconnect();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visible);
  };
}
