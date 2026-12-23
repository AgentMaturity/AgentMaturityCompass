// Only verified facts supply names. These strings go into text nodes or through htmlEscape.
const unknown = "AMC could not check whether everything is stopped.";
const unknownAgent = "AMC could not check whether this agent is stopped.";
const when = ts => new Date(ts).toLocaleString();
const notice = (what, person, ts, reason) => `${what}${person ? " by " + person : ""} at ${when(ts)}. ${reason}`;

export function stopText(status) {
  if (!Array.isArray(status?.kills) || status.unverifiable !== 0) return unknown;
  if (status.active === false && !status.kills.length) return "";
  if (status.active !== true || !status.kills.length) return unknown;
  return status.kills.map(kill => {
    if (!kill?.signature || kill.signature === "unsigned" || !kill.scope?.id || !kill.issuedBy ||
        !Number.isFinite(kill.issuedTs) || typeof kill.reason !== "string" ||
        !["stop_all", "stop_new_effects"].includes(kill.mode)) return unknown;
    const all = kill.mode === "stop_all";
    const { kind, id } = kill.scope;
    const what = {
      workspace: all ? "All work through AMC stopped" : "Changes through AMC stopped",
      agent: all ? `Agent ${id} stopped` : `Changes by ${id} stopped`,
      tool_class: `Actions of kind ${id} stopped`,
      provider: all ? `Questions to ${id} stopped` : `A limit on changes for ${id} set`
    }[kind];
    return typeof what === "string" ? notice(what, kill.issuedBy, kill.issuedTs, kill.reason) : unknown;
  }).join(" ");
}

export function freezeText(status) {
  if (!Array.isArray(status?.incidents) || !Array.isArray(status.incidentIds) ||
      status.incidentIds.some(id => ["integrity", "kill-switch:unreadable", "kill-switch:unverifiable"].includes(id))) return unknownAgent;
  return status.incidents.map(row => notice(`Agent ${status.agentId} stopped`, row.frozenBy, row.createdTs, row.reason)).join(" ");
}

const changes = ["KILL_SWITCH_ACTIVATED", "KILL_SWITCH_RELEASED", "FREEZE_APPLIED", "FREEZE_LIFTED", "INCIDENT_CREATED", "INCIDENT_UPDATED"];

export function observeStops(read, url, draw, agentId) {
  let current, stream;
  const check = async () => {
    current?.abort();
    const request = new AbortController();
    current = request;
    const timeout = setTimeout(() => request.abort(), 10_000);
    const get = path => read(path, { signal: request.signal }).then(result => result?.data).catch(() => null);
    try {
      const [status, agent] = await Promise.all([get("/api/v1/runtime/kill-switch"),
        agentId && get("/api/v1/fleet/freeze/status?agentId=" + encodeURIComponent(agentId))]);
      if (current === request) draw([stopText(status), agentId && freezeText(agent)].filter(Boolean).join(" "));
    } finally { clearTimeout(timeout); }
  };
  try {
    stream = new EventSource(url, { withCredentials: true });
    for (const name of changes) stream.addEventListener(name, check);
  } catch { /* Polling still works without an event stream. */ }
  void check();
  const timer = setInterval(check, 30_000);
  return () => {
    clearInterval(timer);
    current?.abort();
    current = null;
    stream?.close();
  };
}

export function startStopBand(main, apiGet, withBase) {
  const band = document.createElement("div");
  band.setAttribute("role", "status");
  band.className = "stop-band";
  band.style.cssText = "padding: 1rem; overflow-wrap: anywhere; border: 2px solid currentColor; border-radius: 0.6rem; margin-bottom: 1rem";
  const link = document.createElement("a");
  link.href = "./stop-all";
  link.textContent = "View stops";
  const draw = text => {
    band.hidden = !text;
    band.replaceChildren(text + " ", link);
  };
  draw(unknown);
  main.prepend(band);
  const query = new URLSearchParams(location.search);
  const start = () => observeStops(apiGet, withBase("/events/org"), draw, query.get("agentId") || query.get("agent") || "default");
  let leave = start();
  window.addEventListener("pagehide", () => { leave(); draw(unknown); });
  window.addEventListener("pageshow", event => { if (event.persisted) leave = start(); });
}
