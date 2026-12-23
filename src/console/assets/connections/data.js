import { apiGet, apiNativeRequest } from "../api.js";
import { recall } from "../chat/ais.js";
import { keys, options, plan } from "../chat/server.js";
import { installed } from "../home/routes.js";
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
  const ai = !["agent","messages","tool","bring"].includes(view);
  const jobs = {
    ...(view !== "bring" && { can: options() }),
    ...(ai && !local && view !== "wall" && { about: apiNativeRequest("/api/v1/about-you") }),
    ...(full && { status: statusOf() }),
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
  return { ...seen, remembered: recall(), now: Date.now(), open };
}

async function heavy(s) {
  const health = {}, board = !s.view || s.view === "one";
  const extras = parts({
    ...(board && { usage: get("usage") }),
    ...(!s.view && s.me.roles.includes("OWNER") && installed("skills") && { skills: apiNativeRequest("/api/v1/skills") })
  });
  for (const { provider } of s.status?.codingHookProviders ?? []) {
    if (s.view === "agent" && s.app !== provider) continue;
    if (s.open && s.open !== "hook:" + provider) continue;
    if (document.hidden) break;
    Object.assign(health, await parts({ [provider]: healthOf(provider) }));
  }
  const result = { health, ...await extras };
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
  if (busy || !api.me || document.hidden || document.querySelector("#pop[open]")) return;
  busy = true;
  try {
    const patch = {};
    if (s.pro && s.ports === undefined && !s.me.thisComputer && !s.view) Object.assign(patch, await parts({ ports: apiGet("/status") }));
    if (periodic(s) && !s.me.thisComputer && s.view !== "messages" && !force && (!s.checked || now - s.checked >= 300000)) {
      Object.assign(patch, await heavy(s), { checked: now });
    } else if (s.waitUntil > now && s.app !== "own") {
      const health = await parts({ [s.app]: healthOf(s.app) });
      patch.health = health;
      if (health[s.app]?.status === "observed" && health[s.app].evidence.lastEvent?.eventId !== s.previous) {
        patch.waitUntil = 0;
        patch.result = "A new record came in.";
      }
    } else if (s.waitUntil && now >= s.waitUntil) {
      Object.assign(patch, { waitUntil: 0, result: "Ten minutes passed. Check again after the program runs an action." });
    } else if (periodic(s) && (force || now - s.now >= 60000)) {
      const update = await light(s);
      if (update.can === null && !update.status) Object.assign(patch, { offline: true });
      else Object.assign(patch, update, { offline: false });
    }
    if (api.state === s && !document.hidden && !document.querySelector("#pop[open]") && Object.keys(patch).length) { busy = false; api.draw(patch); }
  } finally { busy = false; }
}

export function mount(main, api) {
  const clean = wires(main), s = api.state;
  const check = () => void refresh(api);
  const visible = () => {
    if (!document.hidden && periodic(api.state)) void refresh(api, !!api.state.checked || api.state.view === "messages");
  };
  const change = new MutationObserver(() => api.draw({ pro: document.documentElement.dataset.depth === "pro" }));
  change.observe(document.documentElement, { attributes: true, attributeFilter: ["data-depth"] });
  document.addEventListener("visibilitychange", visible);
  const timer = periodic(s) && setInterval(check, s.waitUntil > Date.now() ? 5000 : 60000);
  if (s.view === "ai" && s.can && !s.opened && !s.can.demo) {
    api.set({ opened: true });
    main.querySelector('[data-act="choose"]')?.click();
  }
  if ((periodic(s) && !s.checked && !s.me.thisComputer && s.view !== "messages") || (s.pro && s.ports === undefined && !s.view && !s.me.thisComputer)) queueMicrotask(check);
  return () => {
    clean?.();
    change.disconnect();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visible);
  };
}
