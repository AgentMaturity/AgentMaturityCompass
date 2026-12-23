import { stopText } from "../look/stops.js";
import { manualIds } from "../agents/facts.js";
import { projects, records, stamp } from "../home/facts.js";

export const full = k => k.scope?.kind === "workspace" && k.mode === "stop_all";
export function facts(kill) {
  const rows = kill?.kills;
  const broken = kill?.unverifiable > 0 || (kill?.active && !rows?.length);
  const known = !broken && Array.isArray(rows) && kill.active === !!rows.length && kill.unverifiable === 0 &&
    rows.every(k => k?.killId && k.signature && k.signature !== "unsigned" && k.scope?.id && k.issuedBy &&
      ["workspace","agent","tool_class","provider"].includes(k.scope.kind) &&
      Number.isFinite(k.issuedTs) && typeof k.reason === "string" && ["stop_all", "stop_new_effects"].includes(k.mode));
  const all = known ? rows.filter(full) : [];
  const other = known ? rows.filter(k => !full(k)) : [];
  return { all, known, broken, other: other.length ? stopText({ ...kill, kills: other }) : "",
    headline: all.length ? "Stopped at " + stamp(all[0].issuedTs) + "." : "Stop every agent" };
}

export function pins(s, stopped) {
  const plans = new Map(projects(s).map(p => [p.agentId, p]));
  const waiting = new Set((s.waiting?.items ?? []).map(i => i.agentId));
  return [...(s.inventory?.agents ?? []), ...(s.inventory?.unregistered ?? [])].map(row => {
    const id = row.agentId, name = plans.get(id)?.name || row.agentName || id;
    const outside = row.hooks?.filter(h => !h.controlVerified).map(h => h.provider) ?? [];
    const watched = outside.length && outside.length === row.hooks.length;
    const own = manualIds(row.freeze).length > 0;
    const status = watched ? "Only watched" : own ? "Has its own stop" : stopped ? "Stopped in AMC" :
      row.limit?.ok === false ? "Check its limit" : waiting.has(id) ? "A request is open" :
        records(s.inventory.lastSeenKnown ? row.lastSeenTs : undefined, s.now);
    return { id, name, outside, own, status, kind: watched ? "r-far" : stopped || own ? "r-red" : "r-lit",
      unregistered: !row.registered && !plans.has(id) };
  });
}

export const linked = (k, rows) => k.incidentId || rows?.find(r => r.triggerId === "kill_switch:" + k.killId && !r.unsigned)?.incidentId;
